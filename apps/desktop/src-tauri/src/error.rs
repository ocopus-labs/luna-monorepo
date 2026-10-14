use serde::Serialize;

/// What every command rejects with: a stable `code` the web app maps to a
/// screen (`PRINTER_UNREACHABLE`, `LOCKED`, …) and a short sentence. Never
/// carries a secret: a token, a PIN or key material is never formatted into
/// one.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct CmdError {
    pub code: &'static str,
    pub message: String,
}

impl CmdError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }

    pub fn invalid(message: impl Into<String>) -> Self {
        Self::new("INVALID_INPUT", message)
    }

    pub fn keystore(message: impl Into<String>) -> Self {
        Self::new("KEYSTORE", message)
    }
}

impl std::fmt::Display for CmdError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for CmdError {}

pub type CmdResult<T> = Result<T, CmdError>;
