param(
    [switch]$SkipMigrate,
    [switch]$NoBrowser
)

$ErrorActionPreference = "Stop"

$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$BackendDir = Join-Path $RepoRoot "backend"
$WebDir = Join-Path $RepoRoot "web"

function Test-TcpPort {
    param(
        [string]$HostName = "127.0.0.1",
        [int]$Port,
        [int]$TimeoutMs = 250
    )
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $async = $client.BeginConnect($HostName, $Port, $null, $null)
        if ($async.AsyncWaitHandle.WaitOne($TimeoutMs, $false)) {
            $client.EndConnect($async)
            return $true
        }
        return $false
    } catch {
        return $false
    } finally {
        $client.Close()
    }
}

function Wait-TcpPort {
    param(
        [string]$Name,
        [int]$Port,
        [int]$TimeoutSec = 20
    )
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    while ((Get-Date) -lt $deadline) {
        if (Test-TcpPort -Port $Port) {
            return $true
        }
        Start-Sleep -Milliseconds 300
    }
    Write-Warning "$Name did not start listening on 127.0.0.1:$Port within ${TimeoutSec}s."
    return $false
}

function Stop-ProcessTree {
    param([System.Diagnostics.Process]$Proc)
    if ($null -ne $Proc -and -not $Proc.HasExited) {
        & taskkill.exe /PID $Proc.Id /T /F 2>$null | Out-Null
    }
}

Write-Host "=== u-bot Local Dev Launcher ===" -ForegroundColor Cyan

# 1. Tool checks
if (-not (Get-Command uv -ErrorAction SilentlyContinue)) {
    Write-Error "uv not found in PATH. Please install uv first."
    exit 1
}
if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
    Write-Error "npm.cmd not found in PATH. Please install Node.js first."
    exit 1
}

# 2. Ensure backend/.env exists
$EnvFile = Join-Path $BackendDir ".env"
$EnvExample = Join-Path $BackendDir ".env.example"
if (-not (Test-Path $EnvFile)) {
    if (Test-Path $EnvExample) {
        Copy-Item $EnvExample $EnvFile
        Write-Host "[init] Created backend/.env from backend/.env.example" -ForegroundColor Yellow
    } else {
        Write-Error "Missing backend/.env and backend/.env.example."
        exit 1
    }
}

# 3. Ensure dependencies exist
if (-not (Test-Path (Join-Path $BackendDir ".venv"))) {
    Write-Host "[deps] Installing backend dependencies (uv sync)..." -ForegroundColor Yellow
    Push-Location $BackendDir
    try {
        uv sync
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally {
        Pop-Location
    }
}

if (-not (Test-Path (Join-Path $WebDir "node_modules"))) {
    Write-Host "[deps] Installing frontend dependencies (npm.cmd install)..." -ForegroundColor Yellow
    Push-Location $WebDir
    try {
        npm.cmd install
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally {
        Pop-Location
    }
}

# 4. Port conflict check
if (Test-TcpPort -Port 8000) {
    Write-Error "Port 8000 is already in use. Stop the existing backend process first."
    exit 1
}
if (Test-TcpPort -Port 5173) {
    Write-Error "Port 5173 is already in use. Stop the existing frontend process first."
    exit 1
}

# 5. Database migration
if (-not $SkipMigrate) {
    Write-Host "[db] Running Alembic migrations (alembic upgrade head)..." -ForegroundColor Cyan
    Push-Location $BackendDir
    try {
        uv run alembic upgrade head
        if ($LASTEXITCODE -ne 0) {
            Write-Error "Alembic migration failed. Ensure PostgreSQL is running and backend/.env UBOT_DATABASE_URL is valid."
            exit $LASTEXITCODE
        }
    } finally {
        Pop-Location
    }
}

$backendProc = $null
$frontendProc = $null

try {
    Write-Host "[start] Launching backend on http://127.0.0.1:8000 ..." -ForegroundColor Green
    $backendProc = Start-Process -FilePath "cmd.exe" `
        -ArgumentList "/c", "title u-bot Backend (8000) && uv run python -m ubot.main" `
        -WorkingDirectory $BackendDir `
        -PassThru

    Write-Host "[start] Launching frontend on http://127.0.0.1:5173 ..." -ForegroundColor Green
    $frontendProc = Start-Process -FilePath "cmd.exe" `
        -ArgumentList "/c", "title u-bot Frontend (5173) && npm.cmd run dev" `
        -WorkingDirectory $WebDir `
        -PassThru

    $beReady = Wait-TcpPort -Name "Backend" -Port 8000 -TimeoutSec 20
    $feReady = Wait-TcpPort -Name "Frontend" -Port 5173 -TimeoutSec 20

    Write-Host ""
    Write-Host "u-bot dev servers are running:" -ForegroundColor Cyan
    Write-Host "  Frontend : http://127.0.0.1:5173"
    Write-Host "  API Docs : http://127.0.0.1:8000/docs"
    Write-Host "  Health   : http://127.0.0.1:8000/api/v1/health"
    Write-Host "  Account  : admin (password in backend/.env UBOT_ADMIN_PASSWORD)"
    Write-Host ""

    if (-not $NoBrowser -and $beReady -and $feReady) {
        Start-Process "http://127.0.0.1:5173"
    }

    Read-Host "Press Enter (or Ctrl+C) in this window to stop both servers" | Out-Null
} finally {
    Write-Host ""
    Write-Host "[stop] Stopping backend and frontend process trees..." -ForegroundColor Yellow
    Stop-ProcessTree -Proc $frontendProc
    Stop-ProcessTree -Proc $backendProc
    Write-Host "[stop] Done." -ForegroundColor Green
}
