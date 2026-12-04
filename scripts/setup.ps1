# Minecraft RL PvP bot - Windows 10/11 setup. Detects the GPU and installs the matching PyTorch build:
#   NVIDIA (nvidia-smi) -> CUDA wheels | Intel Arc / Iris -> XPU wheels | anything else -> CPU wheels.
# Override with the MCPVP_TORCH environment variable: cu128, cu126, xpu or cpu.
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

function Run([string]$Exe, [string[]]$Arguments) {
    & $Exe @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Command failed ($LASTEXITCODE): $Exe $($Arguments -join ' ')" }
}

Write-Host "== Minecraft RL PvP Bot setup ==" -ForegroundColor Cyan
foreach ($tool in "python", "node", "npm") {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "'$tool' was not found on PATH. Install Python 3.10-3.14 and Node.js 18+ first."
    }
}

# Java 21+ is needed by the local Paper server; install it first if it is missing.
function Get-JavaMajor {
    if (-not (Get-Command java -ErrorAction SilentlyContinue)) { return 0 }
    $line = (& cmd /c "java -version 2>&1" | Select-Object -First 1)
    if ($line -match '"(\d+)(\.(\d+))?') {
        $major = [int]$Matches[1]
        if ($major -eq 1 -and $Matches[3]) { $major = [int]$Matches[3] }
        return $major
    }
    return 0
}

if ((Get-JavaMajor) -lt 21) {
    Write-Host "Java 21+ not found - installing Eclipse Temurin 21 JRE with winget..." -ForegroundColor Cyan
    if (-not (Get-Command winget -ErrorAction SilentlyContinue)) {
        throw "winget is not available. Install Java 21 manually from https://adoptium.net and run again."
    }
    & winget install --id EclipseAdoptium.Temurin.21.JRE -e --accept-source-agreements --accept-package-agreements
    # winget can return non-zero when the package is already current, so verify by looking for java instead
    $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
    if ((Get-JavaMajor) -lt 21) {
        $found = Get-ChildItem "$env:ProgramFiles\Eclipse Adoptium" -Filter java.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $found) { throw "Java 21 install failed. Install it manually from https://adoptium.net and run again." }
    }
}
Write-Host "Java OK." -ForegroundColor Green

if (-not (Test-Path ".venv")) {
    Write-Host "Creating virtual environment (.venv)..."
    Run "python" @("-m", "venv", ".venv")
}
$py = Join-Path $Root ".venv\Scripts\python.exe"

Run $py @("-m", "pip", "install", "--upgrade", "pip")

# ---- Smart PyTorch installer: pick the wheel for this PC's GPU -------------------------------------
function Get-GpuNames {
    try { return @(Get-CimInstance Win32_VideoController -ErrorAction Stop | ForEach-Object { $_.Name }) } catch { return @() }
}
function Get-TorchFlavor {
    if ($env:MCPVP_TORCH) { return $env:MCPVP_TORCH.ToLower() }
    if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) {
        try {
            & cmd /c "nvidia-smi -L >nul 2>nul"
            if ($LASTEXITCODE -eq 0) { return "cu128" }
        } catch { }
    }
    $gpus = (Get-GpuNames) -join "; "
    if ($gpus -match "NVIDIA") { return "cu128" }
    if ($gpus -match "Intel.*(Arc|Iris)") { return "xpu" }
    return "cpu"
}
$TorchIndex = @{
    "cu128" = "https://download.pytorch.org/whl/cu128"
    "cu126" = "https://download.pytorch.org/whl/cu126"
    "xpu"   = "https://download.pytorch.org/whl/xpu"
    "cpu"   = "https://download.pytorch.org/whl/cpu"
}
$Flavor = Get-TorchFlavor
if (-not $TorchIndex.ContainsKey($Flavor)) { throw "MCPVP_TORCH=$Flavor is not one of: $($TorchIndex.Keys -join ', ')" }
$Gpus = (Get-GpuNames) -join ", "
if ($Gpus) { Write-Host "Graphics found: $Gpus" }
switch ($Flavor) {
    { $_ -like "cu*" } { Write-Host "NVIDIA GPU detected - installing PyTorch with CUDA ($Flavor)..." -ForegroundColor Cyan }
    "xpu" { Write-Host "Intel Arc / Iris graphics detected - installing PyTorch with Intel XPU support..." -ForegroundColor Cyan }
    default {
        Write-Host "No NVIDIA or Intel Arc GPU detected - installing the CPU build of PyTorch (works on any PC)." -ForegroundColor Cyan
        if ($Gpus -match "AMD|Radeon") {
            Write-Host "  AMD GPU found: PyTorch has no official Windows AMD build. Optional: pip install torch-directml," -ForegroundColor Yellow
            Write-Host "  then pick 'Other GPU' in the dashboard's Compute Hardware selector." -ForegroundColor Yellow
        }
    }
}
Run $py @("-m", "pip", "install", "torch", "torchvision", "torchaudio", "--index-url", $TorchIndex[$Flavor])

Write-Host "Installing gymnasium, stable-baselines3, websockets..." -ForegroundColor Cyan
Run $py @("-m", "pip", "install", "-r", "rl/requirements.txt")

Write-Host "Installing Node.js bot dependencies (mineflayer, vec3, ws)..." -ForegroundColor Cyan
Run "npm" @("install", "--no-audit", "--no-fund")

New-Item -ItemType Directory -Force -Path "models", "logs", "local_server" | Out-Null

Write-Host "Setting up the local PaperMC 1.21.11 training server (local_server/)..." -ForegroundColor Cyan
# Downloads the latest Paper build to local_server/paper.jar, writes eula.txt, server.properties,
# bukkit.yml (connection-throttle: -1) and ops.json (Referee pre-opped at level 4).
Run "node" @("scripts/setup_local_server.js")

Write-Host "Checking which compute hardware PyTorch can use..." -ForegroundColor Cyan
& $py -m rl.device   # lists Auto / CPU / Intel Arc XPU / NVIDIA CUDA and what this PC would really use

Write-Host "Setup complete. Next: double-click START.bat (starts everything and opens the dashboard)" -ForegroundColor Green
