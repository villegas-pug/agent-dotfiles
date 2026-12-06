//! Error único del motor: código estable (para máquinas) + mensaje (para personas).

use std::fmt;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Error {
    pub code: String,
    pub message: String,
}

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    pub fn new(message: impl Into<String>) -> Self {
        Self::coded("invalid", message)
    }

    pub fn coded(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
        }
    }

    pub fn to_json(&self) -> serde_json::Value {
        serde_json::json!({"error": {"code": self.code, "message": self.message}})
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for Error {}

impl From<std::io::Error> for Error {
    fn from(error: std::io::Error) -> Self {
        Self::coded("io_error", format!("Error de E/S local: {error}"))
    }
}

impl From<serde_json::Error> for Error {
    fn from(error: serde_json::Error) -> Self {
        Self::coded("invalid_json", format!("JSON inválido: {error}"))
    }
}

/// Falla con `invalid` si la condición no se cumple.
pub fn require(condition: bool, message: impl Into<String>) -> Result<()> {
    require_code(condition, "invalid", message)
}

pub fn require_code(condition: bool, code: &str, message: impl Into<String>) -> Result<()> {
    if condition {
        Ok(())
    } else {
        Err(Error::coded(code, message))
    }
}

/// Atajo para devolver un error con código `invalid`.
pub fn fail<T>(message: impl Into<String>) -> Result<T> {
    Err(Error::new(message))
}
