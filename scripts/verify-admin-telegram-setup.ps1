# Verify Render env + admin bot webhook for /start flow.
# Requires RENDER_API_KEY for Render checks; Telegram vars from params or env.
#
# Usage:
#   $env:RENDER_API_KEY = "rnd_..."
#   $env:ADMIN_TELEGRAM_BOT_TOKEN = "..."
#   $env:TELEGRAM_WEBHOOK_SECRET = "..."
#   .\scripts\verify-admin-telegram-setup.ps1

param(
  [string]$ServiceName = "arus-api",
  [string]$ServiceId = "",
  [string]$AdminBotToken = "",
  [string]$ApiBaseUrl = "https://arus-api-7tzm.onrender.com"
)

$ErrorActionPreference = "Stop"
$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$issues = @()

function Resolve-EnvValue {
  param([string]$ParamValue, [string]$EnvName)
  if (-not [string]::IsNullOrWhiteSpace($ParamValue)) { return $ParamValue.Trim() }
  $fromEnv = [Environment]::GetEnvironmentVariable($EnvName)
  if (-not [string]::IsNullOrWhiteSpace($fromEnv)) { return $fromEnv.Trim() }
  return ""
}

$AdminBotToken = Resolve-EnvValue $AdminBotToken "ADMIN_TELEGRAM_BOT_TOKEN"
$MainBotToken = Resolve-EnvValue "" "TELEGRAM_BOT_TOKEN"
$WebhookSecret = Resolve-EnvValue "" "TELEGRAM_WEBHOOK_SECRET"
$renderKey = Resolve-EnvValue "" "RENDER_API_KEY"

Write-Host "=== Admin Telegram /start setup check ===" -ForegroundColor Cyan

# --- Local / env checks ---
if ([string]::IsNullOrWhiteSpace($AdminBotToken)) {
  $issues += "ADMIN_TELEGRAM_BOT_TOKEN is not set (local env or param)."
} else {
  Write-Host "[ok] ADMIN_TELEGRAM_BOT_TOKEN is set."
}

if ([string]::IsNullOrWhiteSpace($WebhookSecret)) {
  $issues += "TELEGRAM_WEBHOOK_SECRET is not set (local env or param)."
} else {
  Write-Host "[ok] TELEGRAM_WEBHOOK_SECRET is set."
}

if (-not [string]::IsNullOrWhiteSpace($AdminBotToken) -and -not [string]::IsNullOrWhiteSpace($MainBotToken) -and $AdminBotToken -eq $MainBotToken) {
  $issues += "ADMIN_TELEGRAM_BOT_TOKEN equals TELEGRAM_BOT_TOKEN - admin webhook route is skipped in API."
} elseif (-not [string]::IsNullOrWhiteSpace($AdminBotToken)) {
  Write-Host "[ok] Admin bot token differs from main bot token."
}

# --- Render env checks ---
if ([string]::IsNullOrWhiteSpace($renderKey)) {
  Write-Host "[skip] RENDER_API_KEY not set - skipping Render env verification." -ForegroundColor Yellow
} else {
  $headers = @{
    Authorization = "Bearer $renderKey"
    Accept        = "application/json"
  }

  function Invoke-RenderApi {
    param([string]$Method, [string]$Path)
    $uri = "https://api.render.com/v1$Path"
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
      $issues += "Render service '$ServiceName' not found."
    } else {
      $ServiceId = $found.id
    }
  }

  if (-not [string]::IsNullOrWhiteSpace($ServiceId)) {
    Write-Host "Fetching env vars for service $ServiceId..."
    $envPage = Invoke-RenderApi -Method GET -Path "/services/$ServiceId/env-vars"
    $renderEnv = @{}
    foreach ($item in @($envPage)) {
      $ev = $item.envVar
      if ($ev) { $renderEnv[$ev.key] = $ev.value }
    }

    $required = @(
      "ADMIN_TELEGRAM_BOT_TOKEN",
      "TELEGRAM_WEBHOOK_SECRET",
      "TELEGRAM_BOT_TOKEN"
    )
    foreach ($key in $required) {
      if (-not $renderEnv.ContainsKey($key) -or [string]::IsNullOrWhiteSpace($renderEnv[$key])) {
        $issues += "Render env missing or empty: $key"
      } else {
        Write-Host "[ok] Render has $key."
      }
    }

    if ($renderEnv.ContainsKey("ADMIN_TELEGRAM_BOT_TOKEN") -and $renderEnv.ContainsKey("TELEGRAM_BOT_TOKEN")) {
      if ($renderEnv["ADMIN_TELEGRAM_BOT_TOKEN"] -eq $renderEnv["TELEGRAM_BOT_TOKEN"]) {
        $issues += "On Render: ADMIN_TELEGRAM_BOT_TOKEN equals TELEGRAM_BOT_TOKEN."
      }
    }
  }
}

# --- Telegram webhook check ---
if (-not [string]::IsNullOrWhiteSpace($AdminBotToken) -and -not [string]::IsNullOrWhiteSpace($WebhookSecret)) {
  Write-Host "Checking Telegram webhook (getWebhookInfo)..."
  & "$scriptRoot\set-admin-telegram-webhook.ps1" `
    -AdminBotToken $AdminBotToken `
    -WebhookSecret $WebhookSecret `
    -ApiBaseUrl $ApiBaseUrl `
    -VerifyOnly
  if ($LASTEXITCODE -ne 0) {
    $issues += "Admin bot webhook is not correctly configured. Run: .\scripts\set-admin-telegram-webhook.ps1"
  }
} else {
  Write-Host "[skip] Cannot check Telegram webhook without ADMIN_TELEGRAM_BOT_TOKEN and TELEGRAM_WEBHOOK_SECRET." -ForegroundColor Yellow
}

Write-Host ""
if ($issues.Count -eq 0) {
  Write-Host "All checks passed. Send /start in the admin bot to confirm welcome + button." -ForegroundColor Green
  exit 0
}

Write-Host "Issues found:" -ForegroundColor Red
foreach ($issue in $issues) {
  Write-Host "  - $issue" -ForegroundColor Red
}
Write-Host ""
Write-Host "Fix steps:"
Write-Host "  1. Set env on Render (arus-api): ADMIN_TELEGRAM_BOT_TOKEN, TELEGRAM_WEBHOOK_SECRET - Save and deploy"
Write-Host "  2. .\scripts\set-admin-telegram-webhook.ps1"
Write-Host "  3. Send /start in admin bot; check API logs for admin_telegram_webhook_welcome_sent"
exit 1
