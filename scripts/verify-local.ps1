[CmdletBinding()]
param(
    [string]$MongoTestUri = 'mongodb://127.0.0.1:27017/libracore_test',
    [switch]$InstallDependencies,
    [switch]$Run100KImport,
    [switch]$RunLiveE2E
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$backend = Join-Path $root 'backend'
$frontend = Join-Path $root 'frontend'

function Invoke-Checked([string]$Command, [string[]]$Arguments) {
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Command failed: $Command $($Arguments -join ' ') (exit $LASTEXITCODE)" }
}

if ($InstallDependencies) {
    Push-Location $backend
    try { Invoke-Checked 'npm' @('ci') } finally { Pop-Location }
    Push-Location $frontend
    try {
        Invoke-Checked 'npm' @('ci')
        Invoke-Checked 'npx' @('playwright', 'install', 'chromium')
    } finally { Pop-Location }
}

foreach ($requiredPath in @((Join-Path $backend 'node_modules'), (Join-Path $frontend 'node_modules'))) {
    if (-not (Test-Path $requiredPath)) {
        throw "Dependencies are missing at $requiredPath. Rerun with -InstallDependencies."
    }
}

$env:NODE_ENV = 'test'
$env:MONGODB_TEST_URI = $MongoTestUri
$env:JWT_ACCESS_SECRET = 'local-test-only-secret-never-use-in-production-1234567890'
$env:QR_ENCRYPTION_KEY = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='

Push-Location $backend
try {
    Invoke-Checked 'npm' @('run', 'check')
    Invoke-Checked 'npm' @('test')
    if ($Run100KImport) { Invoke-Checked 'npm' @('run', 'test:catalog100k') }
}
finally { Pop-Location }

Push-Location $frontend
try {
    Invoke-Checked 'npm' @('run', 'lint')
    Invoke-Checked 'npm' @('test')
    Invoke-Checked 'npm' @('run', 'build')
    Invoke-Checked 'npm' @('run', 'test:e2e')
}
finally { Pop-Location }

if ($RunLiveE2E) {
    & (Join-Path $PSScriptRoot 'run-live-e2e.ps1')
    if ($LASTEXITCODE -ne 0) { throw 'Live E2E script failed.' }
}

Write-Host 'Local verification commands completed successfully.' -ForegroundColor Green
