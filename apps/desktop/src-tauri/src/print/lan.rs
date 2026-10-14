//! LAN receipt printers: raw TCP (usually port 9100), bytes in, nothing back
//! except the real-time status replies (`DLE EOT n`).

use std::io::{Read, Write};
use std::net::{Shutdown, SocketAddr, TcpStream};
use std::time::Duration;

use super::Status;
use crate::error::{CmdError, CmdResult};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(4);
const WRITE_TIMEOUT: Duration = Duration::from_secs(15);
const STATUS_TIMEOUT: Duration = Duration::from_millis(800);

/// `DLE EOT 2` (offline cause: bit 2 = cover open), `DLE EOT 4` (roll paper
/// sensor: bits 5–6 = paper end). Same query as the Android plugin.
const STATUS_QUERY: [u8; 6] = [0x10, 0x04, 0x02, 0x10, 0x04, 0x04];

fn connect(addr: SocketAddr) -> CmdResult<TcpStream> {
    TcpStream::connect_timeout(&addr, CONNECT_TIMEOUT).map_err(|_| {
        CmdError::new(
            "PRINTER_UNREACHABLE",
            "Couldn't reach the printer. Check it's on and on the same network.",
        )
    })
}

pub fn write(addr: SocketAddr, bytes: &[u8]) -> CmdResult<()> {
    let mut stream = connect(addr)?;
    stream
        .set_write_timeout(Some(WRITE_TIMEOUT))
        .map_err(|_| CmdError::new("PRINTER_FAILED", "Printing failed."))?;
    let _ = stream.set_nodelay(true);
    stream
        .write_all(bytes)
        .and_then(|_| stream.flush())
        .map_err(|_| CmdError::new("PRINTER_FAILED", "The printer stopped taking the ticket."))?;
    let _ = stream.shutdown(Shutdown::Write);
    Ok(())
}

/// Parse the two status bytes (`None` = the printer didn't answer).
pub fn parse_status(offline: Option<u8>, paper: Option<u8>) -> (Option<bool>, Option<bool>) {
    (offline.map(|b| b & 0x04 != 0), paper.map(|b| b & 0x60 != 0))
}

pub fn status(addr: SocketAddr) -> Status {
    let Ok(mut stream) = connect(addr) else {
        return Status::unreachable("Couldn't reach the printer.");
    };
    let _ = stream.set_read_timeout(Some(STATUS_TIMEOUT));
    let _ = stream.set_write_timeout(Some(STATUS_TIMEOUT));
    let mut reply = [0u8; 2];
    let mut got = 0;
    if stream.write_all(&STATUS_QUERY).is_ok() {
        while got < 2 {
            match stream.read(&mut reply[got..]) {
                Ok(0) | Err(_) => break,
                Ok(n) => got += n,
            }
        }
    }
    let (cover_open, paper_out) = parse_status(
        (got >= 1).then_some(reply[0]),
        (got >= 2).then_some(reply[1]),
    );
    Status::online(paper_out, cover_open)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn parses_status_bits() {
        assert_eq!(
            parse_status(Some(0x12), Some(0x12)),
            (Some(false), Some(false))
        );
        assert_eq!(
            parse_status(Some(0x16), Some(0x72)),
            (Some(true), Some(true))
        );
        assert_eq!(parse_status(None, None), (None, None));
    }

    #[test]
    fn writes_the_bytes_and_reads_status_from_a_local_printer() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut job, _) = listener.accept().unwrap();
            let mut got = Vec::new();
            job.read_to_end(&mut got).unwrap();
            // Then a status query, answered like a healthy printer.
            let (mut s, _) = listener.accept().unwrap();
            let mut q = [0u8; 6];
            s.read_exact(&mut q).unwrap();
            s.write_all(&[0x12, 0x12]).unwrap();
            (got, q)
        });
        write(addr, b"\x1b@hello\x1dV\x00").unwrap();
        let st = status(addr);
        let (got, q) = server.join().unwrap();
        assert_eq!(got, b"\x1b@hello\x1dV\x00");
        assert_eq!(q, STATUS_QUERY);
        assert!(st.online);
        assert_eq!(st.paper_out, Some(false));
        assert_eq!(st.cover_open, Some(false));
    }

    #[test]
    fn unreachable_printer() {
        // Bind then drop: nothing listens on that port now.
        let addr = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap();
        assert_eq!(write(addr, b"x").unwrap_err().code, "PRINTER_UNREACHABLE");
        assert!(!status(addr).online);
    }
}
