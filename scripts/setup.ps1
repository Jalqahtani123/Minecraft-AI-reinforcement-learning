# Minecraft RL PvP bot - Windows 10/11 setup. Detects the GPU and installs the matching PyTorch build:
#   NVIDIA (nvidia-smi) -> CUDA wheels | Intel Arc / Iris -> XPU wheels | anything else -> CPU wheels.
# Override with the MCPVP_TORCH environment variable: cu128, cu126, xpu or cpu.
#
# Step 0 (before anything else): Java 21+, Python 3.10+ and Node.js 18+ (with npm) are checked together.
# Anything missing is listed at once with download links, and the script exits cleanly (no stack trace).
$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

# Any unexpected error ends in one readable line instead of a raw PowerShell error block.
trap {
    Write-Host ""
    Write-Host "Setup stopped: $($_.Exception.Message)" -ForegroundColor Red
    exit 1
}

function Run([string]$Exe, [string[]]$Arguments) {
    & $Exe @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Command failed ($LASTEXITCODE): $Exe $($Arguments -join ' ')" }
}

# Runs "exe args" through cmd so stderr text never becomes a PowerShell error; returns @{ Code; Text }.
function Invoke-Quiet([string]$CommandLine) {
    $text = ""
    try { $text = (& cmd /c "$CommandLine 2>&1" | Out-String).Trim() } catch { $text = "" }
    return @{ Code = $LASTEXITCODE; Text = $text }
}

# Runs an executable directly (paths with spaces are fine); returns @{ Code; Text } and never throws.
function Invoke-Direct([string]$Exe, [string[]]$Arguments) {
    $old = $ErrorActionPreference
    $ErrorActionPreference = "Continue"
    $text = ""; $code = 1
    try { $text = (& $Exe @Arguments 2>&1 | Out-String).Trim(); $code = $LASTEXITCODE } catch { }
    $ErrorActionPreference = $old
    return @{ Code = $code; Text = $text }
}

function Update-SessionPath {
    $env:Path = [Environment]::GetEnvironmentVariable("Path", "Machine") + ";" + [Environment]::GetEnvironmentVariable("Path", "User")
}

# ---- Requirement checks ----------------------------------------------------------------------------
function Get-JavaMajor {
    if (-not (Get-Command java -ErrorAction SilentlyContinue)) { return 0 }
    $r = Invoke-Quiet "java -version"
    if ($r.Text -match 'version "(\d+)(\.(\d+))?') {
        $major = [int]$Matches[1]
        if ($major -eq 1 -and $Matches[3]) { $major = [int]$Matches[3] }
        return $major
    }
    return 0
}

# Finds a REAL Python 3.10+. The Microsoft Store "python.exe" stub in ...\WindowsApps is ignored (it exits with 9009
# or opens the Store). Tries the "py -3" launcher, "python3" / "python" on PATH, then the python.org default install
# folders. Returns @{ Exe; Args } or $null.
function Find-Python {
    $candidates = @()
    if (Get-Command py -ErrorAction SilentlyContinue) { $candidates += , @{ Exe = "py"; Args = @("-3"); Line = "py -3 --version" } }
    $python = Get-Command python -ErrorAction SilentlyContinue
    if ($python -and ($python.Source -notmatch '\\WindowsApps\\' -or $python.Source -match 'PythonSoftwareFoundation')) {
        $candidates += , @{ Exe = "python"; Args = @(); Line = "python --version" }
    }
    $python3 = Get-Command python3 -ErrorAction SilentlyContinue
    if ($python3 -and ($python3.Source -notmatch '\\WindowsApps\\' -or $python3.Source -match 'PythonSoftwareFoundation')) {
        $candidates += , @{ Exe = "python3"; Args = @(); Line = "python3 --version" }
    }
    foreach ($root in @("$env:LOCALAPPDATA\Programs\Python", $env:ProgramFiles, "C:\")) {
        if (-not $root -or -not (Test-Path $root)) { continue }
        foreach ($dir in (Get-ChildItem $root -Directory -Filter "Python3*" -ErrorAction SilentlyContinue)) {
            $exe = Join-Path $dir.FullName "python.exe"
            if (Test-Path $exe) { $candidates += , @{ Exe = $exe; Args = @(); Direct = $true } }
        }
    }
    foreach ($c in $candidates) {
        if ($c.Direct) { $r = Invoke-Direct $c.Exe @("--version") } else { $r = Invoke-Quiet $c.Line }
        if ($r.Code -eq 9009 -or $r.Code -ne 0) { continue }
        if ($r.Text -match 'Python (\d+)\.(\d+)' -and (([int]$Matches[1] -gt 3) -or ([int]$Matches[1] -eq 3 -and [int]$Matches[2] -ge 10))) { return $c }
    }
    return $null
}

function Test-NodeNpm {
    if (-not (Get-Command node -ErrorAction SilentlyContinue) -or -not (Get-Command npm -ErrorAction SilentlyContinue)) { return $false }
    $n = Invoke-Quiet "node -v"
    if ($n.Code -ne 0 -or $n.Text -notmatch '^v(\d+)' -or [int]$Matches[1] -lt 18) { return $false }
    $m = Invoke-Quiet "npm -v"
    return ($m.Code -eq 0 -and $m.Text -match '^\d+\.')
}

Write-Host "== Minecraft RL PvP Bot setup ==" -ForegroundColor Cyan
Write-Host "Checking requirements (Java 21+, Python 3.10+, Node.js 18+)..."

$missing = @()

if ((Get-JavaMajor) -lt 21) {
    # Try an automatic install first; a cancelled or failed install falls through to the [MISSING] message.
    if (Get-Command winget -ErrorAction SilentlyContinue) {
        Write-Host "Java 21+ not found - installing Eclipse Temurin 21 JRE with winget..." -ForegroundColor Cyan
        try { & winget install --id EclipseAdoptium.Temurin.21.JRE -e --accept-source-agreements --accept-package-agreements } catch { }
        # winget can return non-zero when the package is already current, so verify by looking for java instead
        Update-SessionPath
        if ((Get-JavaMajor) -lt 21) {
            $jre = Get-ChildItem "$env:ProgramFiles\Eclipse Adoptium" -Filter java.exe -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
            if ($jre) { $env:Path = "$($jre.DirectoryName);$env:Path" }
        }
    }
    if ((Get-JavaMajor) -lt 21) { $missing += "java" }
}

$Python = Find-Python
if (-not $Python) { $missing += "python" }
if (-not (Test-NodeNpm)) { $missing += "node" }

if ($missing.Count -gt 0) {
    Write-Host ""
    if ($missing -contains "java") {
        Write-Host "[MISSING] Java 21 is required " -NoNewline -ForegroundColor Red; Write-Host ([string][char]0x2014 + " the local Minecraft server will not work without it.")
        Write-Host "Download: https://adoptium.net  |  Or run: winget install -e --id EclipseAdoptium.Temurin.21.JRE"
        Write-Host ""
    }
    if ($missing -contains "python") {
        Write-Host "[MISSING] Python 3.10+ is required " -NoNewline -ForegroundColor Red; Write-Host ([string][char]0x2014 + " the AI trainer will not work without it.")
        Write-Host 'Download: https://www.python.org/downloads/ (check "Add python.exe to PATH")  |  Or run: winget install -e --id Python.Python.3.12'
        Write-Host ""
    }
    if ($missing -contains "node") {
        Write-Host "[MISSING] Node.js 18+ is required " -NoNewline -ForegroundColor Red; Write-Host ([string][char]0x2014 + " the dashboard and bot bridge will not work without it.")
        Write-Host "Download LTS: https://nodejs.org  |  Or run: winget install -e --id OpenJS.NodeJS.LTS"
        Write-Host ""
    }
    Write-Host "The project will not work until the requirement(s) above are installed." -ForegroundColor Yellow
    Write-Host "After installing, CLOSE this window, open a new terminal (so it sees the new PATH), and run this again." -ForegroundColor Yellow
    exit 2
}
Write-Host "Java, Python and Node.js OK." -ForegroundColor Green

if (-not (Test-Path ".venv")) {
    Write-Host "Creating virtual environment (.venv)..."
    Run $Python.Exe ($Python.Args + @("-m", "venv", ".venv"))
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

Write-Host "Checking config/ (recreates missing or broken settings / rewards files from the built-in defaults)..." -ForegroundColor Cyan
Run "node" @("bot/defaults.js")

Write-Host "Setting up the local PaperMC 1.21.11 training server (local_server/)..." -ForegroundColor Cyan
# Downloads the latest Paper build to local_server/paper.jar, writes eula.txt, server.properties,
# bukkit.yml (connection-throttle: -1) and ops.json (Referee pre-opped at level 4).
Run "node" @("scripts/setup_local_server.js")

Write-Host "Checking which compute hardware PyTorch can use..." -ForegroundColor Cyan
& $py -m rl.device   # lists Auto / CPU / Intel Arc XPU / NVIDIA CUDA and what this PC would really use

Write-Host "Setup complete. Next: double-click START.bat (opens the dashboard at http://localhost:3001; pick a mode there). Updates and repairs: UPDATE_REPAIR.bat" -ForegroundColor Green
