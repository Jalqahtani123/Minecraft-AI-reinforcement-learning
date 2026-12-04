# Minecraft RL PvP bot - Windows 11 setup (Intel Arc iGPU via native torch.xpu)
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
        throw "'$tool' was not found on PATH. Install Python 3.10-3.12 and Node.js 18+ first."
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

Write-Host "Installing PyTorch with Intel XPU support..." -ForegroundColor Cyan
Run $py @("-m", "pip", "install", "torch", "torchvision", "torchaudio", "--index-url", "https://download.pytorch.org/whl/xpu")

Write-Host "Installing gymnasium, stable-baselines3, websockets..." -ForegroundColor Cyan
Run $py @("-m", "pip", "install", "-r", "rl/requirements.txt")

Write-Host "Installing Node.js bot dependencies (mineflayer, prismarine-viewer, ws)..." -ForegroundColor Cyan
Run "npm" @("install", "--no-audit", "--no-fund")

New-Item -ItemType Directory -Force -Path "models", "logs", "local_server" | Out-Null

Write-Host "Setting up the local PaperMC 1.21.11 training server (local_server/)..." -ForegroundColor Cyan
# Downloads the latest Paper build to local_server/paper.jar, writes eula.txt, server.properties,
# bukkit.yml (connection-throttle: -1) and ops.json (Referee pre-opped at level 4).
Run "node" @("scripts/setup_local_server.js")

Write-Host "Checking for the Intel Arc iGPU..." -ForegroundColor Cyan
& $py -c "import torch; print('torch', torch.__version__); ok = hasattr(torch, 'xpu') and torch.xpu.is_available(); print('XPU available:', ok); print('Active Compute Device: Intel Arc iGPU (xpu)' if ok else 'XPU NOT available - update your Intel graphics driver')"

Write-Host "Setup complete. Next: scripts\train.bat (starts the local server for you)" -ForegroundColor Green
