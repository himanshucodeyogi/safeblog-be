# Deploys the current backend to the Cloudflare accounts of the node pool, one
# after another. For each account it also copies the call/TURN secrets from
# your local .env into that account (secrets are per account).
#
# Why: the mobile app spreads requests over all nodes (mobile/lib/config/api_config.dart).
# A node still running old code answers 404 for new routes, so features that need
# both phones on new code (voice / video calls) fail intermittently.
#
# For every account the script runs `wrangler logout`, `wrangler login` (a browser
# window opens - sign in to THAT Cloudflare account), pushes the TURN secrets and
# runs `wrangler deploy`. Other secrets already stored on the account are kept.
#
# Run from the repo root:   .\deploy-other-nodes.ps1
# Only some nodes:          .\deploy-other-nodes.ps1 codeyogiai aipenthar
# Include the node that is already deployed (e.g. to push new secrets there):
#                           .\deploy-other-nodes.ps1 wearepartnerha

param([string[]]$Only)

$ErrorActionPreference = 'Continue'

$allNodes = @(
    'himanshu-codeyogi',
    'wearepartnerha',
    'aaryankumar13084',
    'codeyogiai',
    'aipenthar',
    'krishna-codeyogi'
)
# wearepartnerha is the primary node; it is skipped unless asked for.
if ($Only -and $Only.Count -gt 0) {
    $nodes = $allNodes | Where-Object { $Only -contains $_ }
} else {
    $nodes = $allNodes | Where-Object { $_ -ne 'wearepartnerha' }
}

# Secrets pushed to every account (only the ones present in .env).
$secretNames = @('TURN_URLS', 'TURN_USERNAME', 'TURN_CREDENTIAL', 'CF_TURN_KEY_ID', 'CF_TURN_API_TOKEN')
$envValues = @{}
if (Test-Path '.env') {
    foreach ($line in Get-Content '.env') {
        $t = $line.Trim()
        if (-not $t -or $t.StartsWith('#')) { continue }
        $i = $t.IndexOf('=')
        if ($i -lt 1) { continue }
        $k = $t.Substring(0, $i)
        $v = $t.Substring($i + 1)
        if ($secretNames -contains $k -and -not [string]::IsNullOrWhiteSpace($v)) { $envValues[$k] = $v }
    }
}
if ($envValues.Count -eq 0) {
    Write-Host 'No TURN values found in .env - calls will only connect on friendly networks.' -ForegroundColor Yellow
}

foreach ($n in $nodes) {
    Write-Host ''
    Write-Host "=== Node: safeblog-be.$n.workers.dev ===" -ForegroundColor Cyan
    Write-Host "Sign in to the Cloudflare account that owns '$n' when the browser opens."
    npx wrangler logout 2>&1 | Out-Null
    npx wrangler login
    if ($LASTEXITCODE -ne 0) { Write-Host "Login failed/cancelled - skipping $n" -ForegroundColor Yellow; continue }

    # Secrets first, so the code that goes live right after can already use them.
    foreach ($name in $envValues.Keys) {
        $envValues[$name] | npx wrangler secret put $name 2>&1 | Out-Null
        if ($LASTEXITCODE -eq 0) { Write-Host "  secret OK   $name" -ForegroundColor Green }
        else { Write-Host "  secret FAIL $name" -ForegroundColor Red }
    }

    npx wrangler deploy
    if ($LASTEXITCODE -ne 0) {
        Write-Host "Deploy failed for $n (network hiccups happen - run again with: .\deploy-other-nodes.ps1 $n)" -ForegroundColor Red
        continue
    }
    Write-Host "Deployed $n" -ForegroundColor Green
}

Write-Host ''
Write-Host 'Done. Ask Claude to re-run the node probe (needs a real token: 401 alone does not prove a node is up to date).' -ForegroundColor Cyan
