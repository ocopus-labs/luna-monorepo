//! `ocopus-print`, first party (tauri-offline-brief §3.10, TAURI-05): moves
//! ESC/POS bytes to receipt and kitchen printers. The layout is built in TS
//! by `@ocopus/print`; this side only validates the target and the size and
//! moves the bytes, so there is one layout implementation.
//!
//! Transports on Windows:
//! - `lan`: raw TCP to a printer on the local network (usually port 9100);
//! - `system`: a printer installed in Windows (USB with its driver), as a RAW
//!   spooler job.
//!
//! Serial COM printers and direct USB (`nusb`, bypassing the driver) aren't
//! here yet: almost every USB receipt printer ships a Windows driver, which
//! the spooler path uses.
//!
//! The command names and shapes match client-core's `tauriPrintTransport`.

pub mod lan;
pub mod spooler;
pub mod validate;

use std::sync::Mutex;
use std::time::Instant;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::error::{CmdError, CmdResult};
use validate::MAX_JOB_BYTES;

/// `ESC p 0 25 250`: pulse drawer pin 2 for 50 ms on, 500 ms off.
pub const DRAWER_KICK: [u8; 5] = [0x1b, 0x70, 0x00, 0x19, 0xfa];

/// Where a job goes (`PrinterTarget` in client-core).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "transport", rename_all = "lowercase")]
pub enum Target {
    Lan { host: String, port: u32 },
    System { name: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub online: bool,
    pub paper_out: Option<bool>,
    pub cover_open: Option<bool>,
    pub message: Option<String>,
}

impl Status {
    pub fn online(paper_out: Option<bool>, cover_open: Option<bool>) -> Self {
        let message = if paper_out == Some(true) {
            Some("The printer is out of paper.".to_owned())
        } else if cover_open == Some(true) {
            Some("The printer cover is open.".to_owned())
        } else {
            None
        };
        Self {
            online: true,
            paper_out,
            cover_open,
            message,
        }
    }

    pub fn unreachable(message: &str) -> Self {
        Self {
            online: false,
            paper_out: None,
            cover_open: None,
            message: Some(message.to_owned()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Availability {
    pub lan: bool,
    pub bluetooth: bool,
    pub bluetooth_permission: bool,
    pub usb: bool,
    pub sunmi: bool,
    pub imin: bool,
    pub system: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Discovered {
    pub target: serde_json::Value,
    pub name: String,
    pub detail: Option<String>,
    pub needs_permission: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintResult {
    pub bytes: usize,
    pub ms: u64,
}

/// One job at a time: two tickets to one printer never interleave, and a
/// burst of KOTs goes out in order.
static JOBS: Mutex<()> = Mutex::new(());

pub fn parse_target(raw: serde_json::Value) -> CmdResult<Target> {
    let transport = raw
        .get("transport")
        .and_then(|t| t.as_str())
        .unwrap_or_default()
        .to_owned();
    match transport.as_str() {
        "lan" | "system" => serde_json::from_value(raw)
            .map_err(|_| CmdError::invalid("That printer's settings aren't complete.")),
        "bluetooth" | "usb" | "sunmi" | "imin" => Err(CmdError::new(
            "PRINTER_UNSUPPORTED",
            "That kind of printer can't be used from the desktop app.",
        )),
        _ => Err(CmdError::invalid("Unknown printer connection.")),
    }
}

pub fn decode_job(data: &str) -> CmdResult<Vec<u8>> {
    // base64 is 4/3 the size: refuse before decoding anything huge.
    if data.len() > MAX_JOB_BYTES / 3 * 4 + 4 {
        return Err(CmdError::new(
            "PRINTER_JOB_TOO_LARGE",
            "That ticket is too large to print.",
        ));
    }
    let bytes = STANDARD
        .decode(data)
        .map_err(|_| CmdError::invalid("The ticket data is damaged."))?;
    if bytes.is_empty() {
        return Err(CmdError::invalid("Nothing to print."));
    }
    if bytes.len() > MAX_JOB_BYTES {
        return Err(CmdError::new(
            "PRINTER_JOB_TOO_LARGE",
            "That ticket is too large to print.",
        ));
    }
    Ok(bytes)
}

pub fn availability() -> Availability {
    Availability {
        lan: true,
        bluetooth: false,
        bluetooth_permission: false,
        usb: false,
        sunmi: false,
        imin: false,
        system: cfg!(windows),
    }
}

pub fn discover(transport: &str) -> CmdResult<Vec<Discovered>> {
    match transport {
        "system" => Ok(spooler::list()?
            .into_iter()
            // Pseudo printers never take ESC/POS.
            .filter(|p| !is_virtual(&p.name, &p.port))
            .map(|p| Discovered {
                target: serde_json::json!({ "transport": "system", "name": p.name }),
                detail: Some(if p.port.is_empty() {
                    p.driver.clone()
                } else {
                    format!("{} · {}", p.driver, p.port)
                }),
                name: p.name,
                needs_permission: false,
            })
            .collect()),
        "lan" => Ok(Vec::new()),
        _ => Err(CmdError::new(
            "PRINTER_UNSUPPORTED",
            "That kind of printer can't be used from the desktop app.",
        )),
    }
}

/// "Microsoft Print to PDF", "OneNote", fax, XPS: never a receipt printer.
pub fn is_virtual(name: &str, port: &str) -> bool {
    let name = name.to_ascii_lowercase();
    let port = port.to_ascii_lowercase();
    ["pdf", "onenote", "xps document writer", "fax"]
        .iter()
        .any(|n| name.contains(n))
        || ["portprompt:", "nul:", "file:", "shrfax:"]
            .iter()
            .any(|p| port.starts_with(p))
        || port.ends_with(".pdf")
}

fn send(target: &Target, bytes: &[u8]) -> CmdResult<()> {
    let _job = JOBS.lock().unwrap_or_else(|e| e.into_inner());
    match target {
        Target::Lan { host, port } => lan::write(validate::resolve_lan(host, *port)?, bytes),
        Target::System { name } => {
            spooler::find(name)?;
            spooler::write(name, bytes)
        }
    }
}

pub fn write(target: &Target, bytes: &[u8]) -> CmdResult<PrintResult> {
    let started = Instant::now();
    send(target, bytes)?;
    Ok(PrintResult {
        bytes: bytes.len(),
        ms: started.elapsed().as_millis() as u64,
    })
}

pub fn open_drawer(target: &Target) -> CmdResult<()> {
    send(target, &DRAWER_KICK)
}

pub fn status(target: &Target) -> CmdResult<Status> {
    match target {
        Target::Lan { host, port } => Ok(lan::status(validate::resolve_lan(host, *port)?)),
        Target::System { name } => {
            spooler::find(name)?;
            Ok(spooler::status(name))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_targets() {
        assert_eq!(
            parse_target(json!({"transport": "lan", "host": "192.168.1.5", "port": 9100})).unwrap(),
            Target::Lan {
                host: "192.168.1.5".into(),
                port: 9100
            }
        );
        assert_eq!(
            parse_target(json!({"transport": "system", "name": "POS-80"})).unwrap(),
            Target::System {
                name: "POS-80".into()
            }
        );
        assert_eq!(
            parse_target(json!({"transport": "bluetooth", "address": "x"}))
                .unwrap_err()
                .code,
            "PRINTER_UNSUPPORTED"
        );
        assert_eq!(
            parse_target(json!({"transport": "lan"})).unwrap_err().code,
            "INVALID_INPUT"
        );
        assert_eq!(
            parse_target(json!("nope")).unwrap_err().code,
            "INVALID_INPUT"
        );
    }

    #[test]
    fn job_size_caps() {
        assert_eq!(decode_job("G3AAGfo=").unwrap(), DRAWER_KICK);
        assert_eq!(decode_job("").unwrap_err().code, "INVALID_INPUT");
        assert_eq!(decode_job("***").unwrap_err().code, "INVALID_INPUT");
        let big = STANDARD.encode(vec![0u8; MAX_JOB_BYTES + 1]);
        assert_eq!(decode_job(&big).unwrap_err().code, "PRINTER_JOB_TOO_LARGE");
        let max = STANDARD.encode(vec![0u8; MAX_JOB_BYTES]);
        assert_eq!(decode_job(&max).unwrap().len(), MAX_JOB_BYTES);
    }

    #[test]
    fn refuses_internet_targets_before_connecting() {
        let t = Target::Lan {
            host: "8.8.8.8".into(),
            port: 9100,
        };
        assert_eq!(write(&t, b"x").unwrap_err().code, "PRINTER_ADDRESS");
        assert_eq!(status(&t).unwrap_err().code, "PRINTER_ADDRESS");
    }

    #[test]
    fn skips_virtual_printers() {
        assert!(is_virtual("Microsoft Print to PDF", "PORTPROMPT:"));
        assert!(is_virtual("OneNote (Desktop)", "nul:"));
        assert!(is_virtual("Adobe PDF", "Documents\\*.pdf"));
        assert!(!is_virtual("POS-80C", "USB001"));
    }

    #[test]
    fn drawer_kick_over_lan() {
        use std::io::Read;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port() as u32;
        let server = std::thread::spawn(move || {
            let (mut s, _) = listener.accept().unwrap();
            let mut got = Vec::new();
            s.read_to_end(&mut got).unwrap();
            got
        });
        open_drawer(&Target::Lan {
            host: "127.0.0.1".into(),
            port,
        })
        .unwrap();
        assert_eq!(server.join().unwrap(), DRAWER_KICK);
    }
}
