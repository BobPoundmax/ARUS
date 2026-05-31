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
#   -WebhookSecret "..."          # TELEGRAM_WEBHOOK_SECRET for setWebhook after deploy
#   -ApiBaseUrl "https://arus-api-7tzm.onrender.com"
#   -RegisterWebhook             # call set-admin-telegram-webhook.ps1 after deploy (needs -AdminBotToken + -WebhookSecret)

param(
  [string]$ServiceName = "arus-api",
  [string]$ServiceId = "",
  [string]$AdminUsername = "IvanVinnikov",
  [string]$AdminTelegramId = "378939739",
  [string]$AdminBotToken = "",
  [string]$WebhookSecret = "",
  [string]$ApiBaseUrl = "https://arus-api-7tzm.onrender.com",
  [switch]$SkipDeploy,
  [switch]$RegisterWebhook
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

if (-not [string]::IsNullOrWhiteSpace($WebhookSecret)) {
  $envVars += @{ key = "TELEGRAM_WEBHOOK_SECRET"; value = $WebhookSecret }
}

$keyList = ($envVars | ForEach-Object { $_.key }) -join ", "
Write-Host "Updating Render env vars (one key at a time): $keyList ..."
foreach ($ev in $envVars) {
  Invoke-RenderApi -Method PUT -Path "/services/$ServiceId/env-vars/$($ev.key)" -Body @{
    key   = $ev.key
    value = $ev.value
  } | Out-Null
  Write-Host "  set $($ev.key)"
}

if ($SkipDeploy) {
  Write-Host "Env saved (SkipDeploy). Redeploy the API service manually for changes to take effect."
  if (-not [string]::IsNullOrWhiteSpace($AdminBotToken)) {
    Write-Host "After deploy: .\scripts\set-admin-telegram-webhook.ps1 -AdminBotToken '<token>' -WebhookSecret '<secret>'"
  }
  exit 0
}

Write-Host "Triggering deploy..."
Invoke-RenderApi -Method POST -Path "/services/$ServiceId/deploys" -Body @{ clearCache = "do_not_clear" } | Out-Null
Write-Host "Deploy triggered. Wait for the API service to finish before testing /start."

$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$webhookScript = Join-Path $scriptRoot "set-admin-telegram-webhook.ps1"

if ($RegisterWebhook) {
  if ([string]::IsNullOrWhiteSpace($AdminBotToken)) {
    Write-Warning "RegisterWebhook skipped: pass -AdminBotToken."
  } elseif ([string]::IsNullOrWhiteSpace($WebhookSecret)) {
    $WebhookSecret = $env:TELEGRAM_WEBHOOK_SECRET
  }
  if (-not [string]::IsNullOrWhiteSpace($AdminBotToken) -and -not [string]::IsNullOrWhiteSpace($WebhookSecret)) {
    Write-Host "Registering admin bot webhook..."
    & $webhookScript -AdminBotToken $AdminBotToken -WebhookSecret $WebhookSecret -ApiBaseUrl $ApiBaseUrl
  } elseif (-not [string]::IsNullOrWhiteSpace($AdminBotToken)) {
    Write-Warning "RegisterWebhook skipped: pass -WebhookSecret or set TELEGRAM_WEBHOOK_SECRET."
  }
} elseif (-not [string]::IsNullOrWhiteSpace($AdminBotToken)) {
  Write-Host ""
  Write-Host "After deploy completes, register the admin bot webhook:"
  Write-Host "  .\scripts\set-admin-telegram-webhook.ps1 -AdminBotToken '<token>' -WebhookSecret '<secret>'"
  Write-Host "Or re-run with -RegisterWebhook when TELEGRAM_WEBHOOK_SECRET is available."
}

Write-Host ""
Write-Host "Then send /start in the admin bot chat and verify welcome + Open admin panel button."
