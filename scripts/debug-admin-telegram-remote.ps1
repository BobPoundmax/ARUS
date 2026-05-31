# Remote diagnostics for @arus_admin_bot (no API deploy required).
# Reads ADMIN_TELEGRAM_BOT_TOKEN + TELEGRAM_WEBHOOK_SECRET from env or params.
# Posts results to local debug ingest (session 4b3363).

param(
  [string]$AdminBotToken = "",
  [string]$WebhookSecret = "",
  [string]$MainBotToken = "",
  [string]$ApiBaseUrl = "https://arus-api-7tzm.onrender.com"
)

$ErrorActionPreference = "Stop"
$ingest = "http://127.0.0.1:7347/ingest/6003b3d1-2670-4e86-8ab4-8466c6c2166a"

function Resolve-EnvValue {
  param([string]$ParamValue, [string]$EnvName)
  if (-not [string]::IsNullOrWhiteSpace($ParamValue)) { return $ParamValue.Trim() }
  $fromEnv = [Environment]::GetEnvironmentVariable($EnvName)
  if (-not [string]::IsNullOrWhiteSpace($fromEnv)) { return $fromEnv.Trim() }
  return ""
}

function Send-DebugLog {
  param([string]$Location, [string]$Message, [hashtable]$Data, [string]$HypothesisId)
  $payload = @{
    sessionId    = "4b3363"
    location     = $Location
    message      = $Message
    data         = $Data
    hypothesisId = $HypothesisId
    timestamp    = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  } | ConvertTo-Json -Compress
  try {
    Invoke-RestMethod -Method Post -Uri $ingest -ContentType "application/json" `
      -Headers @{ "X-Debug-Session-Id" = "4b3363" } -Body $payload | Out-Null
  } catch {
    Write-Warning "Debug ingest unavailable (ok if ingest server not running): $_"
  }
}

$AdminBotToken = Resolve-EnvValue $AdminBotToken "ADMIN_TELEGRAM_BOT_TOKEN"
$MainBotToken = Resolve-EnvValue $MainBotToken "TELEGRAM_BOT_TOKEN"
$WebhookSecret = Resolve-EnvValue $WebhookSecret "TELEGRAM_WEBHOOK_SECRET"

Write-Host "=== Admin bot remote diagnostics ===" -ForegroundColor Cyan

if ([string]::IsNullOrWhiteSpace($AdminBotToken)) {
  Send-DebugLog "debug-admin-telegram-remote.ps1" "missing_admin_token" @{ hasAdminToken = $false } "A"
  Write-Error "Set ADMIN_TELEGRAM_BOT_TOKEN (from Render arus-api env)."
}

$tokensEqual = (-not [string]::IsNullOrWhiteSpace($MainBotToken)) -and ($AdminBotToken -eq $MainBotToken)
Send-DebugLog "debug-admin-telegram-remote.ps1" "token_check" @{
  hasAdminToken  = $true
  hasMainToken   = -not [string]::IsNullOrWhiteSpace($MainBotToken)
  tokensEqual    = $tokensEqual
  hasSecret      = -not [string]::IsNullOrWhiteSpace($WebhookSecret)
} "A"

if ($tokensEqual) {
  Write-Host "[FAIL] ADMIN_TELEGRAM_BOT_TOKEN equals TELEGRAM_BOT_TOKEN - admin webhook route is SKIPPED in API." -ForegroundColor Red
}

$info = Invoke-RestMethod "https://api.telegram.org/bot$AdminBotToken/getWebhookInfo"
if (-not $info.ok) {
  Send-DebugLog "debug-admin-telegram-remote.ps1" "getWebhookInfo_failed" @{ description = $info.description } "B"
  Write-Error "getWebhookInfo failed: $($info.description)"
}

$r = $info.result
$expectedUrl = if ($WebhookSecret) { "$($ApiBaseUrl.TrimEnd('/'))/telegram/admin/webhook/$WebhookSecret" } else { $null }
$urlMatch = ($null -ne $expectedUrl) -and ($r.url -eq $expectedUrl)
$urlIsAdminPath = $r.url -match "/telegram/admin/webhook/"

Send-DebugLog "debug-admin-telegram-remote.ps1" "webhook_info" @{
  webhookUrl           = $r.url
  expectedUrl          = $expectedUrl
  urlMatch             = $urlMatch
  urlIsAdminPath       = [bool]$urlIsAdminPath
  pendingUpdateCount   = $r.pending_update_count
  lastErrorMessage     = $r.last_error_message
  lastErrorDate        = $r.last_error_date
} "B"

Write-Host "Webhook URL: $($r.url)"
if ($expectedUrl) {
  Write-Host "Expected:    $expectedUrl"
  if ($urlMatch) { Write-Host "[ok] URL matches expected admin webhook path." -ForegroundColor Green }
  else { Write-Host "[FAIL] URL mismatch - Telegram may not reach admin /start handler." -ForegroundColor Red }
}
if ($r.last_error_message) {
  Write-Host "[FAIL] Telegram last_error: $($r.last_error_message)" -ForegroundColor Red
}
Write-Host "Pending updates: $($r.pending_update_count)"

# Probe production route (404 vs 200 without body = route exists)
if ($WebhookSecret) {
  $probeUrl = "$($ApiBaseUrl.TrimEnd('/'))/telegram/admin/webhook/$WebhookSecret"
  try {
    $probe = Invoke-WebRequest -Method Post -Uri $probeUrl -ContentType "application/json" `
      -Body '{"message":{"text":"/start","chat":{"id":1},"from":{"id":1}}}' -UseBasicParsing
    Send-DebugLog "debug-admin-telegram-remote.ps1" "api_probe" @{
      statusCode = $probe.StatusCode
      reachable  = $true
    } "B"
    Write-Host "API probe POST $probeUrl -> HTTP $($probe.StatusCode)"
  } catch {
    $status = $null
    if ($_.Exception.Response) { $status = [int]$_.Exception.Response.StatusCode }
    Send-DebugLog "debug-admin-telegram-remote.ps1" "api_probe" @{
      statusCode = $status
      reachable  = $false
      error      = $_.Exception.Message
    } "B"
    Write-Host "API probe failed: HTTP $status $($_.Exception.Message)" -ForegroundColor Yellow
  }
}

Write-Host "Done. Also send /start in @arus_admin_bot if API is deployed with debug instrumentation."
