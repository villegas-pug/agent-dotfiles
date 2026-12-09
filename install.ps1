#requires -Version 7
<#
.SYNOPSIS
    Enlaza las configuraciones versionadas de Codex, OpenCode y Claude Code.
.DESCRIPTION
    El clon que contiene este script es la fuente de verdad. Solo se reemplazan
    las rutas mapeadas; nunca se crean archivos .bak-*.
#>
[CmdletBinding()]
param(
    [switch]$DryRun,
    [switch]$Doctor,
    [switch]$Uninstall,
    [switch]$Force,
    # Orígenes del mapeo (p. ej. herdr/config.toml) que se omiten en esta ejecución; admite una lista separada por comas.
    [string[]]$Skip = @()
)

$ErrorActionPreference = 'Stop'
$Skip = @($Skip | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
$repoRoot = $PSScriptRoot

if ($Doctor -and ($DryRun -or $Uninstall)) {
    throw '-Doctor no puede combinarse con -DryRun ni -Uninstall.'
}

# herdr guarda su configuración en %APPDATA% en Windows y en XDG_CONFIG_HOME en Linux/macOS.
$herdrConfigDir = if ($IsWindows) {
    Join-Path $env:APPDATA 'herdr'
} elseif ($env:XDG_CONFIG_HOME) {
    Join-Path $env:XDG_CONFIG_HOME 'herdr'
} else {
    Join-Path $HOME '.config/herdr'
}

# -Force se conserva como alias de la instalación normal para llamadas antiguas.
# No habilita respaldos ni amplía el alcance de los mapeos.
$targets = @(
    @{ Source = 'AGENTS.md'; Target = (Join-Path $HOME '.codex/AGENTS.md') },
    @{ Source = 'AGENTS.md'; Target = (Join-Path $HOME '.config/opencode/AGENTS.md') },
    @{ Source = 'AGENTS.md'; Target = (Join-Path $HOME '.claude/CLAUDE.md') },
    @{ Source = 'codex/agents'; Target = (Join-Path $HOME '.codex/agents') },
    @{ Source = 'codex/skills'; Target = (Join-Path $HOME '.codex/skills') },
    @{ Source = 'opencode/agents'; Target = (Join-Path $HOME '.config/opencode/agents') },
    @{ Source = 'opencode/commands'; Target = (Join-Path $HOME '.config/opencode/commands') },
    @{ Source = 'opencode/themes'; Target = (Join-Path $HOME '.config/opencode/themes') },
    @{ Source = 'claude/agents'; Target = (Join-Path $HOME '.claude/agents') },
    @{ Source = 'claude/rules'; Target = (Join-Path $HOME '.claude/rules') },
    @{ Source = 'claude/commands'; Target = (Join-Path $HOME '.claude/commands') },
    @{ Source = 'claude/statusline.js'; Target = (Join-Path $HOME '.claude/statusline.js') },
    @{ Source = 'codex/config.toml'; Target = (Join-Path $HOME '.codex/config.toml'); Materialize = $true },
    @{ Source = 'claude/claude.json'; Target = (Join-Path $HOME '.claude.json'); Materialize = $true },
    # Al desinstalar se materializan como copia para no dejar al arnés sin configuración.
    @{ Source = 'claude/settings.json'; Target = (Join-Path $HOME '.claude/settings.json'); Materialize = $true },
    @{ Source = 'opencode/opencode.jsonc'; Target = (Join-Path $HOME '.config/opencode/opencode.jsonc'); Materialize = $true },
    @{ Source = 'opencode/dcp.jsonc'; Target = (Join-Path $HOME '.config/opencode/dcp.jsonc'); Materialize = $true },
    # Solo el archivo: el directorio de herdr contiene sockets, logs y sesiones.
    @{ Source = 'herdr/config.toml'; Target = (Join-Path $herdrConfigDir 'config.toml'); Materialize = $true },
    # Solo el archivo: ~/.config/opencode/plugins es de herdr y de la máquina; enlazar el directorio lo borraría.
    @{ Source = 'opencode/plugins/session-rename.ts'; Target = (Join-Path $HOME '.config/opencode/plugins/session-rename.ts') },
    # Perfil de PowerShell 7 del usuario actual (respeta un Documents redirigido a OneDrive).
    @{ Source = 'powershell/Microsoft.PowerShell_profile.ps1'; Target = $PROFILE.CurrentUserCurrentHost; Materialize = $true }
)

# Solo el archivo del tema: %LOCALAPPDATA%\oh-my-posh\themes contiene los demás temas de la máquina.
if ($IsWindows) {
    $targets += @{ Source = 'powershell/themes/jandedobbeleer.omp.json'; Target = (Join-Path $env:LOCALAPPDATA 'oh-my-posh/themes/jandedobbeleer.omp.json'); Materialize = $true }
}

# Mods de Claude Code: claude/mods es un marketplace local (claude/mods/.claude-plugin/marketplace.json).
# Más abajo se registra con el CLI apuntando a esa carpeta del clon y se instala cada mod listado; así no
# hay enlaces simbólicos de por medio (el motor rechaza módulos cuyo realpath sale del marketplace) ni
# separadores de ruta que dependan del sistema operativo.
# Añadir un mod: crear su carpeta, listarlo en marketplace.json y volver a ejecutar este script.
$claudeMods = Join-Path $repoRoot 'claude/mods'
$modsMarketplace = 'dotfiles-mods'

# Convención: toda skill de opencode/skills es compartida por defecto y se
# instala una sola vez en ~/.claude/skills (OpenCode también lo descubre),
# evitando dos definiciones con el mismo nombre. Las listadas en $openCodeOnly
# son exclusivas de OpenCode: conservan su ruta nativa y nunca se presentan
# a Claude. El catálogo ya no vive en este script: añadir una skill compartida
# no requiere editarlo, basta crear su directorio y reinstalar.
$openCodeOnly = @()
$openCodeSkills = Join-Path $repoRoot 'opencode/skills'
$openCodeSkillsTarget = Join-Path $HOME '.config/opencode/skills'
$claudeSkillsTarget = Join-Path $HOME '.claude/skills'
$skillShadowPaths = @()

# Nombres de skills renombradas. Sus enlaces antiguos se retiran solo si son enlaces simbólicos.
$renamedSkills = @('dotfiles', 'sync-agents', 'harness-sync')

foreach ($skill in Get-ChildItem -LiteralPath $openCodeSkills -Directory) {
    if ($skill.Name -in $openCodeOnly) {
        $targets += @{ Source = "opencode/skills/$($skill.Name)"; Target = (Join-Path $openCodeSkillsTarget $skill.Name) }
        $skillShadowPaths += @{ Path = (Join-Path $claudeSkillsTarget $skill.Name); Reason = 'skill exclusiva de OpenCode fuera de su directorio' }
    } else {
        $targets += @{ Source = "opencode/skills/$($skill.Name)"; Target = (Join-Path $claudeSkillsTarget $skill.Name) }
        $skillShadowPaths += @{ Path = (Join-Path $openCodeSkillsTarget $skill.Name); Reason = 'skill compartida duplicada en el directorio exclusivo' }
    }
}

# Una distribución incompleta no debe provocar la eliminación de ningún destino.
foreach ($entry in $targets) {
    if (-not (Test-Path -LiteralPath (Join-Path $repoRoot $entry.Source))) {
        throw "Falta en el clon: $($entry.Source)"
    }
}

function Get-LinkState {
    param([string]$Target, [string]$Source)
    $item = Get-Item -LiteralPath $Target -Force -ErrorAction SilentlyContinue
    if (-not $item) { return 'missing' }
    if ($item.LinkType -ne 'SymbolicLink') { return 'real' }
    $expected = [IO.Path]::GetRelativePath([IO.Path]::GetDirectoryName($Target), $Source)
    if ($item.Target -eq $expected) { return 'linked' }
    return 'other-link'
}

function Remove-MappedPath {
    param([string]$Target)
    $item = Get-Item -LiteralPath $Target -Force -ErrorAction SilentlyContinue
    if (-not $item) { return }
    try {
        if ($item.LinkType) {
            Remove-Item -LiteralPath $Target -Force -ErrorAction Stop
        } else {
            Remove-Item -LiteralPath $Target -Recurse -Force -ErrorAction Stop
        }
    } catch {
        # Un enlace o punto de reanálisis roto (p. ej. con destino en un volumen desconectado) no se puede resolver
        # y puede tener LinkType vacío: se elimina el propio enlace, sin seguirlo. Un destino real que falla sigue siendo un error.
        # GetAttributes no sigue el enlace, así que funciona aunque el destino no se pueda resolver.
        $attrs = $null
        try { $attrs = [IO.File]::GetAttributes($Target) } catch { }
        $isReparse = $null -ne $attrs -and [bool]($attrs -band [IO.FileAttributes]::ReparsePoint)
        if (-not $item.LinkType -and -not $isReparse) { throw }
        if ($attrs -band [IO.FileAttributes]::Directory) { [IO.Directory]::Delete($Target) } else { [IO.File]::Delete($Target) }
    }
}

function Test-DeveloperMode {
    # Fuera de Windows los enlaces simbólicos no requieren permisos especiales.
    if (-not $IsWindows) { return $true }
    $key = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\AppModelUnlock'
    if (-not (Test-Path -LiteralPath $key)) { return $false }
    return (Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue).AllowDevelopmentWithoutDevLicense -eq 1
}

if (-not ($Doctor -or $Uninstall -or $DryRun) -and -not (Test-DeveloperMode)) {
    throw 'Windows Developer Mode debe estar activo para crear los enlaces simbólicos.'
}

# Migración del enlace anterior, que ocupaba todo el directorio de skills.
# El nuevo esquema deja el directorio real y enlaza únicamente cada skill propia.
$legacy = Get-Item -LiteralPath $openCodeSkillsTarget -Force -ErrorAction SilentlyContinue
if ($Doctor) {
    if ($legacy -and $legacy.LinkType) {
        "WARN $openCodeSkillsTarget (enlace antiguo; reinstalar para migrar)"
    }
} elseif (-not $Uninstall -and $legacy -and $legacy.LinkType) {
    if ($DryRun) {
        "would-replace $openCodeSkillsTarget (enlace antiguo por directorio de skills exclusivas)"
    } else {
        Remove-Item -LiteralPath $openCodeSkillsTarget -Force
    }
}

# Limpiar enlaces de skills ubicados fuera de su destino correspondiente.
# Si el directorio antiguo es un enlace, eliminarlo basta: su destino se conserva.
if (-not $Uninstall -and -not ($legacy -and $legacy.LinkType)) {
    foreach ($shadow in $skillShadowPaths) {
        if (-not (Get-Item -LiteralPath $shadow.Path -Force -ErrorAction SilentlyContinue)) { continue }
        if ($Doctor) {
            "WARN $($shadow.Path) ($($shadow.Reason))"
        } elseif ($DryRun) {
            "would-replace $($shadow.Path) ($($shadow.Reason))"
        } else {
            Remove-MappedPath -Target $shadow.Path
        }
    }
}

# Un nombre antiguo sin destino en el clon deja un enlace roto; se retira aquí.
foreach ($name in $renamedSkills) {
    $stale = Join-Path $claudeSkillsTarget $name
    $item = Get-Item -LiteralPath $stale -Force -ErrorAction SilentlyContinue
    if (-not $item -or $item.LinkType -ne 'SymbolicLink') { continue }
    if ($Doctor) { "WARN $stale (skill renombrada; reinstalar para retirar el enlace)" }
    elseif ($DryRun) { "would-remove $stale (skill renombrada)" }
    else { Remove-Item -LiteralPath $stale -Force }
}

foreach ($entry in $targets) {
    if ($entry.Source -in $Skip) {
        if (-not $Doctor) { "skip $($entry.Target) (omitido con -Skip)" }
        continue
    }
    $source = Join-Path $repoRoot $entry.Source
    $target = $entry.Target
    $state = Get-LinkState -Target $target -Source $source
    if ($legacy -and $legacy.LinkType -and -not $Uninstall -and
        [IO.Path]::GetDirectoryName($target) -eq $openCodeSkillsTarget) {
        # Al retirar el enlace del directorio antiguo, estos destinos quedan
        # vacíos; no son carpetas reales que la instalación vaya a borrar.
        $state = 'missing'
    }

    if ($Doctor) {
        if ($state -eq 'linked') { "OK $target -> $($entry.Source)" }
        else { "WARN $target ($state; origen esperado: $($entry.Source))" }
        continue
    }

    if ($Uninstall) {
        if ($state -ne 'linked') { "skip $target ($state)"; continue }
        if ($entry.Materialize) {
            if ($DryRun) { "would-materialize $target (copia del contenido en lugar del enlace)"; continue }
            Remove-Item -LiteralPath $target -Force
            Copy-Item -LiteralPath $source -Destination $target
            "materialized $target"
            continue
        }
        if ($DryRun) { "would-unlink $target"; continue }
        Remove-Item -LiteralPath $target -Force
        "unlinked $target"
        continue
    }

    if ($state -eq 'linked') { "OK $target"; continue }
    if ($DryRun) { "would-link $target ($state; reemplazo sin respaldo)"; continue }

    $parent = [IO.Path]::GetDirectoryName($target)
    if (-not (Test-Path -LiteralPath $parent)) {
        New-Item -ItemType Directory -Path $parent -Force | Out-Null
    }
    Remove-MappedPath -Target $target
    $relative = [IO.Path]::GetRelativePath($parent, $source)
    New-Item -ItemType SymbolicLink -Path $target -Target $relative | Out-Null
    "linked $target -> $($entry.Source)"
}

# Registro e instalación de los mods con el CLI de Claude Code (idempotente, igual en cualquier SO).
# La ruta del marketplace se calcula aquí (la del clon actual); nada específico del equipo se versiona.
# `claude plugin install` deja cada mod en enabledPlugins de ~/.claude/settings.json.
$marketplaceFile = Join-Path $claudeMods '.claude-plugin/marketplace.json'
if (Test-Path -LiteralPath $marketplaceFile) {
    if (-not (Get-Command claude -ErrorAction SilentlyContinue)) {
        if (-not $Doctor) { "WARN mods sin registrar: el comando claude no está en el PATH" }
    } else {
        $comparison = if ($IsWindows) { [StringComparison]::OrdinalIgnoreCase } else { [StringComparison]::Ordinal }
        $normalize = { param($p) [IO.Path]::GetFullPath($p).TrimEnd('\', '/') }
        $listing = (& claude plugin marketplace list 2>$null) -join "`n"
        $found = [regex]::Match($listing, "$([regex]::Escape($modsMarketplace))\s*\r?\n\s*Source: Folder \((?<path>[^)]+)\)")
        $isRegistered = [regex]::IsMatch($listing, "$([regex]::Escape($modsMarketplace))\s*\r?\n\s*Source:")
        $isCurrent = $found.Success -and [string]::Equals((& $normalize $found.Groups['path'].Value), (& $normalize $claudeMods), $comparison)
        $modNames = @((Get-Content -LiteralPath $marketplaceFile -Raw | ConvertFrom-Json).plugins | ForEach-Object { $_.name })

        $parsed = (& claude plugin list --json 2>$null) -join "`n" | ConvertFrom-Json -ErrorAction SilentlyContinue
        $items = if ($parsed -is [array]) { $parsed } elseif ($parsed.installed) { $parsed.installed } else { @() }
        $installed = @($items | ForEach-Object { $_.id })

        if ($Doctor) {
            if ($isCurrent) { "OK marketplace $modsMarketplace -> $claudeMods" }
            elseif ($isRegistered) { "WARN marketplace $modsMarketplace apunta a otra carpeta (ejecuta install.ps1)" }
            else { "WARN marketplace $modsMarketplace sin registrar (ejecuta install.ps1)" }
            foreach ($name in $modNames) {
                if ("$name@$modsMarketplace" -in $installed) { "OK mod $name" } else { "WARN mod $name sin instalar" }
            }
        } elseif ($Uninstall) {
            if (-not $isRegistered) { "skip marketplace $modsMarketplace (no registrado)" }
            elseif ($DryRun) { "would-unregister marketplace $modsMarketplace" }
            else { & claude plugin marketplace remove $modsMarketplace | Out-Null; "unregistered marketplace $modsMarketplace" }
        } else {
            if ($isRegistered -and -not $isCurrent) {
                if ($DryRun) { "would-replace marketplace $modsMarketplace (apunta a otra carpeta)"; $isRegistered = $false }
                else { & claude plugin marketplace remove $modsMarketplace | Out-Null; $isRegistered = $false; $installed = @(); "unregistered marketplace $modsMarketplace (carpeta distinta)" }
            }
            if (-not $isRegistered) {
                if ($DryRun) { "would-register marketplace $modsMarketplace ($claudeMods)" }
                else { & claude plugin marketplace add $claudeMods | Out-Null; "registered marketplace $modsMarketplace ($claudeMods)" }
            } else { "OK marketplace $modsMarketplace" }
            foreach ($name in $modNames) {
                if ("$name@$modsMarketplace" -in $installed) { "OK mod $name"; continue }
                if ($DryRun) { "would-install mod $name"; continue }
                & claude plugin install "$name@$modsMarketplace" --scope user | Out-Null
                "installed mod $name"
            }
        }
    }
}

# Enlaces antiguos de ~/.claude/mods (esquema anterior con CLAUDE_CODE_PLUGIN_DIRS): ya no se usan.
# Se retiran al final, una vez registrados e instalados los mods, para no dejar Git Flow sin cargar si algo falla.
$legacyModsDir = Join-Path $HOME '.claude/mods'
if (Test-Path -LiteralPath $legacyModsDir) {
    foreach ($link in Get-ChildItem -LiteralPath $legacyModsDir -Force | Where-Object { $_.LinkType -eq 'SymbolicLink' }) {
        if ($Doctor) { "WARN $($link.FullName) (enlace antiguo de mods; reinstalar para retirarlo)" }
        elseif ($DryRun) { "would-remove $($link.FullName) (enlace antiguo de mods)" }
        else { Remove-Item -LiteralPath $link.FullName -Force; "removed $($link.FullName) (enlace antiguo de mods)" }
    }
}
