param([string]$Label='consumer-independent',[switch]$ReuseInstalledDependencies)
$ErrorActionPreference='Stop'
$repositoryRoot=Split-Path -Parent $PSScriptRoot
$runRoot=Join-Path $PSScriptRoot ('.runs/'+$Label)
$packageRoot=Join-Path $runRoot 'packed'
$consumerRoot=Join-Path $runRoot 'consumer path مصرف'
New-Item -ItemType Directory -Force -Path $packageRoot,$consumerRoot | Out-Null
$results=@()
Push-Location $repositoryRoot
try {
 $packOutput=& npm pack --ignore-scripts --json --cache (Join-Path $repositoryRoot '.npm-cache') --pack-destination $packageRoot 2> (Join-Path $runRoot 'pack-stderr.log')
 $packExit=$LASTEXITCODE
 $packOutput | Set-Content -LiteralPath (Join-Path $runRoot 'pack.json')
 if($packExit -ne 0){throw "Package creation failed: $packExit"}
 $packed=($packOutput | ConvertFrom-Json)[0]
 $tarball=Join-Path $packageRoot $packed.filename
 '{"name":"independent-packed-consumer","private":true,"type":"module"}' | Set-Content -LiteralPath (Join-Path $consumerRoot 'package.json')
 Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'consumer-smoke.mjs') -Destination (Join-Path $consumerRoot 'smoke.mjs')
 Push-Location $consumerRoot
 try {
  if($ReuseInstalledDependencies) {
   $installed=Join-Path $consumerRoot 'node_modules/@parsi_map/api-doc-validator'
   $unpackRoot=Join-Path $runRoot 'unpacked'
   New-Item -ItemType Directory -Force -Path $unpackRoot,(Split-Path -Parent $installed) | Out-Null
   & tar -xzf $tarball -C $unpackRoot --strip-components=1
   $installExit=$LASTEXITCODE
   $checkedRunRoot=[IO.Path]::GetFullPath($runRoot)+[IO.Path]::DirectorySeparatorChar
   if(-not([IO.Path]::GetFullPath($unpackRoot).StartsWith($checkedRunRoot) -and [IO.Path]::GetFullPath($installed).StartsWith($checkedRunRoot))){throw 'Consumer move escaped its run directory'}
   if($installExit -eq 0){Move-Item -LiteralPath $unpackRoot -Destination $installed}
   $manifest=Get-Content -Raw (Join-Path $repositoryRoot 'package.json') | ConvertFrom-Json
   foreach($dependency in $manifest.dependencies.PSObject.Properties.Name) {
    $target=Join-Path $consumerRoot ('node_modules/'+$dependency)
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $target) | Out-Null
    if(-not(Test-Path -LiteralPath $target)){New-Item -ItemType Junction -Path $target -Value (Join-Path $repositoryRoot ('node_modules/'+$dependency)) | Out-Null}
   }
   $results += [pscustomobject]@{check='packed extraction with existing dependencies (no dependency-install proof)';exit=$installExit}
  } else {
   # Windows PowerShell 5 surfaces native stderr as ErrorRecord objects. npm
   # writes warnings to stderr even when it exits successfully, so a caller
   # using ErrorActionPreference=Stop would otherwise abort this script.
   $previousErrorActionPreference=$ErrorActionPreference
   $ErrorActionPreference='Continue'
   try {
    & npm install --prefer-offline --no-audit --no-fund --cache (Join-Path $repositoryRoot '.npm-cache') $tarball *> (Join-Path $runRoot 'install.log')
    $installExit=$LASTEXITCODE
   } finally {
    $ErrorActionPreference=$previousErrorActionPreference
   }
   $results += [pscustomobject]@{check='clean consumer installation with dependency resolution';exit=$installExit}
  }
  if($installExit -eq 0) {
   $shim=Join-Path $consumerRoot ('node_modules/.bin/api-doc-validator'+$(if($IsWindows){'.cmd'}else{''}))
   & $shim --help *> (Join-Path $runRoot 'bin-shim.log')
   $shimExit=$LASTEXITCODE
   & node smoke.mjs *> (Join-Path $runRoot 'smoke.log')
   $smokeExit=$LASTEXITCODE
   $results += [pscustomobject]@{check='packed consumer runtime, CLI and package-manager bin shim';exit=$(if($shimExit -eq 0 -and $smokeExit -eq 0){0}else{1})}
   'import { EXTENSION_API_VERSION, definePlugin, type ValidatorPlugin } from "@parsi_map/api-doc-validator"; const p: ValidatorPlugin = definePlugin({ name: "consumer", version: "1.0.0", apiVersion: EXTENSION_API_VERSION, provides: [], setup: () => ({}) }); console.log(p.name);' | Set-Content -LiteralPath 'types.mts'
   '{"compilerOptions":{"noEmit":true,"module":"NodeNext","moduleResolution":"NodeNext","target":"ES2022","strict":true,"skipLibCheck":true},"include":["types.mts"]}' | Set-Content -LiteralPath 'tsconfig.json'
   & node (Join-Path $repositoryRoot 'node_modules/typescript/bin/tsc') -p tsconfig.json *> (Join-Path $runRoot 'types.log')
   $results += [pscustomobject]@{check='packed public type declarations';exit=$LASTEXITCODE}
  }
 } finally {Pop-Location}
} finally {Pop-Location; $results | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $runRoot 'results.json')}
$results | Format-Table -AutoSize
if($results.Count -ne 3 -or ($results | Where-Object exit -ne 0)){exit 1}
