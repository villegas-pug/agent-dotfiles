//! Caché de descubrimiento por arnés y directorio, con TTL e invalidación por versión del CLI.

use crate::adapters::{first_semver, Registry, Report};
use crate::proc::{executable, invoke};
use crate::state::{load_json, now_ms, save_json};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::time::Duration;

pub const TTL_MS: u64 = 10 * 60 * 1000;

#[derive(Serialize, Deserialize)]
struct Entry {
    ts: u64,
    version: Option<String>,
    report: Report,
}

fn cache_path(root: &Path, kind: &str, cwd: &Path) -> PathBuf {
    let key: String = Sha256::digest(cwd.display().to_string().to_lowercase().as_bytes())
        .iter()
        .take(6)
        .map(|b| format!("{b:02x}"))
        .collect();
    root.join("cache")
        .join(format!("discovery-{kind}-{key}.json"))
}

/// Versión actual del CLI (consulta barata) para invalidar la caché tras una actualización.
fn current_version(command: &str, cwd: &Path) -> Option<String> {
    executable(command)?;
    let output = invoke(
        command,
        &["--version".into()],
        Some(cwd),
        Duration::from_secs(8),
        &[],
    )
    .ok()?;
    first_semver(&format!("{} {}", output.stdout, output.stderr))
}

/// Descubre con caché. `force` ignora la caché (acción "Refresh" del usuario).
pub fn discover_cached(
    adapters: &Registry,
    root: &Path,
    kind: &str,
    cwd: &Path,
    force: bool,
) -> Report {
    let Some(adapter) = adapters.get(kind) else {
        return Report::empty(kind);
    };
    let path = cache_path(root, kind, cwd);
    if !force {
        if let Ok(entry) = load_json::<Entry>(&path) {
            let fresh = now_ms().saturating_sub(entry.ts) < TTL_MS;
            if fresh && entry.version == current_version(adapter.command(), cwd) {
                return entry.report;
            }
        }
    }
    let report = adapter.discover(cwd);
    if report.version.is_some() {
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = save_json(
            &path,
            &Entry {
                ts: now_ms(),
                version: report.version.clone(),
                report: report.clone(),
            },
        );
    }
    report
}

/// Descubre todos los arneses en paralelo usando la caché.
pub fn discover_all_cached(
    adapters: &Registry,
    root: &Path,
    cwd: &Path,
    force: bool,
) -> std::collections::BTreeMap<String, Report> {
    std::thread::scope(|scope| {
        let handles: Vec<_> = adapters
            .keys()
            .map(|kind| scope.spawn(move || discover_cached(adapters, root, kind, cwd, force)))
            .collect();
        handles
            .into_iter()
            .filter_map(|h| h.join().ok())
            .map(|r| (r.kind.clone(), r))
            .collect()
    })
}
