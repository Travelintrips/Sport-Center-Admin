# Source-only compiler. Exact current ALMANO hashes; no real source is executed,
# written or replaced. Candidate strings exist only in memory, are inert or
# non-executable descriptors. No endpoint/serial/credentials/source emitted.
$ErrorActionPreference='Stop'
$root=Join-Path $env:LOCALAPPDATA 'GymCST\X904'
$expected=[ordered]@{
 runner='a5c4b20ca327b4cc632de393406f98a598d29226c06ec33e2e75ea575bd89d46'
 sync='65a7171d48b3c5a3e28cc46aa8cb025a788d68a866f77840bd05c5c3dfe0a152'
 autosync='151c8a1fbc8d701e4e1c492072b05a2ca17939a28daff4f5770fa17639d2196b'
}
$paths=[ordered]@{runner=(Join-Path $root 'probe\x904-almano-prod-runner.ps1');sync=(Join-Path $root 'probe\x904-almano-prod-sync.mjs');autosync=(Join-Path $root 'tunnel\Run-X904-ProdAutoSync.ps1')}
$pass=0
function Check([bool]$ok,[string]$why){if(-not $ok){throw $why};$script:pass++}
function Sha([string]$s){$h=[Security.Cryptography.SHA256]::Create();try{[BitConverter]::ToString($h.ComputeHash([Text.Encoding]::UTF8.GetBytes($s))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}}
function Parse([string]$s){$t=$null;$e=$null;$ast=[Management.Automation.Language.Parser]::ParseInput($s,[ref]$t,[ref]$e);Check ($e.Count -eq 0) 'AST_ERROR';return $ast}
$source=@{};foreach($k in $paths.Keys){$f=Get-Item -LiteralPath $paths[$k] -Force;Check (($f.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) 'SOURCE_REPARSE';Check ((Get-FileHash -LiteralPath $paths[$k]).Hash.ToLowerInvariant() -ceq $expected[$k]) ('SOURCE_DRIFT_'+$k);$source[$k]=@(Get-Content -LiteralPath $paths[$k])}
Check ($source.runner.Count -eq 48 -and $source.sync.Count -eq 92 -and $source.autosync.Count -eq 102) 'SOURCE_LINES'
Check ($source.runner[32] -match '\$cfg\.target\s+-ne\s+[''"]PROD[''"]' -and $source.runner[32] -notmatch 'cfg\.endpoint|cfg\.serial') 'RUNNER_GUARD_ANCHOR'
Check ($source.sync[76] -match '^\s*stage\s*=\s*[''"][A-Za-z_-]+[''"]\s*;?\s*$') 'SYNC_DIAGNOSTIC_ANCHOR'
Check ($source.autosync[69] -match 'TotalHours' -and $source.autosync[70] -match '\$age\s+-ge\s+0\s+-and\s+\$age\s+-lt\s+24\b') 'FRESHNESS_ANCHOR'
$deny="throw 'SOURCE_ONLY_RECONCILIATION_NOT_DEPLOYED'"
# Preserve local protected file names and connector source. New expected values
# are deliberately unbound placeholders; they must be provisioned from a
# separately reviewed, independent trusted authority before any real cutover.
# No real literals (endpoint/serial) are inserted in the candidate.
$strict=@(
 'if ([string]::IsNullOrWhiteSpace($scReviewedExpectedEndpoint) -or [string]::IsNullOrWhiteSpace($scReviewedExpectedSerial)) { throw ''CUSTODY_BINDING_REQUIRED'' }',
 'if ($cfg.target -ne ''PROD'' -or $cfg.endpoint -ne $scReviewedExpectedEndpoint -or $cfg.serial -ne $scReviewedExpectedSerial) { throw ''REVIEWED_TARGET_ENDPOINT_SERIAL_MISMATCH'' }'
)
$r=@($source.runner[0..31])+@($strict)+@($source.runner[33..47])
$a=@($source.autosync);$a[70]=$a[70] -replace '(?<=-lt\s)24\b','1'
Check ($a[70] -ne $source.autosync[70] -and $a[70] -match '\$age\s+-ge\s+0\s+-and\s+\$age\s+-lt\s+1\b') 'WINDOW_SUBSTITUTION'
function Inert([string[]]$lines){
 $s=$lines -join "`n";$ast=Parse $s
 # A param block, if present, remains syntactically first. Do not execute.
 $offset=if($ast.ParamBlock){$ast.ParamBlock.Extent.EndOffset}else{0}
 $candidate=$s.Insert($offset,"`n"+$deny+"`n")
 $ast2=Parse $candidate
 Check ($ast2.EndBlock.Statements[0].Extent.Text -ceq $deny) 'INERT_GUARD'
 return $candidate
}
$runnerCandidate=Inert $r;$autoCandidate=Inert $a
Check ($runnerCandidate.Contains('CUSTODY_BINDING_REQUIRED') -and $runnerCandidate.Contains('REVIEWED_TARGET_ENDPOINT_SERIAL_MISMATCH')) 'STRICT_GUARD'
Check ($source.runner[32] -notmatch 'scReviewedExpectedEndpoint|scReviewedExpectedSerial') 'LOCAL_ORIGINAL_UNCHANGED'
# Sync stage literal remains exactly as deployed: changing diagnostic labels
# may break downstream consumers. Never write/execute a JS candidate/import.
$syncDescriptor='SOURCE_ONLY_PRESERVE_LOCAL_DIAGNOSTIC|'+$expected.sync
Check ($source.sync[76] -match 'stage\s*=') 'DIAGNOSTIC_PRESERVED'
# Actual synthetic predicate model in fresh PowerShell values, not real config.
function Accept-Fixture($target,$endpoint,$serial,$boundEndpoint,$boundSerial){if([string]::IsNullOrWhiteSpace($boundEndpoint)-or [string]::IsNullOrWhiteSpace($boundSerial)){return $false};return ($target -eq 'FIXTURE_PROD' -and $endpoint -eq $boundEndpoint -and $serial -eq $boundSerial)}
Check (Accept-Fixture 'FIXTURE_PROD' 'fixture-endpoint' 'fixture-serial' 'fixture-endpoint' 'fixture-serial') 'GOOD_SCOPE'
Check (-not(Accept-Fixture 'FIXTURE_DEV' 'fixture-endpoint' 'fixture-serial' 'fixture-endpoint' 'fixture-serial')) 'WRONG_TARGET'
Check (-not(Accept-Fixture 'FIXTURE_PROD' 'wrong' 'fixture-serial' 'fixture-endpoint' 'fixture-serial')) 'WRONG_ENDPOINT'
Check (-not(Accept-Fixture 'FIXTURE_PROD' 'fixture-endpoint' 'wrong' 'fixture-endpoint' 'fixture-serial')) 'WRONG_SERIAL'
Check (-not(Accept-Fixture 'FIXTURE_PROD' 'fixture-endpoint' 'fixture-serial' '' 'fixture-serial')) 'MISSING_CUSTODY'
foreach($v in @(-1,0,0.99,1,23.99,24)){ $fresh=($v -ge 0 -and $v -lt 1);Check ($fresh -eq ($v -in @(0,0.99))) ('WINDOW_'+$v)}
foreach($k in $paths.Keys){Check ((Get-FileHash -LiteralPath $paths[$k]).Hash.ToLowerInvariant() -ceq $expected[$k]) ('LIVE_UNCHANGED_'+$k)}
[pscustomobject]@{result='ALMANO_RECONCILED_SOURCE_COMPILER_PASS';passed=$pass;originalHashes=$expected;candidateHashes=[ordered]@{runner=(Sha $runnerCandidate);autosync=(Sha $autoCandidate);syncDiagnosticDescriptor=(Sha $syncDescriptor)};candidateInert=$true;runnerExpectedValuesBound=$false;syncSourcePreserved=$true;actualSourceChanged=0;actualDeviceCommands=0;actualDeployment=$false;actualReconciliationReady=$false}|ConvertTo-Json -Depth 5 -Compress
