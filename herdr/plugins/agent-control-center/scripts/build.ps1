<#
.SYNOPSIS
    Compila `acc` en modo release y lo copia a bin/ para que Herdr lo encuentre.
.DESCRIPTION
    `herdr plugin link` no ejecuta [[build]], así que este script debe correr antes de enlazar.
    En Windows usa el toolchain GNU si no hay enlazador MSVC (link.exe) disponible.
.PARAMETER Toolchain
    Toolchain de rustup a usar. Por defecto: GNU en Windows sin MSVC; el predeterminado en otro caso.
.PARAMETER Test
    Ejecuta `cargo test --workspace` antes de compilar.
#>
[CmdletBinding()]
param(
    [string]$Toolchain,
    [switch]$Test
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$cargoBin = Join-Path $HOME '.cargo/bin'
if ((Test-Path $cargoBin) -and -not ($env:PATH -split [IO.Path]::PathSeparator -contains $cargoBin)) {
    $env:PATH = "$cargoBin$([IO.Path]::PathSeparator)$env:PATH"
}
if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    throw 'No se encontró cargo. Instala Rust con rustup (https://rustup.rs).'
}

$cargoArgs = @()
if (-not $Toolchain -and $IsWindows -and -not (Get-Command link.exe -ErrorAction SilentlyContinue)) {
    $Toolchain = 'stable-x86_64-pc-windows-gnu'
}
if ($Toolchain) {
    $cargoArgs += "+$Toolchain"
}

Push-Location $root
try {
    if ($Test) {
        & cargo @cargoArgs test --workspace
        if ($LASTEXITCODE) { throw "cargo test falló ($LASTEXITCODE)." }
    }
    & cargo @cargoArgs build --release -p acc
    if ($LASTEXITCODE) { throw "cargo build falló ($LASTEXITCODE)." }

    $name = if ($IsWindows) { 'acc.exe' } else { 'acc' }
    $binDir = Join-Path $root 'bin'
    New-Item -ItemType Directory -Force -Path $binDir | Out-Null
    $target = Join-Path $binDir $name
    # Copia a un temporal y renombra: si Herdr tiene el binario abierto, el error es explícito.
    $temporary = "$target.new"
    Copy-Item -Force (Join-Path $root "target/release/$name") $temporary
    Move-Item -Force $temporary $target
    Write-Host "Binario listo: $target"
    Write-Host "Enlaza el plugin con: herdr plugin link `"$root`""
}
finally {
    Pop-Location
}
