# One-time setup for the Cloudflare deployment.
# Run from the repo root AFTER `npx wrangler login`.
#
# What it does:
#   1. Copies the secrets from your local .env into Cloudflare Workers
#      (MONGODB_URI, JWT_SECRET, GOOGLE_CLIENT_ID, FIREBASE_SERVICE_ACCOUNT)
#   2. Deploys the Worker
#
# Nothing is printed to the console except pass/fail per secret.

$ErrorActionPreference = 'Stop'

if (-not (Test-Path '.env')) {
    Write-Host '.env not found — run this from the repo root.' -ForegroundColor Red
    exit 1
}

$secrets = @{}
foreach ($line in Get-Content '.env') {
    $t = $line.Trim()
    if (-not $t -or $t.StartsWith('#')) { continue }
    $i = $t.IndexOf('=')
    $secrets[$t.Substring(0, $i)] = $t.Substring($i + 1)
}

$wanted = @('MONGODB_URI', 'JWT_SECRET', 'GOOGLE_CLIENT_ID', 'BACKEND_NODES', 'PUBLIC_BLOG_URL')
foreach ($name in $wanted) {
    if (-not $secrets.ContainsKey($name) -or [string]::IsNullOrWhiteSpace($secrets[$name])) {
        Write-Host "SKIP  $name (not in .env)" -ForegroundColor Yellow
        continue
    }
    $secrets[$name] | npx wrangler secret put $name 2>&1 | Out-Null
    if ($LASTEXITCODE -eq 0) {
        Write-Host "OK    $name" -ForegroundColor Green
    } else {
        Write-Host "FAIL  $name" -ForegroundColor Red
        exit 1
    }
}

Write-Host ''
Write-Host 'Deploying Worker...' -ForegroundColor Cyan
npx wrangler deploy
if ($LASTEXITCODE -ne 0) {
    Write-Host 'Deploy failed.' -ForegroundColor Red
    exit 1
}

Write-Host ''
Write-Host 'Live at: https://safeblog-be.<your-subdomain>.workers.dev' -ForegroundColor Green
Write-Host 'Next steps:' -ForegroundColor Cyan
Write-Host '  1. node test/cf_smoke_test.js https://safeblog-be.<your-subdomain>.workers.dev'
Write-Host '  2. Update productionUrl in mobile/lib/config/api_config.dart'
Write-Host '  3. Rebuild the APK, then retire the Vercel deployment'