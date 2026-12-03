param(
    [string]$ConnectionString = $env:MONGODB_URI,
    [string]$OutputDirectory = (Join-Path $PSScriptRoot '..\backups')
)

$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($ConnectionString)) {
    throw 'Set MONGODB_URI in this PowerShell session before running the backup.'
}
if (-not (Get-Command mongodump -ErrorAction SilentlyContinue)) {
    throw 'mongodump was not found. Install MongoDB Database Tools and add them to PATH.'
}

$resolvedOutput = [System.IO.Path]::GetFullPath($OutputDirectory)
New-Item -ItemType Directory -Path $resolvedOutput -Force | Out-Null
$timestamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$archive = Join-Path $resolvedOutput "libracore-$timestamp.archive.gz"

& mongodump --uri="$ConnectionString" --archive="$archive" --gzip
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $archive)) {
    throw 'MongoDB backup failed.'
}
Write-Host "Backup created: $archive"
Write-Host "Size: $([math]::Round((Get-Item $archive).Length / 1MB, 2)) MB"
