# One-shot setup for admin bot /start: Render env, deploy, webhook, verify.
#
# Usage:
#   $env:RENDER_API_KEY = "rnd_..."
#   $env:ADMIN_TELEGRAM_BOT_TOKEN = "..."
#   $env:TELEGRAM_WEBHOOK_SECRET = "..."
#   .\scripts\setup-admin-telegram-start.ps1
#
# Or pass tokens explicitly (Render key still from env):
#   .\scripts\setup-admin-telegram-start.ps1 `
#     -AdminBotToken "..." `
#     -WebhookSecret "..." `
#     -RegisterWebhook

param(
  [string]$ServiceName = "arus-api",
  [string]$AdminBotToken = "",
  [string]$WebhookSecret = "",
  [string]$ApiBaseUrl = "https://arus-api-7tzm.onrender.com",
  [switch]$SkipDeploy,
  [switch]$RegisterWebhook,
  [switch]$VerifyOnly
)

$ErrorActionPreference = "Stop"
$scriptRoot = Split-Path -Parent $MyInvocation.MyCommand.Path

if ($VerifyOnly) {
  & "$scriptRoot\verify-admin-telegram-setup.ps1" -AdminBotToken $AdminBotToken -ApiBaseUrl $ApiBaseUrl
  exit $LASTEXITCODE
}

if ([string]::IsNullOrWhiteSpace($env:RENDER_API_KEY)) {
  Write-Error "Set RENDER_API_KEY for Render env update and deploy."
}

$renderArgs = @{
  ServiceName      = $ServiceName
  AdminBotToken    = $AdminBotToken
  WebhookSecret    = $WebhookSecret
  ApiBaseUrl       = $ApiBaseUrl
  RegisterWebhook  = $RegisterWebhook
}
if ($SkipDeploy) { $renderArgs.SkipDeploy = $true }

& "$scriptRoot\set-render-admin-env.ps1" @renderArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if (-not $RegisterWebhook) {
  Write-Host ""
  Write-Host "Next: after deploy, register webhook and verify:"
  Write-Host "  .\scripts\setup-admin-telegram-start.ps1 -RegisterWebhook -VerifyOnly"
}

& "$scriptRoot\verify-admin-telegram-setup.ps1" -AdminBotToken $AdminBotToken -ApiBaseUrl $ApiBaseUrl
exit $LASTEXITCODE
