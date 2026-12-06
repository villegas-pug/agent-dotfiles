//! Cliente NDJSON del socket de Herdr. En Windows es un named pipe `\\.\pipe\<HERDR_SOCKET_PATH>` [V S1].

use crate::error::{Error, Result};
use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{channel, Receiver};

static NEXT_ID: AtomicU64 = AtomicU64::new(1);

trait Stream: Read + Write + Send {}
impl<T: Read + Write + Send> Stream for T {}

#[derive(Debug, Clone)]
pub struct Pipe {
    socket_path: PathBuf,
}

impl Pipe {
    pub fn new(socket_path: impl Into<PathBuf>) -> Self {
        Self {
            socket_path: socket_path.into(),
        }
    }

    pub fn from_env() -> Option<Self> {
        std::env::var_os("HERDR_SOCKET_PATH").map(Self::new)
    }

    fn connect(&self) -> Result<Box<dyn Stream>> {
        #[cfg(windows)]
        {
            let pipe = format!(r"\\.\pipe\{}", self.socket_path.display());
            let file = std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(&pipe)
                .map_err(|e| {
                    Error::coded(
                        "socket_unavailable",
                        format!("No se pudo abrir el pipe de Herdr: {e}"),
                    )
                })?;
            Ok(Box::new(file))
        }
        #[cfg(unix)]
        {
            let stream =
                std::os::unix::net::UnixStream::connect(&self.socket_path).map_err(|e| {
                    Error::coded(
                        "socket_unavailable",
                        format!("No se pudo abrir el socket de Herdr: {e}"),
                    )
                })?;
            Ok(Box::new(stream))
        }
    }

    /// Petición única: abre conexión, envía una línea, lee una respuesta.
    pub fn request(&self, method: &str, params: Value) -> Result<Value> {
        let mut stream = self.connect()?;
        let id = format!("acc_{}", NEXT_ID.fetch_add(1, Ordering::Relaxed));
        let line = json!({"id": id, "method": method, "params": params}).to_string() + "\n";
        stream.write_all(line.as_bytes())?;
        stream.flush()?;
        let mut reader = BufReader::new(stream);
        let mut reply = String::new();
        reader.read_line(&mut reply)?;
        let value: Value = serde_json::from_str(reply.trim()).map_err(|_| {
            Error::coded("invalid_response", "Herdr devolvió una respuesta ilegible.")
        })?;
        if let Some(error) = value.get("error") {
            let code = error["code"].as_str().unwrap_or("herdr_error").to_owned();
            let message = error["message"]
                .as_str()
                .unwrap_or("Error de Herdr")
                .to_owned();
            return Err(Error::coded(code, message));
        }
        Ok(value.get("result").cloned().unwrap_or(Value::Null))
    }

    /// Suscripción de larga duración. Cada línea recibida (eventos o error) llega por el canal.
    /// La conexión se cierra si el receptor se descarta o Herdr la corta (`events_lost`).
    pub fn subscribe(&self, subscriptions: Value) -> Result<Receiver<Value>> {
        let mut stream = self.connect()?;
        let line = json!({"id": "acc_sub", "method": "events.subscribe", "params": {"subscriptions": subscriptions}})
            .to_string()
            + "\n";
        stream.write_all(line.as_bytes())?;
        stream.flush()?;
        let mut reader = BufReader::new(stream);
        let mut first = String::new();
        reader.read_line(&mut first)?;
        let started: Value = serde_json::from_str(first.trim()).unwrap_or(Value::Null);
        if started["result"]["type"] != "subscription_started" {
            return Err(Error::coded(
                "subscription_failed",
                "Herdr rechazó la suscripción a eventos.",
            ));
        }
        let (sender, receiver) = channel();
        std::thread::spawn(move || {
            let mut buf = String::new();
            loop {
                buf.clear();
                match reader.read_line(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(_) => {
                        if let Ok(value) = serde_json::from_str::<Value>(buf.trim()) {
                            if sender.send(value).is_err() {
                                break;
                            }
                        }
                    }
                }
            }
        });
        Ok(receiver)
    }
}
