param([string]$Label=('final-'+(Get-Date -Format 'yyyyMMdd-HHmmss')))
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$false
if($Label -notmatch '^[A-Za-z0-9._-]+$'){throw 'Use one safe directory name as the run label'}
$repositoryRoot=Split-Path -Parent $PSScriptRoot
$runStorage=Join-Path $PSScriptRoot '.runs'
New-Item -ItemType Directory -Force -Path $runStorage | Out-Null
$results=@()
Push-Location $repositoryRoot
try {
 $commit=(& git rev-parse HEAD).Trim()
 & git diff --quiet -- src package.json package-lock.json tsconfig.json
 if($LASTEXITCODE -ne 0){throw 'Product source is modified; refusing to attribute results to the declared commit'}
 & npm run build *> (Join-Path $runStorage ($Label+'-build.log'))
 $buildExit=$LASTEXITCODE
 $results += [pscustomobject]@{gate='build';exit=$buildExit}
 if($buildExit -ne 0){throw 'Product build failed; refusing to test stale compiled files'}
 & node e2e-independent/selftest.mjs *> (Join-Path $runStorage ($Label+'-selftest.log'))
 $results += [pscustomobject]@{gate='harness defect-detection controls';exit=$LASTEXITCODE}
 & node --test --test-reporter=tap e2e-independent/library.test.mjs *> (Join-Path $runStorage ($Label+'-library.log'))
 $results += [pscustomobject]@{gate='public API and conformance';exit=$LASTEXITCODE}
 & $PSScriptRoot/package-consumer.ps1 -Label ($Label+'-consumer') -ReuseInstalledDependencies *> (Join-Path $runStorage ($Label+'-consumer.log'))
 $results += [pscustomobject]@{gate='packed consumer with reused dependencies';exit=$LASTEXITCODE}
 & node e2e-independent/run.mjs "--label=$Label" 2>&1 | Tee-Object -FilePath (Join-Path $runStorage ($Label+'-cli.log'))
 $results += [pscustomobject]@{gate='independent complete CLI suite';exit=$LASTEXITCODE}
 Copy-Item -LiteralPath (Join-Path $runStorage 'selftest.json') -Destination (Join-Path $runStorage ($Label+'/selftest.json'))
 Copy-Item -LiteralPath (Join-Path $runStorage 'library-conformance.json') -Destination (Join-Path $runStorage ($Label+'/library-conformance.json'))
 $endCommit=(& git rev-parse HEAD).Trim()
 & git diff --quiet -- src package.json package-lock.json tsconfig.json
 $results += [pscustomobject]@{gate='unchanged authored product';exit=$LASTEXITCODE}
 if($commit -ne $endCommit){$results += [pscustomobject]@{gate='unchanged target commit';exit=1}}else{$results += [pscustomobject]@{gate='unchanged target commit';exit=0}}
 [pscustomobject]@{commit=$commit;endCommit=$endCommit;runtime=(& node --version);gates=$results;label=$Label} | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $runStorage ($Label+'-gates.json'))
 & node e2e-independent/audit.mjs "--label=$Label"
 $results += [pscustomobject]@{gate='triage completeness audit';exit=$LASTEXITCODE}
 [pscustomobject]@{commit=$commit;endCommit=$endCommit;runtime=(& node --version);gates=$results;label=$Label} | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $runStorage ($Label+'-gates.json'))
 $results | Format-Table -AutoSize
}finally{Pop-Location}
if($results | Where-Object exit -ne 0){exit 1}
