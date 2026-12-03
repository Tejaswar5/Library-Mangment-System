$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $PSScriptRoot
$templatePath = Join-Path $projectRoot '.env.production.example'
$environmentPath = Join-Path $projectRoot '.env'

if (-not (Test-Path $templatePath)) {
    throw "Production environment template not found: $templatePath"
}
if (Test-Path $environmentPath) {
    throw "A root .env already exists. It was not overwritten: $environmentPath"
}

function New-RandomBytes([int]$Length) {
    $bytes = New-Object byte[] $Length
    $generator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $generator.GetBytes($bytes)
    }
    finally {
        $generator.Dispose()
    }
    return ,$bytes
}

$mongoPassword = ([BitConverter]::ToString((New-RandomBytes 32))).Replace('-', '').ToLowerInvariant()
$jwtSecret = [Convert]::ToBase64String((New-RandomBytes 48))
$qrKey = [Convert]::ToBase64String((New-RandomBytes 32))

$content = Get-Content -LiteralPath $templatePath -Raw
$content = [regex]::Replace($content, '(?m)^MONGO_ROOT_PASSWORD=.*$', "MONGO_ROOT_PASSWORD=$mongoPassword")
$content = [regex]::Replace($content, '(?m)^JWT_ACCESS_SECRET=.*$', "JWT_ACCESS_SECRET=$jwtSecret")
$content = [regex]::Replace($content, '(?m)^QR_ENCRYPTION_KEY=.*$', "QR_ENCRYPTION_KEY=$qrKey")
Set-Content -LiteralPath $environmentPath -Value $content -Encoding utf8 -NoNewline

Write-Host 'Root .env created with fresh cryptographic secrets.' -ForegroundColor Green
Write-Host 'Secret values were written to the file and were not printed.'
Write-Host 'Open .env to add OPENAI_API_KEY and review the production settings.'
Write-Host 'Back up QR_ENCRYPTION_KEY securely; rotating it may invalidate stored QR credentials.' -ForegroundColor Yellow
