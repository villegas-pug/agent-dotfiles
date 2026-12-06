//! Raíz de estado compartida entre plugin y skill, escritura atómica y bloqueos exclusivos.

use crate::error::{require, Error, Result};
use crate::git::{display_path, is_within};
use serde::{de::DeserializeOwned, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

pub const PLUGIN_ID: &str = "agent-control-center";
static COUNTER: AtomicU64 = AtomicU64::new(0);

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Identificador hexadecimal único (tiempo, proceso y contador).
pub fn unique_id(len: usize) -> String {
    let seed = format!(
        "{}-{}-{}-{:?}",
        now_ms(),
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed),
        std::time::Instant::now()
    );
    let hex: String = Sha256::digest(seed.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    hex[..len.min(hex.len())].to_owned()
}

fn writable(dir: &Path) -> bool {
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(format!(".probe-{}", unique_id(8)));
    let ok = fs::write(&probe, b"").is_ok();
    let _ = fs::remove_file(probe);
    ok
}

fn platform_default() -> Option<PathBuf> {
    if cfg!(windows) {
        // Coincide con HERDR_PLUGIN_STATE_DIR de Herdr en Windows [V S6].
        std::env::var_os("LOCALAPPDATA").map(|base| {
            PathBuf::from(base)
                .join("herdr")
                .join("plugins")
                .join(PLUGIN_ID)
        })
    } else {
        std::env::var_os("XDG_STATE_HOME")
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME").map(|h| PathBuf::from(h).join(".local").join("state"))
            })
            .map(|base| base.join(PLUGIN_ID))
    }
}

/// Raíz de estado: `ACC_STATE_DIR` → `HERDR_PLUGIN_STATE_DIR` → plataforma → temporal.
pub fn state_root() -> PathBuf {
    let candidates = [
        std::env::var_os("ACC_STATE_DIR").map(PathBuf::from),
        std::env::var_os("HERDR_PLUGIN_STATE_DIR").map(PathBuf::from),
        platform_default(),
    ];
    for candidate in candidates.into_iter().flatten() {
        if writable(&candidate) {
            return candidate;
        }
    }
    let fallback = std::env::temp_dir().join(PLUGIN_ID);
    let _ = fs::create_dir_all(&fallback);
    fallback
}

pub fn runs_dir(root: &Path) -> PathBuf {
    root.join("runs")
}

/// Directorio de una ejecución existente. Evita rutas fuera de la raíz (path traversal).
pub fn run_dir(root: &Path, value: &str) -> Result<PathBuf> {
    let base = runs_dir(root);
    let path = Path::new(value);
    let candidate = if path.is_absolute() {
        path.to_path_buf()
    } else {
        base.join(path)
    };
    let resolved = fs::canonicalize(&candidate)
        .map(display_path)
        .map(PathBuf::from);
    let base_resolved = fs::canonicalize(&base).map(display_path).map(PathBuf::from);
    let ok = match (&resolved, &base_resolved) {
        (Ok(r), Ok(b)) => {
            r.parent()
                .is_some_and(|p| is_within(p, b) && is_within(b, p))
                && r.file_name()
                    .is_some_and(|n| n.to_string_lossy().starts_with("run-"))
                && r.is_dir()
        }
        _ => false,
    };
    require(
        ok,
        "Identificador de ejecución inválido o fuera del directorio de estado.",
    )?;
    Ok(resolved.unwrap_or(candidate))
}

pub fn new_run(root: &Path) -> Result<PathBuf> {
    let base = runs_dir(root);
    fs::create_dir_all(&base)?;
    let dir = base.join(format!("run-{}-{}", now_ms(), unique_id(6)));
    fs::create_dir(&dir)?;
    Ok(fs::canonicalize(&dir)
        .map(display_path)
        .map(PathBuf::from)
        .unwrap_or(dir))
}

/// Escritura atómica: archivo temporal + fsync + rename.
pub fn save_json<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    let temporary = path.with_extension("tmp");
    {
        let mut file = fs::File::create(&temporary)?;
        file.write_all(serde_json::to_string_pretty(value)?.as_bytes())?;
        file.sync_all()?;
    }
    fs::rename(&temporary, path)?;
    Ok(())
}

pub fn load_json<T: DeserializeOwned>(path: &Path) -> Result<T> {
    let text = fs::read_to_string(path)?;
    Ok(serde_json::from_str(text.trim_start_matches('\u{feff}'))?)
}

/// Bloqueo exclusivo por archivo; se libera al soltarlo.
pub struct Lock(PathBuf);

impl Lock {
    pub fn acquire(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        match OpenOptions::new().write(true).create_new(true).open(path) {
            Ok(mut file) => {
                let _ = write!(file, "{}", std::process::id());
                Ok(Self(path.to_path_buf()))
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Err(Error::coded(
                "busy",
                "Hay una operación pendiente. Consulta el registro antes de recuperar un bloqueo.",
            )),
            Err(e) => Err(e.into()),
        }
    }

    /// Variante con reintentos breves (para escrituras de una línea concurrentes).
    pub fn acquire_retry(path: &Path, attempts: u32) -> Result<Self> {
        for _ in 0..attempts {
            match Self::acquire(path) {
                Err(e) if e.code == "busy" => {
                    std::thread::sleep(std::time::Duration::from_millis(15))
                }
                other => return other,
            }
        }
        // Un bloqueo abandonado (proceso muerto) no debe impedir auditar: se recupera si es antiguo.
        if fs::metadata(path)
            .and_then(|m| m.modified())
            .is_ok_and(|t| t.elapsed().unwrap_or_default().as_secs() > 10)
        {
            let _ = fs::remove_file(path);
            return Self::acquire(path);
        }
        Err(Error::coded("busy", "Recurso ocupado."))
    }
}

impl Drop for Lock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

/// Añade una línea a un archivo JSONL bajo bloqueo.
pub fn append_line(path: &Path, line: &str) -> Result<()> {
    let _guard = Lock::acquire_retry(&path.with_extension("lock"), 60)?;
    let mut file = OpenOptions::new().create(true).append(true).open(path)?;
    writeln!(file, "{}", line.replace('\n', " "))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn run_dir_rejects_traversal() {
        let root = std::env::temp_dir().join(format!("acc-state-{}", unique_id(8)));
        let run = new_run(&root).unwrap();
        assert!(run_dir(&root, &run.display().to_string()).is_ok());
        assert!(run_dir(&root, run.file_name().unwrap().to_str().unwrap()).is_ok());
        assert!(run_dir(&root, &root.display().to_string()).is_err());
        assert!(run_dir(&root, &std::env::temp_dir().display().to_string()).is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn lock_is_exclusive() {
        let path = std::env::temp_dir().join(format!("acc-lock-{}.lock", unique_id(8)));
        let first = Lock::acquire(&path).unwrap();
        assert_eq!(Lock::acquire(&path).err().unwrap().code, "busy");
        drop(first);
        assert!(Lock::acquire(&path).is_ok());
    }
}
