param(
  [Parameter(Mandatory=$true)][string]$GitHubOwner,
  [string]$ResourceGroup  = "rg-pulsereel",
  [string]$Location       = "uksouth",
  [string]$EnvName        = "cae-pulsereel",
  [string]$StorageAccount = "stpulsereelegfiwy",
  [string]$EnvFile        = ".env.azure",
  [string]$StorageConnKey = "AZURE_STORAGE_CONNECTION_STRING",
  [string]$CorsOriginKey  = "CORS_ORIGIN",
  [string]$ImageTag       = "latest",
  [string]$GhcrUsername   = "",
  [string]$GhcrToken      = "",
  [switch]$SkipPush
)

$ErrorActionPreference = "Stop"
$owner = $GitHubOwner.ToLower()
if (-not (Test-Path $EnvFile)) { throw "Env file not found: $EnvFile" }

function YamlQuote([string]$v) { return "'" + ($v -replace "'", "''") + "'" }
function SecretName([string]$k) { return ($k.ToLower() -replace "_", "-") }

function Load-DotEnv([string]$path) {
  $map = [ordered]@{}
  foreach ($line in Get-Content $path) {
    $t = $line.Trim()
    if (-not $t -or $t.StartsWith("#")) { continue }
    $idx = $t.IndexOf("=")
    if ($idx -lt 1) { continue }
    $k = $t.Substring(0, $idx).Trim()
    $v = $t.Substring($idx + 1).Trim()
    if (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'"))) {
      $v = $v.Substring(1, $v.Length - 2)
    }
    if ($v) { $map[$k] = $v }
  }
  return $map
}

function Apply-ContainerApp([string]$name, [string]$yaml) {
  $tmp = Join-Path $PSScriptRoot ".tmp-$name.yaml"
  [System.IO.File]::WriteAllText($tmp, ($yaml -replace "`r`n", "`n"), (New-Object System.Text.UTF8Encoding($false)))
  try {
    $prevEap = $ErrorActionPreference; $ErrorActionPreference = "Continue"
    az containerapp show -n $name -g $ResourceGroup --query name -o tsv 1>$null 2>$null
    $existsCode = $LASTEXITCODE
    $ErrorActionPreference = $prevEap
    if ($existsCode -eq 0) { az containerapp update -n $name -g $ResourceGroup --yaml $tmp | Out-Null }
    else                   { az containerapp create -n $name -g $ResourceGroup --yaml $tmp | Out-Null }
    if ($LASTEXITCODE -ne 0) { throw "Azure CLI failed deploying $name (exit $LASTEXITCODE)." }
    Write-Host "  Deployed $name" -ForegroundColor Green
  } finally {
    if (Test-Path $tmp) { Remove-Item $tmp -Force }
  }
}

$envMap = Load-DotEnv $EnvFile
if (-not $envMap.Contains($StorageConnKey)) { throw "Key '$StorageConnKey' missing in $EnvFile." }

Write-Host "1/5 Ensuring Resource Group & Container Apps Environment..." -ForegroundColor Cyan
az group create -n $ResourceGroup -l $Location | Out-Null
if ($LASTEXITCODE -ne 0) { throw "Failed creating/verifying resource group '$ResourceGroup'." }
$prevEap = $ErrorActionPreference; $ErrorActionPreference = "Continue"
$envJson = az containerapp env show -n $EnvName -g $ResourceGroup --query "{id:id,mode:properties.environmentMode}" -o json 2>$null
$envCode = $LASTEXITCODE
$ErrorActionPreference = $prevEap
if ($envCode -eq 0 -and $envJson) {
  $envObj = $envJson | ConvertFrom-Json
  if ($envObj.mode -eq "Express") {
    throw "'$EnvName' is an Express environment. Delete it or use another -EnvName."
  }
  $envId = $envObj.id
  Write-Host "  Reusing environment '$EnvName' ($($envObj.mode))" -ForegroundColor Green
} else {
  az containerapp env create -n $EnvName -g $ResourceGroup -l $Location --logs-destination none --enable-workload-profiles | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "Failed creating environment '$EnvName'." }
  $envId = az containerapp env show -n $EnvName -g $ResourceGroup --query id -o tsv
  if ($LASTEXITCODE -ne 0 -or -not $envId) { throw "Failed reading environment ID for '$EnvName'." }
}

if (-not $SkipPush) {
  Write-Host "2/5 Building & pushing images to ghcr.io/$owner..." -ForegroundColor Cyan
  if ($GhcrToken) { $GhcrToken | docker login ghcr.io -u ($(if ($GhcrUsername) { $GhcrUsername } else { $owner })) --password-stdin }
  docker build -t "ghcr.io/$owner/pulsereel-api:$ImageTag" ./api-service
  docker build -t "ghcr.io/$owner/pulsereel-worker:$ImageTag" ./media-worker
  docker build -t "ghcr.io/$owner/pulsereel-frontend:$ImageTag" ./frontend
  docker push "ghcr.io/$owner/pulsereel-api:$ImageTag"
  docker push "ghcr.io/$owner/pulsereel-worker:$ImageTag"
  docker push "ghcr.io/$owner/pulsereel-frontend:$ImageTag"
}

Write-Host "3/5 Deploying internal pulsereel-redis..." -ForegroundColor Cyan
$redisYaml = @"
location: $Location
properties:
  managedEnvironmentId: $envId
  configuration:
    ingress:
      external: false
      allowInsecure: false
      targetPort: 6379
      exposedPort: 6379
      transport: tcp
  template:
    containers:
      - name: pulsereel-redis
        image: redis:7-alpine
        resources: { cpu: 0.25, memory: 0.5Gi }
    scale: { minReplicas: 1, maxReplicas: 1 }
"@
Apply-ContainerApp "pulsereel-redis" $redisYaml
$regBlock = ""
$secretLines = New-Object System.Collections.Generic.List[string]
$feSecretLines = New-Object System.Collections.Generic.List[string]
if ($GhcrToken) {
  $ru = if ($GhcrUsername) { $GhcrUsername } else { $owner }
  $regBlock = "    registries:`n      - server: ghcr.io`n        username: $ru`n        passwordSecretRef: ghcr-token`n"
  $secretLines.Add("      - name: ghcr-token")
  $secretLines.Add("        value: $(YamlQuote $GhcrToken)")
  $feSecretLines.Add("      - name: ghcr-token")
  $feSecretLines.Add("        value: $(YamlQuote $GhcrToken)")
}
$secretLines.Add("      - name: storage-conn")
$secretLines.Add("        value: $(YamlQuote $envMap[$StorageConnKey])")

$envLines = New-Object System.Collections.Generic.List[string]
$envLines.Add("          - name: REDIS_URL")
$envLines.Add("            value: 'redis://pulsereel-redis:6379'")
foreach ($k in $envMap.Keys) {
  if ($k -in @("REDIS_URL", "PORT", "API_BASE_URL", $CorsOriginKey)) { continue }
  $sn = if ($k -eq $StorageConnKey) { "storage-conn" } else { SecretName $k }
  if ($k -ne $StorageConnKey) {
    $secretLines.Add("      - name: $sn")
    $secretLines.Add("        value: $(YamlQuote $envMap[$k])")
  }
  $envLines.Add("          - name: $k")
  $envLines.Add("            secretRef: $sn")
}
$secretsBlock = $secretLines -join "`n"
$envBlock     = $envLines -join "`n"
$feSecretsCfg = if ($feSecretLines.Count -gt 0) { "    secrets:`n" + ($feSecretLines -join "`n") + "`n" } else { "" }

Write-Host "4/5 Deploying pulsereel-api & pulsereel-media-worker (KEDA 0->5)..." -ForegroundColor Cyan
$apiYaml = @"
location: $Location
properties:
  managedEnvironmentId: $envId
  configuration:
    ingress: { external: true, allowInsecure: false, targetPort: 3000, transport: auto }
$regBlock    secrets:
$secretsBlock
  template:
    containers:
      - name: api
        image: ghcr.io/$owner/pulsereel-api:$ImageTag
        resources: { cpu: 0.5, memory: 1.0Gi }
        env:
          - name: PORT
            value: '3000'
$envBlock
        probes:
          - type: liveness
            httpGet: { path: /health, port: 3000 }
            initialDelaySeconds: 15
            periodSeconds: 30
          - type: readiness
            httpGet: { path: /health, port: 3000 }
            initialDelaySeconds: 10
            periodSeconds: 15
    scale: { minReplicas: 1, maxReplicas: 3 }
"@
Apply-ContainerApp "pulsereel-api" $apiYaml
$apiFqdn = az containerapp show -n pulsereel-api -g $ResourceGroup --query properties.configuration.ingress.fqdn -o tsv

$workerYaml = @"
location: $Location
properties:
  managedEnvironmentId: $envId
  configuration:
$regBlock    secrets:
$secretsBlock
  template:
    containers:
      - name: worker
        image: ghcr.io/$owner/pulsereel-worker:$ImageTag
        resources: { cpu: 0.5, memory: 1.0Gi }
        env:
$envBlock
    scale:
      minReplicas: 0
      maxReplicas: 5
      rules:
        - name: video-jobs-queue-scaler
          azureQueue:
            queueName: video-jobs
            queueLength: 1
            auth:
              - secretRef: storage-conn
                triggerParameter: connection
"@
Apply-ContainerApp "pulsereel-media-worker" $workerYaml

Write-Host "5/5 Deploying pulsereel-frontend & wiring CORS..." -ForegroundColor Cyan
$feYaml = @"
location: $Location
properties:
  managedEnvironmentId: $envId
  configuration:
    ingress: { external: true, allowInsecure: false, targetPort: 80, transport: auto }
$regBlock$feSecretsCfg  template:
    containers:
      - name: frontend
        image: ghcr.io/$owner/pulsereel-frontend:$ImageTag
        resources: { cpu: 0.25, memory: 0.5Gi }
        env:
          - name: API_BASE_URL
            value: 'https://$apiFqdn'
        probes:
          - type: liveness
            httpGet: { path: /healthz, port: 80 }
            initialDelaySeconds: 5
            periodSeconds: 30
    scale: { minReplicas: 1, maxReplicas: 2 }
"@
Apply-ContainerApp "pulsereel-frontend" $feYaml
$feFqdn = az containerapp show -n pulsereel-frontend -g $ResourceGroup --query properties.configuration.ingress.fqdn -o tsv

az containerapp update -n pulsereel-api -g $ResourceGroup --set-env-vars "$CorsOriginKey=https://$feFqdn" | Out-Null
$storageConn = $envMap[$StorageConnKey]
$existingCors = az storage cors list --services b --connection-string $storageConn -o json
if ($existingCors -notmatch [regex]::Escape("https://$feFqdn")) {
  az storage cors add --services b --methods GET PUT HEAD OPTIONS --origins "https://$feFqdn" --allowed-headers "*" --exposed-headers "*" --max-age 3600 --connection-string $storageConn | Out-Null
}
Write-Host "`nDone! Frontend: https://$feFqdn | API: https://$apiFqdn/health" -ForegroundColor Yellow
