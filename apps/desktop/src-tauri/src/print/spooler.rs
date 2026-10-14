//! Printers installed in Windows (USB receipt printers with the vendor
//! driver, or the "Generic / Text Only" driver on a USB port): the job goes
//! through the spooler as a `RAW` document (`OpenPrinter` → `StartDocPrinter`
//! with datatype `RAW` → `WritePrinter`), so the driver passes the ESC/POS
//! bytes, the drawer pulse included, straight to the printer instead of
//! rendering a page (tauri-offline-brief §3.10).
//!
//! Only printers Windows lists can be targeted: the name is checked against
//! `EnumPrinters` before it is opened.

use super::Status;
use crate::error::{CmdError, CmdResult};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Installed {
    pub name: String,
    pub port: String,
    pub driver: String,
    pub status: u32,
    pub attributes: u32,
}

#[cfg(windows)]
mod imp {
    use windows::core::{HSTRING, PCWSTR, PWSTR};
    use windows::Win32::Graphics::Printing::{
        ClosePrinter, EndDocPrinter, EndPagePrinter, EnumPrintersW, GetPrinterW, OpenPrinterW,
        StartDocPrinterW, StartPagePrinter, WritePrinter, DOC_INFO_1W,
        PRINTER_ATTRIBUTE_WORK_OFFLINE, PRINTER_ENUM_CONNECTIONS, PRINTER_ENUM_LOCAL,
        PRINTER_HANDLE, PRINTER_INFO_2W, PRINTER_STATUS_DOOR_OPEN, PRINTER_STATUS_ERROR,
        PRINTER_STATUS_NOT_AVAILABLE, PRINTER_STATUS_OFFLINE, PRINTER_STATUS_PAPER_OUT,
        PRINTER_STATUS_PAUSED,
    };

    use super::{Installed, Status};
    use crate::error::{CmdError, CmdResult};

    unsafe fn pwstr(p: PWSTR) -> String {
        if p.is_null() {
            String::new()
        } else {
            p.to_string().unwrap_or_default()
        }
    }

    unsafe fn info2(raw: &PRINTER_INFO_2W) -> Installed {
        Installed {
            name: pwstr(raw.pPrinterName),
            port: pwstr(raw.pPortName),
            driver: pwstr(raw.pDriverName),
            status: raw.Status,
            attributes: raw.Attributes,
        }
    }

    pub fn list() -> CmdResult<Vec<Installed>> {
        let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
        let mut needed = 0u32;
        let mut count = 0u32;
        // First call sizes the buffer (it "fails" with ERROR_INSUFFICIENT_BUFFER).
        let _ = unsafe { EnumPrintersW(flags, PCWSTR::null(), 2, None, &mut needed, &mut count) };
        if needed == 0 {
            return Ok(Vec::new());
        }
        // u64 backing so the PRINTER_INFO_2W array is aligned.
        let mut buf = vec![0u64; (needed as usize).div_ceil(8)];
        let bytes =
            unsafe { std::slice::from_raw_parts_mut(buf.as_mut_ptr().cast::<u8>(), buf.len() * 8) };
        unsafe {
            EnumPrintersW(
                flags,
                PCWSTR::null(),
                2,
                Some(bytes),
                &mut needed,
                &mut count,
            )
        }
        .map_err(|_| CmdError::new("PRINTER_FAILED", "Couldn't list the printers in Windows."))?;
        let infos = unsafe {
            std::slice::from_raw_parts(buf.as_ptr().cast::<PRINTER_INFO_2W>(), count as usize)
        };
        Ok(infos.iter().map(|i| unsafe { info2(i) }).collect())
    }

    struct Printer(PRINTER_HANDLE);
    impl Drop for Printer {
        fn drop(&mut self) {
            unsafe {
                let _ = ClosePrinter(self.0);
            }
        }
    }

    fn open(name: &str) -> CmdResult<Printer> {
        let mut handle = PRINTER_HANDLE::default();
        unsafe { OpenPrinterW(&HSTRING::from(name), &mut handle, None) }.map_err(|_| {
            CmdError::new("PRINTER_UNREACHABLE", "Windows couldn't open that printer.")
        })?;
        Ok(Printer(handle))
    }

    pub fn write(name: &str, bytes: &[u8]) -> CmdResult<()> {
        let printer = open(name)?;
        let mut doc_name: Vec<u16> = "Luna ticket\0".encode_utf16().collect();
        let mut datatype: Vec<u16> = "RAW\0".encode_utf16().collect();
        let doc = DOC_INFO_1W {
            pDocName: PWSTR(doc_name.as_mut_ptr()),
            pOutputFile: PWSTR::null(),
            pDatatype: PWSTR(datatype.as_mut_ptr()),
        };
        let failed = || CmdError::new("PRINTER_FAILED", "Windows didn't take the ticket.");
        let job = unsafe { StartDocPrinterW(printer.0, 1, &doc) };
        if job == 0 {
            return Err(failed());
        }
        let result = (|| {
            if !unsafe { StartPagePrinter(printer.0) }.as_bool() {
                return Err(failed());
            }
            let mut offset = 0usize;
            while offset < bytes.len() {
                let chunk = &bytes[offset..bytes.len().min(offset + 64 * 1024)];
                let mut written = 0u32;
                let ok = unsafe {
                    WritePrinter(
                        printer.0,
                        chunk.as_ptr().cast(),
                        chunk.len() as u32,
                        &mut written,
                    )
                };
                if !ok.as_bool() || written == 0 {
                    return Err(failed());
                }
                offset += written as usize;
            }
            if !unsafe { EndPagePrinter(printer.0) }.as_bool() {
                return Err(failed());
            }
            Ok(())
        })();
        let ended = unsafe { EndDocPrinter(printer.0) }.as_bool();
        result?;
        if !ended {
            return Err(failed());
        }
        Ok(())
    }

    pub fn status(name: &str) -> Status {
        let Ok(printer) = open(name) else {
            return Status::unreachable("Windows couldn't open that printer.");
        };
        let mut needed = 0u32;
        let _ = unsafe { GetPrinterW(printer.0, 2, None, &mut needed) };
        if needed == 0 {
            return Status::online(None, None);
        }
        let mut buf = vec![0u64; (needed as usize).div_ceil(8)];
        let bytes =
            unsafe { std::slice::from_raw_parts_mut(buf.as_mut_ptr().cast::<u8>(), buf.len() * 8) };
        if unsafe { GetPrinterW(printer.0, 2, Some(bytes), &mut needed) }.is_err() {
            return Status::online(None, None);
        }
        let info = unsafe { info2(&*buf.as_ptr().cast::<PRINTER_INFO_2W>()) };
        status_of(info.status, info.attributes)
    }

    /// The spooler's view (drivers report what they can; many USB receipt
    /// drivers report nothing, so `None` is common).
    pub fn status_of(status: u32, attributes: u32) -> Status {
        let offline = status
            & (PRINTER_STATUS_OFFLINE | PRINTER_STATUS_NOT_AVAILABLE | PRINTER_STATUS_ERROR)
            != 0
            || attributes & PRINTER_ATTRIBUTE_WORK_OFFLINE != 0;
        if offline {
            return Status::unreachable("Windows says the printer is offline.");
        }
        let mut s = Status::online(
            Some(status & PRINTER_STATUS_PAPER_OUT != 0),
            Some(status & PRINTER_STATUS_DOOR_OPEN != 0),
        );
        if status & PRINTER_STATUS_PAUSED != 0 {
            s.message = Some("The printer is paused in Windows.".into());
        }
        s
    }
}

#[cfg(windows)]
pub use imp::{list, status, write};

#[cfg(not(windows))]
pub fn list() -> CmdResult<Vec<Installed>> {
    Ok(Vec::new())
}
#[cfg(not(windows))]
pub fn write(_name: &str, _bytes: &[u8]) -> CmdResult<()> {
    Err(CmdError::new("PRINTER_UNSUPPORTED", "Only on Windows."))
}
#[cfg(not(windows))]
pub fn status(_name: &str) -> Status {
    Status::unreachable("Only on Windows.")
}

/// The installed printer called `name`, or an error (the allow-list check).
pub fn find(name: &str) -> CmdResult<Installed> {
    if !super::validate::valid_printer_name(name) {
        return Err(CmdError::invalid("That isn't a printer name."));
    }
    list()?.into_iter().find(|p| p.name == name).ok_or_else(|| {
        CmdError::new(
            "PRINTER_NOT_FOUND",
            "That printer isn't installed in Windows any more.",
        )
    })
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn lists_without_failing_and_refuses_unknown_names() {
        // Every Windows install has at least "Microsoft Print to PDF", but CI
        // images may not: only check the call works.
        let _ = list().unwrap();
        assert_eq!(
            find("No Such Printer 1f2e").unwrap_err().code,
            "PRINTER_NOT_FOUND"
        );
        assert_eq!(find("bad\nname").unwrap_err().code, "INVALID_INPUT");
    }

    #[test]
    fn maps_spooler_status() {
        use super::imp::status_of;
        use windows::Win32::Graphics::Printing::*;
        assert!(status_of(0, 0).online);
        assert!(!status_of(PRINTER_STATUS_OFFLINE, 0).online);
        assert!(!status_of(0, PRINTER_ATTRIBUTE_WORK_OFFLINE).online);
        assert_eq!(status_of(PRINTER_STATUS_PAPER_OUT, 0).paper_out, Some(true));
        assert_eq!(
            status_of(PRINTER_STATUS_DOOR_OPEN, 0).cover_open,
            Some(true)
        );
    }
}
