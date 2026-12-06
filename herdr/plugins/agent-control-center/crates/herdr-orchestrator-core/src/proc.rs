//! Ejecución de procesos sin shell, con plazo, y resolución portable de ejecutables.

use crate::error::{Error, Result};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Default)]
pub struct Output {
    pub code: i32,
    pub stdout: String,
    pub stderr: String,
}

impl Output {
    pub fn ok(&self) -> bool {
        self.code == 0
    }
}

/// Busca un ejecutable en PATH. En Windows prioriza `.exe`/`.com` y, si hay pwsh, admite shims `.ps1`.
pub fn executable(name: &str) -> Option<PathBuf> {
    let direct = Path::new(name);
    if direct.is_absolute() {
        return direct.is_file().then(|| direct.to_path_buf());
    }
    let dirs: Vec<PathBuf> = std::env::var_os("PATH")
        .map(|value| std::env::split_paths(&value).collect())
        .unwrap_or_default();
    if cfg!(windows) {
        for suffix in [".exe", ".com"] {
            if let Some(found) = find_in(&dirs, &format!("{name}{suffix}")) {
                return Some(found);
            }
        }
        if find_in(&dirs, "pwsh.exe").is_some() {
            return find_in(&dirs, &format!("{name}.ps1"));
        }
        None
    } else {
        find_in(&dirs, name)
    }
}

fn find_in(dirs: &[PathBuf], file: &str) -> Option<PathBuf> {
    dirs.iter()
        .map(|dir| dir.join(file))
        .find(|candidate| candidate.is_file())
}

/// Ruta del binario de Herdr: `HERDR_BIN_PATH` si existe; si no, PATH.
pub fn herdr_bin() -> Option<PathBuf> {
    std::env::var_os("HERDR_BIN_PATH")
        .map(PathBuf::from)
        .filter(|path| path.is_file())
        .or_else(|| executable("herdr"))
}

/// Comprueba el límite de línea de comandos de la plataforma antes de lanzar.
pub fn check_command_length(args: &[String]) -> Result<()> {
    let (size, limit) = if cfg!(windows) {
        // Aproximación de `list2cmdline` en unidades UTF-16 (comillas y separador incluidos).
        (
            args.iter()
                .map(|arg| arg.encode_utf16().count() + 3)
                .sum::<usize>(),
            27_000,
        )
    } else {
        (args.iter().map(String::len).max().unwrap_or(0), 96_000)
    };
    if size > limit {
        return Err(Error::new(
            "El mensaje supera el límite de transporte; reduce el encargo o el contexto.",
        ));
    }
    Ok(())
}

/// Ejecuta `name args…` sin shell con un plazo. Los shims `.ps1` se lanzan con pwsh pasando argv como datos.
pub fn invoke(
    name: &str,
    args: &[String],
    cwd: Option<&Path>,
    timeout: Duration,
    env: &[(String, String)],
) -> Result<Output> {
    let path = if name == "herdr" {
        herdr_bin()
    } else {
        executable(name)
    }
    .ok_or_else(|| {
        Error::coded(
            "not_installed",
            format!("No se encuentra un ejecutable compatible de {name}."),
        )
    })?;
    run_path(&path, name, args, cwd, timeout, env)
}

pub fn run_path(
    path: &Path,
    name: &str,
    args: &[String],
    cwd: Option<&Path>,
    timeout: Duration,
    env: &[(String, String)],
) -> Result<Output> {
    let is_ps1 = path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("ps1"));
    let mut command;
    let mut display: Vec<String> = vec![path.display().to_string()];
    if is_ps1 {
        // Pasar argumentos como datos evita que un intérprete reinterprete rutas o JSON.
        let script = "$spec = ConvertFrom-Json -InputObject $env:HERDR_ORCHESTRATOR_ARGV\n\
            Remove-Item Env:HERDR_ORCHESTRATOR_ARGV\n\
            [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)\n\
            $nativeArgs = [string[]]$spec.args\n\
            & $spec.path @nativeArgs\n\
            exit $LASTEXITCODE\n";
        let utf16: Vec<u8> = script.encode_utf16().flat_map(u16::to_le_bytes).collect();
        let pwsh = executable("pwsh")
            .ok_or_else(|| Error::coded("not_installed", "pwsh no está disponible."))?;
        command = Command::new(&pwsh);
        command.args([
            "-NoProfile",
            "-NonInteractive",
            "-EncodedCommand",
            &base64(&utf16),
        ]);
        let spec = serde_json::json!({"path": path.display().to_string(), "args": args});
        command.env("HERDR_ORCHESTRATOR_ARGV", spec.to_string());
        display = vec![pwsh.display().to_string(), "-EncodedCommand".into()];
    } else {
        command = Command::new(path);
        command.args(args);
        display.extend(args.iter().cloned());
    }
    check_command_length(&display)?;
    if let Some(dir) = cwd {
        command.current_dir(dir);
    }
    for (key, value) in env {
        command.env(key, value);
    }
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_window(&mut command);
    let mut child = command
        .spawn()
        .map_err(|_| Error::coded("launch_error", format!("No se pudo iniciar {name}.")))?;
    let mut out_pipe = child.stdout.take().expect("stdout");
    let mut err_pipe = child.stderr.take().expect("stderr");
    let out_thread = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = out_pipe.read_to_end(&mut buf);
        buf
    });
    let err_thread = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = err_pipe.read_to_end(&mut buf);
        buf
    });
    let started = Instant::now();
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if started.elapsed() >= timeout {
            let _ = child.kill();
            let _ = child.wait();
            return Err(Error::coded(
                "timeout",
                format!("{name} no respondió dentro del plazo."),
            ));
        }
        std::thread::sleep(Duration::from_millis(8));
    };
    let stdout = decode(out_thread.join().unwrap_or_default());
    let stderr = decode(err_thread.join().unwrap_or_default());
    Ok(Output {
        code: status.code().unwrap_or(-1),
        stdout,
        stderr,
    })
}

fn decode(bytes: Vec<u8>) -> String {
    let text = String::from_utf8_lossy(&bytes).into_owned();
    text.strip_prefix('\u{feff}')
        .map(str::to_owned)
        .unwrap_or(text)
}

#[cfg(windows)]
fn hide_window(command: &mut Command) {
    use std::os::windows::process::CommandExt;
    // CREATE_NO_WINDOW: evita ventanas de consola al consultar CLIs desde la TUI.
    command.creation_flags(0x0800_0000);
}

#[cfg(not(windows))]
fn hide_window(_command: &mut Command) {}

/// Codificación base64 estándar (evita una dependencia por un único uso).
pub fn base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b = [
            chunk[0],
            *chunk.get(1).unwrap_or(&0),
            *chunk.get(2).unwrap_or(&0),
        ];
        let n = (u32::from(b[0]) << 16) | (u32::from(b[1]) << 8) | u32::from(b[2]);
        for (index, shift) in [18, 12, 6, 0].into_iter().enumerate() {
            if index <= chunk.len() {
                out.push(TABLE[((n >> shift) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// Extrae `.result` (o el objeto completo) de la salida JSON de un comando.
pub fn structured(output: &Output, source: &str) -> Result<serde_json::Value> {
    serde_json::from_str(output.stdout.trim_start_matches('\u{feff}')).map_err(|_| {
        Error::coded(
            "invalid_response",
            format!("{source} no devolvió JSON válido."),
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_matches_reference_vectors() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn command_length_is_bounded() {
        assert!(check_command_length(&["x".repeat(100)]).is_ok());
        assert!(check_command_length(&["x".repeat(200_000)]).is_err());
    }
}
