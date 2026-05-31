# Read-only diagnostic: inspect which env vars exist on the Render arus-api service.
# Prints KEY NAMES and presence booleans only - NEVER values (no secrets leaked).
# Appends one NDJSON line to debug-189593.log for the active debug session.
#
# Usage:
#   $env:RENDER_API_KEY = "rnd_..."
#   .\scripts\debug-render-env-check.ps1

param(
  [string]$ServiceName = "arus-api",
  [string]$ServiceId = ""
)

$ErrorActionPreference = "Stop"
$logPath = Join-Path (Split-Path -Parent $PSScriptRoot) "debug-189593.log"

function Write-DebugLog {
  param([string]$Location, [string]$Message, [hashtable]$Data, [string]$HypothesisId)
  $entry = [ordered]@{
    sessionId    = "189593"
    runId        = "render-env-check"
    hypothesisId = $HypothesisId
    location     = $Location
    message      = $Message
    data         = $Data
    timestamp    = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  }
  ($entry | ConvertTo-Json -Compress -Depth 6) | Out-File -FilePath $logPath -Append -Encoding utf8
}

$renderKey = [Environment]::GetEnvironmentVariable("RENDER_API_KEY")
if ([string]::IsNullOrWhiteSpace($renderKey)) {
  Write-DebugLog "debug-render-env-check.ps1" "missing_render_api_key" @{ hasRenderKey = $false } "A"
  Write-Error "Set RENDER_API_KEY (https://dashboard.render.com/u/settings#api-keys)."
}

$headers = @{ Authorization = "Bearer $renderKey"; Accept = "application/json" }
function Invoke-RenderApi {
  param([string]$Method, [string]$Path)
  return Invoke-RestMethod -Method $Method -Uri "https://api.render.com/v1$Path" -Headers $headers
}

if ([string]::IsNullOrWhiteSpace($ServiceId)) {
  Write-Host "Looking up Render service '$ServiceName'..."
  $cursor = ""
  $found = $null
  do {
    $qs = if ($cursor) { "?cursor=$cursor" } else { "" }
    $page = Invoke-RenderApi -Method GET -Path "/services$qs"
    foreach ($item in @($page)) {
      if ($item.service -and $item.service.name -eq $ServiceName) { $found = $item.service; break }
    }
    if ($found) { break }
    if (@($page).Count -gt 0) { $cursor = $page[-1].cursor } else { $cursor = "" }
  } while ($cursor)
  if (-not $found) {
    Write-DebugLog "debug-render-env-check.ps1" "service_not_found" @{ serviceName = $ServiceName } "B"
    Write-Error "Render service '$ServiceName' not found. Check the exact service name in the dashboard."
  }
  $ServiceId = $found.id
  Write-Host "Found service id: $ServiceId (type=$($found.type))"
}

$envPage = Invoke-RenderApi -Method GET -Path "/services/$ServiceId/env-vars"
$keys = @()
$emptyKeys = @()
foreach ($item in @($envPage)) {
  $ev = $item.envVar
  if ($ev) {
    $keys += $ev.key
    if ([string]::IsNullOrWhiteSpace($ev.value)) { $emptyKeys += $ev.key }
  }
}

$required = @("TELEGRAM_BOT_TOKEN", "DATABASE_URL", "JWT_SECRET", "PK_ENCRYPTION_KEY", "INTERNAL_WORKER_SECRET")
$presence = [ordered]@{}
foreach ($r in $required) { $presence[$r] = [bool]($keys -contains $r) }

Write-Host ""
Write-Host "=== arus-api env var diagnostic ==="
Write-Host "Total env vars on service: $($keys.Count)"
Write-Host "All KEY NAMES (no values): $([string]::Join(', ', ($keys | Sort-Object)))"
Write-Host ""
Write-Host "Required keys present?"
foreach ($r in $required) {
  $mark = if ($presence[$r]) { "[ok]" } else { "[MISSING]" }
  Write-Host "  $mark $r"
}
if ($emptyKeys.Count -gt 0) {
  Write-Host "Keys present but EMPTY value: $([string]::Join(', ', $emptyKeys))" -ForegroundColor Yellow
}

Write-DebugLog "debug-render-env-check.ps1" "render_env_keys" @{
  serviceId        = $ServiceId
  totalEnvVars     = $keys.Count
  allKeyNames      = ($keys | Sort-Object)
  requiredPresence = $presence
  emptyValueKeys   = $emptyKeys
} "A"

Write-Host ""
Write-Host "Diagnostic written to debug-189593.log"
