param(
    [string]$MongoUri = 'mongodb://127.0.0.1:27018/libracore_e2e?replicaSet=libracore-rs'
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$backend = Join-Path $root 'backend'
$frontend = Join-Path $root 'frontend'
$databaseMatch = [regex]::Match($MongoUri, '^mongodb(?:\+srv)?://(?:[^/@]+@)?[^/]+/([^?]+)')
if (-not $databaseMatch.Success -or -not $databaseMatch.Groups[1].Value.EndsWith('_e2e')) {
    throw 'Use a disposable MongoDB URI whose database name ends in _e2e. Example: mongodb://127.0.0.1:27018/libracore_e2e?replicaSet=libracore-rs'
}
if (Test-NetConnection 127.0.0.1 -Port 8000 -InformationLevel Quiet) {
    throw 'Port 8000 is already in use. Stop the existing backend before starting live E2E tests.'
}

$env:NODE_ENV = 'test'
$env:PORT = '8000'
$env:MONGODB_URI = $MongoUri
$env:JWT_ACCESS_SECRET = 'local-e2e-only-secret-never-use-in-production-1234567890'
$env:QR_ENCRYPTION_KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='
$env:API_PROXY_TARGET = 'http://127.0.0.1:8000'
$env:LIVE_API_E2E = 'true'
$env:CI = 'true'

$apiLog = Join-Path $env:TEMP 'libracore-live-e2e-api.log'
$apiErrorLog = Join-Path $env:TEMP 'libracore-live-e2e-api-error.log'
$apiProcess = $null

try {
    Push-Location $backend
    try {
        npm run seed:e2e
        if ($LASTEXITCODE -ne 0) { throw 'Could not seed the isolated E2E database.' }
        $apiProcess = Start-Process -FilePath 'node' -ArgumentList 'server.js' -WorkingDirectory $backend -PassThru -WindowStyle Hidden -RedirectStandardOutput $apiLog -RedirectStandardError $apiErrorLog
    }
    finally { Pop-Location }

    $ready = $false
    for ($attempt = 0; $attempt -lt 40; $attempt++) {
        if ($apiProcess.HasExited) {
            if (Test-Path $apiErrorLog) { Get-Content $apiErrorLog }
            if (Test-Path $apiLog) { Get-Content $apiLog }
            throw 'The backend exited before becoming ready.'
        }
        try {
            $response = Invoke-WebRequest -Uri 'http://127.0.0.1:8000/health/ready' -UseBasicParsing -TimeoutSec 3
            if ($response.StatusCode -eq 200) { $ready = $true; break }
        }
        catch { Start-Sleep -Seconds 2 }
    }
    if (-not $ready) {
        if (Test-Path $apiErrorLog) { Get-Content $apiErrorLog }
        if (Test-Path $apiLog) { Get-Content $apiLog }
        throw 'MongoDB-backed API readiness check timed out.'
    }

    Push-Location $frontend
    try {
        npm run test:e2e
        if ($LASTEXITCODE -ne 0) { throw 'Playwright live browser tests failed.' }
    }
    finally { Pop-Location }

    Write-Host 'Live MongoDB browser workflow passed on desktop and mobile projects.' -ForegroundColor Green
}
finally {
    if ($apiProcess -and -not $apiProcess.HasExited) {
        Stop-Process -Id $apiProcess.Id -Force -ErrorAction SilentlyContinue
        Wait-Process -Id $apiProcess.Id -Timeout 10 -ErrorAction SilentlyContinue
    }
    Remove-Item Env:\LIVE_API_E2E -ErrorAction SilentlyContinue
}
