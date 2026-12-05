// Fuentes del repo (powershell/fonts/): se instalan POR USUARIO, sin administrador:
// copia a %LOCALAPPDATA%\Microsoft\Windows\Fonts y registro en HKCU. Nunca se desinstala ninguna fuente.
// El trabajo real lo hace un script de pwsh (constante de abajo); aquí solo se prepara, se ejecuta y se interpreta.
import { join } from "./util.js";
import { walk } from "./scan.js";

export const FONTS_DIR = "powershell/fonts";
export const FONT_EXT = /\.(ttf|otf|ttc)$/i;
export const FONT_LABEL = { installed: "instalada", missing: "falta", outdated: "desactualizada", error: "error" };
export const fontSeverity = (state) => (state === "installed" ? "ok" : state === "error" ? "bad" : "warn");
export const FONTS_RESTART_NOTE = "Las apps que ya estén abiertas deben reiniciarse para ver las fuentes nuevas.";

/**
 * Script temporal. Recibe todo por parámetros (-Mode, -Source): ninguna ruta se interpola en su texto.
 * check: informa del estado de cada fuente (JSON). install: copia y registra solo lo que falta o cambió (idempotente).
 * Nombre en el registro: «<Familia> - <archivo> (TrueType|OpenType)»; el nombre de archivo evita que regular y negrita
 * de una misma familia compartan valor y se pisen. Se elimina a sí mismo al terminar.
 */
export const FONTS_SCRIPT = String.raw`param(
  [Parameter(Mandatory)][ValidateSet('check','install')][string]$Mode,
  [Parameter(Mandatory)][string]$Source
)
$ErrorActionPreference = 'Stop'
$code = 0
try {
  Add-Type -AssemblyName System.Drawing
  $Source = (Resolve-Path -LiteralPath $Source).ProviderPath
  $dest = Join-Path $env:LOCALAPPDATA 'Microsoft\Windows\Fonts'
  $reg = 'HKCU:\Software\Microsoft\Windows NT\CurrentVersion\Fonts'
  $files = @(Get-ChildItem -LiteralPath $Source -Recurse -File | Where-Object { $_.Extension -in '.ttf', '.otf', '.ttc' } | Sort-Object FullName)
  $dup = @($files | Group-Object Name | Where-Object { $_.Count -gt 1 } | ForEach-Object { $_.Name })
  if ($dup.Count) { throw ('Hay archivos con el mismo nombre en subcarpetas distintas: ' + ($dup -join ', ')) }
  $report = @()
  $lines = @()
  foreach ($f in $files) {
    $rel = $f.FullName.Substring($Source.Length).TrimStart('\', '/').Replace('\', '/')
    try {
      $pfc = [System.Drawing.Text.PrivateFontCollection]::new()
      try { $pfc.AddFontFile($f.FullName); $family = (@($pfc.Families | ForEach-Object { $_.Name }) -join ' & ') } finally { $pfc.Dispose() }
      $kind = if ($f.Extension -eq '.otf') { 'OpenType' } else { 'TrueType' }
      $regName = "$family - $($f.BaseName) ($kind)"
      $hash = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash.ToLower()
      $target = Join-Path $dest $f.Name
      $destHash = $null
      if (Test-Path -LiteralPath $target) { $destHash = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLower() }
      $current = $null
      if (Test-Path -LiteralPath $reg) { $current = (Get-ItemProperty -LiteralPath $reg -Name $regName -ErrorAction SilentlyContinue).$regName }
      $registered = ($current -eq $target)
      if ($Mode -eq 'install') {
        if ($destHash -ne $hash -or -not $registered) {
          New-Item -ItemType Directory -Force -Path $dest | Out-Null
          Copy-Item -LiteralPath $f.FullName -Destination $target -Force
          if (-not (Test-Path -LiteralPath $reg)) { New-Item -Path $reg -Force | Out-Null }
          New-ItemProperty -LiteralPath $reg -Name $regName -Value $target -PropertyType String -Force | Out-Null
          $lines += "installed $rel"
        } else { $lines += "skip $rel" }
      } else {
        $report += [pscustomobject]@{ rel = $rel; family = $family; regName = $regName; hash = $hash; destHash = $destHash; registered = $registered }
      }
    } catch {
      $code = 1
      $msg = $_.Exception.Message
      if ($Mode -eq 'install') { $lines += "failed $rel : $msg" } else { $report += [pscustomobject]@{ rel = $rel; error = $msg } }
    }
  }
  if ($Mode -eq 'check') { ConvertTo-Json -InputObject @($report) -Compress -Depth 4 } else { $lines }
  if ($Mode -eq 'install' -and $code -ne 0) { Write-Output 'Alguna fuente no se pudo instalar: si esta en uso, cierra las apps que la usan y reintenta.' }
} catch {
  Write-Output $_.Exception.Message
  $code = 1
} finally {
  Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue
}
if ($Mode -eq 'check' -and $code -ne 0 -and -not $report) { exit 1 }
exit $(if ($Mode -eq 'install') { $code } else { 0 })
`;

/** Estado de una fuente a partir de lo que informó el script. Pura. */
export function fontState(f) {
  if (f.error) return "error";
  if (f.destHash == null || !f.registered) return "missing";
  return f.destHash === f.hash ? "installed" : "outdated";
}

/** Nombres de fuente (`font.face`) que usa un fragmento de Windows Terminal; [] si el JSON no es válido. Pura. */
export function wtFontFaces(text) {
  try {
    const profiles = JSON.parse(text)?.profiles;
    const faces = new Set();
    for (const p of [profiles?.defaults, ...(Array.isArray(profiles?.list) ? profiles.list : [])]) if (typeof p?.font?.face === "string") faces.add(p.font.face);
    return [...faces];
  } catch { return []; }
}

/** ¿Alguna fuente del repo tiene esa familia? Sin distinguir mayúsculas; una familia de `.ttc` puede traer varios nombres unidos por « & ». Pura. */
export const faceInRepo = (face, items) => (items || []).some((f) => String(f.family || "").toLowerCase().split(" & ").includes(String(face).toLowerCase()));

/** Interpreta la salida de `-Mode check`. Pura. */
export function parseFontsReport(out) {
  const m = String(out).match(/\[[\s\S]*\]\s*$/);
  if (!m) throw new Error(String(out).trim() || "La comprobación de fuentes no devolvió datos.");
  return JSON.parse(m[0]).map((f) => ({ ...f, state: fontState(f) }));
}

/** Ruta del script temporal en una carpeta que el proceso independiente también ve. */
export const newFontsScriptPath = () => `C:/Users/Public/dfm-fonts-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.ps1`;
export const fontsArgs = (script, mode, repo) => ["-NoProfile", "-File", script, "-Mode", mode, "-Source", join(repo, FONTS_DIR)];

/** Archivos de fuentes del repo (relativos a powershell/fonts/), en cualquier subcarpeta. */
export async function listFonts(host, repo) {
  return (await walk(host, join(repo, FONTS_DIR))).filter((f) => FONT_EXT.test(f.rel)).map((f) => f.rel);
}

/** Estado de las fuentes del repo. Sin fuentes (o sin carpeta) no es un error ni lanza ningún proceso. */
export async function readFonts(host, repo) {
  if (host.platform !== "win32") return { items: [], empty: false, unsupported: true };
  if (!(await listFonts(host, repo)).length) return { items: [], empty: true };
  const script = newFontsScriptPath();
  await host.writeText(script, FONTS_SCRIPT);
  const args = fontsArgs(script, "check", repo);
  // Debe ejecutarse fuera del proceso de la app (AppData y registro pueden estar virtualizados para ella).
  let r = host.execOutside ? await host.execOutside("pwsh", args, { cwd: repo, timeout: 90000 }) : null;
  if (!r || r.unavailable) r = await host.exec("pwsh", args, { cwd: repo, timeout: 90000 });
  if (r.code !== 0) throw new Error((r.err || r.out || `pwsh terminó con código ${r.code}`).trim());
  return { items: parseFontsReport(r.out), empty: false };
}
