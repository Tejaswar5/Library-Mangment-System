param(
    [Parameter(Mandatory = $true)]
    [string]$ArchivePath,
    [string]$ConnectionString = $env:MONGODB_URI,
    [switch]$KeepRestoredDatabase
)

$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($ConnectionString)) { throw 'Set MONGODB_URI before running a restore verification.' }
$resolvedArchive = (Resolve-Path -LiteralPath $ArchivePath).Path
$databaseMatch = [regex]::Match($ConnectionString, '^mongodb(?:\+srv)?://(?:[^/@]+@)?[^/]+/([^?]+)')
if (-not $databaseMatch.Success) { throw 'Could not identify the source database name in MONGODB_URI.' }
$sourceDatabase = [Uri]::UnescapeDataString($databaseMatch.Groups[1].Value)
$targetDatabase = "libracore_restore_check_$(Get-Date -Format 'yyyyMMddHHmmss')"

foreach ($tool in @('mongorestore', 'mongosh')) {
    if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
        throw "$tool was not found. Install MongoDB Database Tools and mongosh, then add them to PATH."
    }
}

Write-Host "Restoring backup into disposable database '$targetDatabase' for verification."
& mongorestore "--uri=$ConnectionString" "--archive=$resolvedArchive" --gzip "--nsFrom=${sourceDatabase}.*" "--nsTo=${targetDatabase}.*" --drop
if ($LASTEXITCODE -ne 0) { throw 'mongorestore failed; verification database has been retained for diagnosis.' }

$eval = "const names = db.getSiblingDB('$targetDatabase').getCollectionNames(); print(names.length);"
$output = & mongosh $ConnectionString --quiet --eval $eval
if ($LASTEXITCODE -ne 0) { throw 'Could not inspect the restored database.' }
$countLine = @($output | Where-Object { "$_" -match '^\d+$' } | Select-Object -Last 1)
if (-not $countLine -or [int]$countLine[0] -lt 1) {
    throw "Restore verification found no collections in '$targetDatabase'. Database retained for inspection."
}

Write-Host "Restore verification succeeded: $($countLine[0]) collections were restored."
if ($KeepRestoredDatabase) {
    Write-Host "Keeping verification database: $targetDatabase"
}
else {
    $dropEval = "db.getSiblingDB('$targetDatabase').dropDatabase(); print('verification database removed');"
    & mongosh $ConnectionString --quiet --eval $dropEval | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "Verification passed, but cleanup failed. Remove '$targetDatabase' manually." }
}
