# Sync admin allowlist env vars to the Render API service and trigger redeploy.
# Requires RENDER_API_KEY (https://dashboard.render.com/u/settings#api-keys).
#
# Usage:
#   $env:RENDER_API_KEY = "rnd_..."
#   .\scripts\set-render-admin-env.ps1
#
# Optional:
#   -ServiceName "arus-api"
#   -ServiceId "srv-..."          # skip name lookup
#   -AdminUsername "IvanVinnikov"
#   -AdminTelegramId "378939739"
#   -AdminBotToken "..."          # only if admin Mini App uses a separate bot

param(
  [string]$ServiceName = "arus-api",
  [string]$ServiceId = "",
  [string]$AdminUsername = "IvanVinnikov",
  [string]$AdminTelegramId = "378939739",
  [string]$AdminBotToken = "",
  [switch]$SkipDeploy
)

$ErrorActionPreference = "Stop"

$apiKey = $env:RENDER_API_KEY
if ([string]::IsNullOrWhiteSpace($apiKey)) {
  Write-Error "Set RENDER_API_KEY (Render Dashboard -> Account Settings -> API Keys)."
}

$headers = @{
  Authorization = "Bearer $apiKey"
  Accept        = "application/json"
  "Content-Type" = "application/json"
}

function Invoke-RenderApi {
  param([string]$Method, [string]$Path, [object]$Body = $null)
  $uri = "https://api.render.com/v1$Path"
  if ($null -ne $Body) {
    return Invoke-RestMethod -Method $Method -Uri $uri -Headers $headers -Body ($Body | ConvertTo-Json -Depth 5)
  }
  return Invoke-RestMethod -Method $Method -Uri $uri -Headers $headers
}

if ([string]::IsNullOrWhiteSpace($ServiceId)) {
  Write-Host "Looking up Render service '$ServiceName'..."
  $cursor = ""
  $found = $null
  do {
    $qs = if ($cursor) { "?cursor=$cursor" } else { "" }
    $page = Invoke-RenderApi -Method GET -Path "/services$qs"
    foreach ($item in @($page)) {
      $svc = $item.service
      if ($svc -and $svc.name -eq $ServiceName) {
        $found = $svc
        break
      }
    }
    if ($found) { break }
    $cursor = $page[-1].cursor
  } while ($cursor)

  if (-not $found) {
    Write-Error "Service '$ServiceName' not found. Pass -ServiceId explicitly."
  }
  $ServiceId = $found.id
}

Write-Host "Service ID: $ServiceId"

$envVars = @(
  @{ key = "ADMIN_ALLOWED_TELEGRAM_USERNAMES"; value = $AdminUsername }
  @{ key = "ADMIN_ALLOWED_TELEGRAM_IDS"; value = $AdminTelegramId }
)

if (-not [string]::IsNullOrWhiteSpace($AdminBotToken)) {
  $envVars += @{ key = "ADMIN_TELEGRAM_BOT_TOKEN"; value = $AdminBotToken }
}

Write-Host "Updating env vars: ADMIN_ALLOWED_TELEGRAM_USERNAMES, ADMIN_ALLOWED_TELEGRAM_IDS$(if ($AdminBotToken) { ', ADMIN_TELEGRAM_BOT_TOKEN' })..."
Invoke-RenderApi -Method PUT -Path "/services/$ServiceId/env-vars" -Body $envVars | Out-Null

if ($SkipDeploy) {
  Write-Host "Env saved (SkipDeploy). Redeploy the API service manually for changes to take effect."
  exit 0
}

Write-Host "Triggering deploy..."
Invoke-RenderApi -Method POST -Path "/services/$ServiceId/deploys" -Body @{ clearCache = "do_not_clear" } | Out-Null
Write-Host "Done. Wait for deploy, then fully close and reopen the admin Mini App in Telegram."
