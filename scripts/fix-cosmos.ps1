$ErrorActionPreference = "Stop"
$RG = "rg-pulsereel-cw2"
$envPath = Join-Path (Get-Location) ".env.azure"

if (-not (Test-Path $envPath)) {
    throw "Cannot find .env.azure. Run this from C:\Users\USER\Documents\pulsereel"
}

# 1. Remove the stuck failed Cosmos DB account if it exists
Write-Host "Cleaning up failed account cosmos-pulsereel-egfiwy (takes ~1-2 min)..." -ForegroundColor Cyan
$ErrorActionPreference = "Continue"
$exists = az cosmosdb show --name "cosmos-pulsereel-egfiwy" --resource-group $RG --query name -o tsv 2>$null
if ($exists) {
    az cosmosdb delete --name "cosmos-pulsereel-egfiwy" --resource-group $RG --yes
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Warning: delete returned exit code $LASTEXITCODE; continuing..." -ForegroundColor Yellow
    } else {
        Write-Host "Deleted failed account." -ForegroundColor Green
    }
}
$ErrorActionPreference = "Stop"

# 2. Try your remaining allowed regions (closest to switzerlandnorth first)
$candidates = @("italynorth", "austriaeast", "belgiumcentral", "polandcentral")
$WINNER = $null
$NEW_COSMOS = $null

foreach ($loc in $candidates) {
    $sfx = -join ((48..57) + (97..122) | Get-Random -Count 6 | ForEach-Object { [char]$_ })
    $name = "cosmos-pulsereel-$sfx"
    Write-Host "`nTrying Cosmos DB Free Tier ($name) in $loc (takes ~3-5 min if accepted)..." -ForegroundColor Cyan

    $ErrorActionPreference = "Continue"
    az cosmosdb create --name $name --resource-group $RG --locations "regionName=$loc" "failoverPriority=0" "isZoneRedundant=false" --default-consistency-level Session --enable-free-tier true -o none
    $code = $LASTEXITCODE
    $ErrorActionPreference = "Stop"

    if ($code -eq 0) {
        $WINNER = $loc
        $NEW_COSMOS = $name
        Write-Host "SUCCESS! Cosmos DB Free Tier created: $NEW_COSMOS in $WINNER" -ForegroundColor Green
        break
    } else {
        Write-Host "Region $loc rejected creation (exit $code). Deleting failed attempt and trying next..." -ForegroundColor Yellow
        $ErrorActionPreference = "Continue"
        az cosmosdb delete --name $name --resource-group $RG --yes 2>$null
        $ErrorActionPreference = "Stop"
    }
}

if (-not $WINNER) {
    throw "All candidate regions rejected Cosmos DB creation right now. Paste the last error message back and we will switch to a fallback (or portal check) immediately."
}

# 3. Create shared 1000 RU/s database + 4 partitioned containers
Write-Host "`nCreating database pulsereel-db (1000 RU/s shared) and 4 containers..." -ForegroundColor Cyan
az cosmosdb sql database create --account-name $NEW_COSMOS --resource-group $RG --name "pulsereel-db" --throughput 1000 -o none
if ($LASTEXITCODE -ne 0) { throw "Failed creating database pulsereel-db" }

$containers = @(
    @{ Name = "users";    Pk = "/id" },
    @{ Name = "videos";   Pk = "/id" },
    @{ Name = "comments"; Pk = "/videoId" },
    @{ Name = "likes";    Pk = "/videoId" }
)
foreach ($c in $containers) {
    az cosmosdb sql container create --account-name $NEW_COSMOS --resource-group $RG --database-name "pulsereel-db" --name $c.Name --partition-key-path $c.Pk -o none
    if ($LASTEXITCODE -ne 0) { throw "Failed creating container $($c.Name)" }
    Write-Host "  Container ready: $($c.Name) ($($c.Pk))" -ForegroundColor Green
}

# 4. Fetch endpoint & key, then update ONLY the Cosmos lines in .env.azure
$COSMOS_ENDPOINT = az cosmosdb show --name $NEW_COSMOS --resource-group $RG --query documentEndpoint -o tsv
$COSMOS_KEY      = az cosmosdb keys list --name $NEW_COSMOS --resource-group $RG --query primaryMasterKey -o tsv

$lines = Get-Content -Path $envPath -Encoding UTF8
$updated = @($lines | ForEach-Object {
    if     ($_ -match '^AZURE_COSMOS_ACCOUNT=')  { "AZURE_COSMOS_ACCOUNT=$NEW_COSMOS" }
    elseif ($_ -match '^AZURE_COSMOS_ENDPOINT=') { "AZURE_COSMOS_ENDPOINT=$COSMOS_ENDPOINT" }
    elseif ($_ -match '^AZURE_COSMOS_KEY=')      { "AZURE_COSMOS_KEY=$COSMOS_KEY" }
    elseif ($_ -match '^AZURE_COSMOS_LOCATION=') { "AZURE_COSMOS_LOCATION=$WINNER" }
    else { $_ }
})
if (@($updated -match '^AZURE_COSMOS_LOCATION=').Count -eq 0) {
    $updated += "AZURE_COSMOS_LOCATION=$WINNER"
}
[System.IO.File]::WriteAllText($envPath, (($updated -join "`n") + "`n"), (New-Object System.Text.UTF8Encoding($false)))

Write-Host "`n=== COSMOS DB COMPLETE & .env.azure UPDATED ===" -ForegroundColor Green
Write-Host "Account: $NEW_COSMOS | Region: $WINNER" -ForegroundColor Green
