param(
    [Parameter(Mandatory = $true)]
    [string]$ArchivePath,
    [string]$ConnectionString = $env:MONGODB_URI
)

$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($ConnectionString)) {
    throw 'Set MONGODB_URI in this PowerShell session before restoring.'
}
if (-not (Test-Path $ArchivePath)) { throw "Backup archive not found: $ArchivePath" }
if (-not (Get-Command mongorestore -ErrorAction SilentlyContinue)) {
    throw 'mongorestore was not found. Install MongoDB Database Tools and add them to PATH.'
}

Write-Warning 'Restore with --drop replaces collections in the target database. Take a fresh backup first.'
$confirmation = Read-Host 'Type RESTORE-LIBRACORE to continue'
if ($confirmation -cne 'RESTORE-LIBRACORE') { throw 'Restore cancelled.' }

& mongorestore --uri="$ConnectionString" --archive="$ArchivePath" --gzip --drop
if ($LASTEXITCODE -ne 0) { throw 'MongoDB restore failed.' }
Write-Host 'MongoDB restore completed.'
