//! Consultas Git de solo lectura y creación de worktrees aislados.

use crate::error::{Error, Result};
use crate::proc::{executable, invoke, Output};
use crate::spec::GitInfo;
use std::path::{Path, PathBuf};
use std::time::Duration;

pub fn git(cwd: &Path, args: &[&str], timeout: Duration) -> Result<Output> {
    let args: Vec<String> = args.iter().map(|a| (*a).to_owned()).collect();
    invoke(
        "git",
        &args,
        Some(cwd),
        timeout,
        &[("GIT_OPTIONAL_LOCKS".into(), "0".into())],
    )
}

/// Información Git de `cwd`, o `None` si no hay Git o no es un repositorio.
pub fn git_info(cwd: &str) -> Result<Option<GitInfo>> {
    if executable("git").is_none() {
        return Ok(None);
    }
    let cwd = Path::new(cwd);
    let timeout = Duration::from_secs(12);
    let top = git(
        cwd,
        &["rev-parse", "--show-toplevel", "--absolute-git-dir"],
        timeout,
    )?;
    if !top.ok() {
        return Ok(None);
    }
    let mut lines = top.stdout.lines();
    let (Some(root), Some(git_dir)) = (lines.next(), lines.next()) else {
        return Ok(None);
    };
    let root_path = PathBuf::from(root);
    let head = git(&root_path, &["rev-parse", "--verify", "HEAD"], timeout)?;
    let branch = git(&root_path, &["branch", "--show-current"], timeout)?;
    let status = git(
        &root_path,
        &["status", "--porcelain=v1", "--untracked-files=normal"],
        timeout,
    )?;
    if !status.ok() || !branch.ok() {
        return Err(Error::new("No se pudo verificar el estado de Git."));
    }
    let root = std::fs::canonicalize(&root_path)
        .map(display_path)
        .unwrap_or_else(|_| root.to_owned());
    Ok(Some(GitInfo {
        root,
        git_dir: git_dir.to_owned(),
        head: head.ok().then(|| head.stdout.trim().to_owned()),
        branch: Some(branch.stdout.trim().to_owned()).filter(|b| !b.is_empty()),
        dirty: !status.stdout.trim().is_empty(),
    }))
}

/// Ruta legible sin el prefijo `\\?\` que añade `canonicalize` en Windows.
pub fn display_path(path: PathBuf) -> String {
    let text = path.display().to_string();
    text.strip_prefix(r"\\?\")
        .map(str::to_owned)
        .unwrap_or(text)
}

/// Resuelve una ruta absoluta existente a su forma canónica legible.
pub fn resolve(path: &Path) -> Option<PathBuf> {
    std::fs::canonicalize(path)
        .ok()
        .map(|p| PathBuf::from(display_path(p)))
}

/// Compara dos rutas después de resolverlas (Windows no distingue mayúsculas).
pub fn same_path(left: &str, right: &str) -> bool {
    if left.is_empty() || right.is_empty() {
        return false;
    }
    let normalize = |value: &str| {
        let resolved = resolve(Path::new(value)).unwrap_or_else(|| PathBuf::from(value));
        let text = resolved
            .display()
            .to_string()
            .trim_end_matches(['\\', '/'])
            .to_owned();
        if cfg!(windows) {
            text.to_lowercase().replace('/', "\\")
        } else {
            text
        }
    };
    normalize(left) == normalize(right)
}

/// `path` está dentro de `base` (o es igual), comparando componentes.
pub fn is_within(path: &Path, base: &Path) -> bool {
    let norm = |p: &Path| -> Vec<String> {
        p.components()
            .map(|c| {
                let s = c.as_os_str().to_string_lossy().into_owned();
                if cfg!(windows) {
                    s.to_lowercase()
                } else {
                    s
                }
            })
            .collect()
    };
    let (p, b) = (norm(path), norm(base));
    p.len() >= b.len() && p[..b.len()] == b[..]
}
