# Register (or verify) the admin Telegram bot webhook for /start + welcome message.
#
# Usage:
#   $env:ADMIN_TELEGRAM_BOT_TOKEN = "..."
#   $env:TELEGRAM_WEBHOOK_SECRET = "..."
#   .\scripts\set-admin-telegram-webhook.ps1
#
# Or pass explicitly:
#   .\scripts\set-admin-telegram-webhook.ps1 `
#     -AdminBotToken "..." `
#     -WebhookSecret "..." `
#     -ApiBaseUrl "https://arus-api-7tzm.onrender.com"
#
# Optional:
#   -VerifyOnly   # call getWebhookInfo only, do not setWebhook
#   -DeleteWebhook # call deleteWebhook instead

param(
  [string]$AdminBotToken = "",
  [string]$WebhookSecret = "",
  [string]$AdminWebhookSecret = "",
  [string]$ApiBaseUrl = "https://arus-api-7tzm.onrender.com",
  [switch]$VerifyOnly,
  [switch]$DeleteWebhook
)

$ErrorActionPreference = "Stop"

function Resolve-EnvValue {
  param([string]$ParamValue, [string]$EnvName)
  if (-not [string]::IsNullOrWhiteSpace($ParamValue)) { return $ParamValue.Trim() }
  $fromEnv = [Environment]::GetEnvironmentVariable($EnvName)
  if (-not [string]::IsNullOrWhiteSpace($fromEnv)) { return $fromEnv.Trim() }
  return ""
}

$AdminBotToken = Resolve-EnvValue $AdminBotToken "ADMIN_TELEGRAM_BOT_TOKEN"
$MainBotToken = Resolve-EnvValue "" "TELEGRAM_BOT_TOKEN"
$WebhookSecret = Resolve-EnvValue $WebhookSecret "TELEGRAM_WEBHOOK_SECRET"
$AdminWebhookSecret = Resolve-EnvValue $AdminWebhookSecret "ADMIN_TELEGRAM_WEBHOOK_SECRET"

if ([string]::IsNullOrWhiteSpace($AdminBotToken)) {
  Write-Error "Set ADMIN_TELEGRAM_BOT_TOKEN (param or env). Required for a dedicated admin bot."
}

$secret = if (-not [string]::IsNullOrWhiteSpace($AdminWebhookSecret)) { $AdminWebhookSecret } else { $WebhookSecret }
if (-not $DeleteWebhook -and [string]::IsNullOrWhiteSpace($secret)) {
  Write-Error "Set TELEGRAM_WEBHOOK_SECRET or ADMIN_TELEGRAM_WEBHOOK_SECRET (param or env)."
}

if (-not [string]::IsNullOrWhiteSpace($MainBotToken) -and $AdminBotToken -eq $MainBotToken) {
  Write-Error "ADMIN_TELEGRAM_BOT_TOKEN must differ from TELEGRAM_BOT_TOKEN. Admin /start webhook is disabled when tokens match."
}

$apiBase = $ApiBaseUrl.Trim().TrimEnd("/")
$webhookUrl = "$apiBase/telegram/admin/webhook/$secret"
$telegramBase = "https://api.telegram.org/bot$AdminBotToken"

function Invoke-TelegramApi {
  param([string]$Method, [object]$Body = $null)
  $uri = "$telegramBase/$Method"
  if ($null -ne $Body) {
    return Invoke-RestMethod -Method Post -Uri $uri -ContentType "application/json" -Body ($Body | ConvertTo-Json -Depth 5)
  }
  return Invoke-RestMethod -Method Get -Uri $uri
}

if ($DeleteWebhook) {
  Write-Host "Deleting admin bot webhook..."
  $del = Invoke-TelegramApi -Method "deleteWebhook"
  if (-not $del.ok) {
    Write-Error "deleteWebhook failed: $($del.description)"
  }
  Write-Host "deleteWebhook ok."
  exit 0
}

if (-not $VerifyOnly) {
  Write-Host "Setting admin bot webhook:"
  Write-Host "  $webhookUrl"
  $set = Invoke-TelegramApi -Method "setWebhook" -Body @{ url = $webhookUrl }
  if (-not $set.ok) {
    Write-Error "setWebhook failed: $($set.description)"
  }
  Write-Host "setWebhook ok."
}

Write-Host "getWebhookInfo:"
$info = Invoke-TelegramApi -Method "getWebhookInfo"
if (-not $info.ok) {
  Write-Error "getWebhookInfo failed: $($info.description)"
}

$result = $info.result
Write-Host "  url: $($result.url)"
Write-Host "  pending_update_count: $($result.pending_update_count)"
if ($result.last_error_message) {
  Write-Host "  last_error_message: $($result.last_error_message)" -ForegroundColor Yellow
  Write-Host "  last_error_date: $($result.last_error_date)" -ForegroundColor Yellow
}

if (-not $VerifyOnly -and $result.url -ne $webhookUrl) {
  Write-Warning "Webhook URL mismatch. Expected: $webhookUrl"
  exit 1
}

if ($result.last_error_message) {
  Write-Warning "Telegram reports webhook errors. Check API logs after sending /start in the admin bot."
  exit 1
}

Write-Host "Admin bot webhook is configured. Send /start in the admin bot chat to test."
exit 0
