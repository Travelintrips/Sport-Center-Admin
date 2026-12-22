# SOURCE-ONLY compiler. Reads pinned scripts in memory; never executes/generated
# files, no device access, no operational mutex. Emits only aggregate AST evidence.
param([switch]$LibraryOnly)
$ErrorActionPreference='Stop'
$root='C:\SportCenter-X904-Gateway'
$spec=[ordered]@{
 'run-readonly.ps1'='50b34319e381f0d99d91380553d576be4451511990a3a5e17b1bec04eb788c24'
 'migration\run-vmsc-heartbeat.ps1'='b218d5785ef31013a0f7316321a7121ece9d63ef79ca92ad22fbc79096560ffa'
 'migration\run-vmsc-auto-prod.ps1'='c7a9146569e3ab79b2868ce81bfaca06b09b72ec7a789471f733ef3369d0c5c1'
 'scripts\x904-access-snapshot-readonly.ps1'='44bf88136fabffd6d8ff480afb33cf1efef1dde933d7a35c03182cdf8d7cb16b'
 'migration\run-x904-user-command-worker.ps1'='eb07e26803d75c40cc70ccfd542a32ce27702930dc3899f61ff140cdb0495d35'
 'migration\x904-vmsc-group-executor-stage.ps1'='5804c5b7d92c2d7c009b2b15ed028acaf9d3062d2735e9f9ee9953d2b7b947c0'
}
$childSpec=[ordered]@{
 'gateway.js'='3d475cf8f0e2e44b8b6e12ed80325724f5361214bfad6124b6497b285e2b5665'
 'migration\x904-vmsc-heartbeat.mjs'='44217b49636a20f4e1d6ffb4125e532bf465096004fdc8b8d62516f047935b9a'
 'migration\x904-almano-prod-sync.mjs'='8153fd65b4daa33d02ce7608dd3636b7da63326b289c44aded98a2fa1a13ca55'
 'migration\x904-vmsc-user-command-executor.mjs'='1c8381200a01e510465609fbafdf6318e11f19b36ae4eab40e396d09d785706e'
 'migration\x904-vmsc-group-uid-attestor.mjs'='63c8b9621645a8fda6721f73654de496fce88cad8b233fe2777662003d76e573'
}
function Parse-X904Candidate([string]$Source){$t=$null;$e=$null;$a=[Management.Automation.Language.Parser]::ParseInput($Source,[ref]$t,[ref]$e);if($e.Count){throw 'CANDIDATE_AST_ERROR'};return $a}
function Assert-X904Anchor([string]$Text,[string]$Pattern){if($Text -notmatch $Pattern){throw 'SOURCE_ANCHOR_DRIFT'}}
function New-X904SourceCandidates {
 foreach($p in $childSpec.Keys){$f=Join-Path $root $p;if((Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash.ToLowerInvariant() -cne $childSpec[$p]){throw 'CHILD_SOURCE_DRIFT'};$child=[IO.File]::ReadAllText($f);if($child -match 'child_process|spawn\s*\(|execFile\s*\(|fork\s*\(|detached\s*:\s*true|\.unref\s*\(' -or $child -notmatch 'disconnect\s*\(|destroy\s*\(|\.close\s*\('){throw 'CHILD_LIFETIME_REVIEW_REQUIRED'}}
 $s=@{};foreach($p in $spec.Keys){$f=Join-Path $root $p;if((Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash.ToLowerInvariant() -cne $spec[$p]){throw 'SOURCE_DRIFT'};$s[$p]=@(Get-Content -LiteralPath $f)}
 $gateway=$s['run-readonly.ps1'];$heartbeat=$s['migration\run-vmsc-heartbeat.ps1'];$prod=$s['migration\run-vmsc-auto-prod.ps1'];$snap=$s['scripts\x904-access-snapshot-readonly.ps1'];$worker=$s['migration\run-x904-user-command-worker.ps1'];$group=$s['migration\x904-vmsc-group-executor-stage.ps1']
 if($gateway.Count -ne 19 -or $heartbeat.Count -ne 17 -or $prod.Count -ne 49 -or $snap.Count -ne 42 -or $worker.Count -ne 93 -or $group.Count -ne 126){throw 'SOURCE_LINE_DRIFT'}
 Assert-X904Anchor $gateway[10] 'cmd.exe.*gateway.js';Assert-X904Anchor $heartbeat[9] 'x904-vmsc-heartbeat.mjs'
 Assert-X904Anchor $prod[14] 'AbandonedMutexException';Assert-X904Anchor $snap[7] 'AbandonedMutexException'
 Assert-X904Anchor $worker[7] 'SelfTest';Assert-X904Anchor $worker[31] 'x904_claim_user_command';Assert-X904Anchor $worker[51] 'powershell.exe.*groupExecutor';Assert-X904Anchor $worker[81] 'psql'
 Assert-X904Anchor $group[14] 'Console.*ReadToEnd';Assert-X904Anchor $group[30] 'X904_VMSC_PRIMARY_SYNC';Assert-X904Anchor $group[114] 'Console.*WriteLine';Assert-X904Anchor $group[123] 'ReleaseMutex'
 # The exact approved PROD ACL constructor is shared by every candidate.
 # Generated source is inert at first executable statement; never call it.
 $deny="throw 'SOURCE_ONLY_CANDIDATE_NOT_DEPLOYED'"
 $lockPrelude=@(
 '$ErrorActionPreference=''Stop'''
 $prod[4..10]
 ($prod[11].Replace('$mutex=','$primaryMutex='))
 '$primaryOwned=$false;$primaryThread=[Threading.Thread]::CurrentThread.ManagedThreadId'
 '$markerRoot=''C:\ProgramData\SC-X904-COORDINATION-HOLD'''
 '$marker=Join-Path $markerRoot ''inflight''; $quarantine=Join-Path $markerRoot ''quarantine'''
 '$started=$false;$safeComplete=$false'
 'try {'
 ' if(-not (Test-Path -LiteralPath $markerRoot -PathType Container)){throw ''COORDINATION_CUSTODY_MISSING''}'
 ' $markerItem=Get-Item -LiteralPath $markerRoot -Force; if(($markerItem.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw ''COORDINATION_REPARSE_POINT''}'
 ' $markerAcl=Get-Acl -LiteralPath $markerRoot; if(-not $markerAcl.AreAccessRulesProtected){throw ''COORDINATION_ACL_UNPROTECTED''}'
 ' $adminSid=(New-Object Security.Principal.NTAccount(''VMSC\Admin'')).Translate([Security.Principal.SecurityIdentifier]).Value'
 ' $allowedSid=@(''S-1-5-18'',''S-1-5-32-544'',$adminSid)'
 ' $ownerSid=$markerAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value; if($ownerSid -notin $allowedSid){throw ''COORDINATION_ACL_OWNER''}'
 ' foreach($ace in $markerAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){if($ace.IdentityReference.Value -notin $allowedSid -or $ace.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow){throw ''COORDINATION_ACL_UNEXPECTED''}}'
 
 ' try {$primaryOwned=$primaryMutex.WaitOne(0)} catch [Threading.AbandonedMutexException] {$primaryOwned=$true;[IO.File]::AppendAllText($quarantine,''ABANDONED''+[Environment]::NewLine);throw ''ABANDONED_HOLD''}'
 ' if(-not $primaryOwned){Write-Output ''BUSY_NO_IO'';exit 75}'
 ' if((Test-Path -LiteralPath $marker) -or (Test-Path -LiteralPath $quarantine)){throw ''PRIOR_AMBIGUITY_HOLD''}'
 ' $fd=[IO.File]::Open($marker,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None);try{$fd.Flush($true);$started=$true}finally{$fd.Dispose()}'
 )
 # Deliberately conservative: cleanup only after entire script succeeds
 # (including child exit/ACK). Nonzero/unknown outcome leaves marker for
 # human reconciliation. Explicit successful exits are marked safely.
 $lockFinally=@(
 '} finally {'
 ' try {if($started -and $safeComplete){Remove-Item -LiteralPath $marker -Force -ErrorAction Stop}} finally {if($primaryOwned){$primaryMutex.ReleaseMutex()};$primaryMutex.Dispose()}'
 '}'
 )
 function Wrap([string[]]$Body,[string]$ParamLine='', [switch]$NoExitConversion){
  $bodyText=$Body -join "`n"
  # Preserve original explicit exit code, annotate successful completion only.
  # AST identifies actual ExitStatementAst, never string replacement in data.
  if(-not $NoExitConversion){$ast=Parse-X904Candidate $bodyText;$exits=@($ast.FindAll({param($x)$x -is [Management.Automation.Language.ExitStatementAst]},$true)|Sort-Object {$_.Extent.StartOffset} -Descending)
   foreach($exit in $exits){$arg=if($exit.Pipeline){$exit.Pipeline.Extent.Text}else{'0'};$replace='return [pscustomobject]@{SCX904CandidateExit=[int]('+ $arg +')}';$bodyText=$bodyText.Remove($exit.Extent.StartOffset,$exit.Extent.EndOffset-$exit.Extent.StartOffset).Insert($exit.Extent.StartOffset,$replace)}
  }
  $invoke=@(
   ' $candidateOutput=@(& {'
   $bodyText
   ' return [pscustomobject]@{SCX904CandidateExit=0}'
   ' })'
   ' if($candidateOutput.Count -lt 1 -or $null -eq $candidateOutput[-1].PSObject.Properties[''SCX904CandidateExit'']){throw ''AMBIGUOUS_CHILD_EXIT''}'
   ' $candidateExit=[int]$candidateOutput[-1].SCX904CandidateExit'
   ' for($i=0;$i -lt ($candidateOutput.Count-1);$i++){Write-Output $candidateOutput[$i]}'
   ' if($candidateExit -eq 0){$safeComplete=$true}'
   ' exit $candidateExit'
  )
  return ((@($ParamLine,$deny)+$lockPrelude+$invoke+$lockFinally) -join "`n")
 }
 # Preserve actual source bodies, except discard duplicated lock setup/wait
 # and cleanup. PROD and snapshot use the common owner now.
 $prodBody=@($prod[0..3])+@('try {')+@($prod[16..46])+@('}')
 $snapshotLast=$snap[41].Replace(';if($owned){$mutex.ReleaseMutex()};$mutex.Dispose()','')
 if($snapshotLast -eq $snap[41]){throw 'SNAPSHOT_CLEANUP_ANCHOR'}
 $snapBody=@($snap[0..1])+@('$zk=$null;$connected=$false','try {')+@($snap[9..40])+@($snapshotLast)
 # Inline group body into worker same scope. No nested process, Console input,
 # Console output or exit. All original guard/mutation/readback lines preserved
 # apart from lock & I/O boundary. Inert compiler NEVER executes this result.
 $success=$group[114].Replace('[Console]::WriteLine(','return @{exitCode=0;output=@(')
 if($success -eq $group[114]){throw 'GROUP_SUCCESS_ANCHOR'}
 $success=$success+'}'
 $failure=$group[118].Replace('[Console]::WriteLine(','return @{exitCode=1;output=@(')+'}'
 $groupBody=@(
 'function Invoke-X904GroupUnderPrimary([string]$InputJson) {'
 '$ErrorActionPreference=''Stop'';$zk=$null;$connected=$false;$ExecuteClaimed=$true'
 $group[4..12]
 'try {'
 ' Require ($primaryOwned -and $primaryThread -eq [Threading.Thread]::CurrentThread.ManagedThreadId) ''PRIMARY_OWNERSHIP_REQUIRED'''
 ' $raw=$InputJson'
 $group[15..24]
 $group[29]
 $group[35..113]
 $success
 $group[115..117]
 $failure
 $group[120..122]
 '}'
 '}'
 )
 $workerBody=@($groupBody)+@($worker[1..48])+@(
 '       $groupResult=Invoke-X904GroupUnderPrimary $cfg'
 '       $output=@($groupResult.output);$nodeExit=[int]$groupResult.exitCode'
 )+@($worker[53..92])
 # Direct group path is deliberately denied; a standalone legacy child
 # would bypass the same-process capability and deadlock.
 $direct=@('param([switch]$ExecuteClaimed)',$deny,"throw 'GROUP_ONLY_UNDER_WORKER_PRIMARY'") -join "`n"
 $candidates=[ordered]@{
  'gateway-attendance'=Wrap $gateway
  'heartbeat'=Wrap $heartbeat
  'prod-sync-chain'=Wrap $prodBody
  'snapshot-readonly'=Wrap $snapBody
  'user-command-executor'=Wrap $workerBody $worker[0]
  'group-executor'=$direct
 }
 foreach($k in $candidates.Keys){$null=Parse-X904Candidate $candidates[$k]}
 return $candidates
}
if($LibraryOnly){return}
$c=New-X904SourceCandidates
$out=@(foreach($k in $c.Keys){$ast=Parse-X904Candidate $c[$k];$first=$ast.EndBlock.Statements[0].Extent.Text;if($first -cne "throw 'SOURCE_ONLY_CANDIDATE_NOT_DEPLOYED'"){throw 'MISSING_INERT_GUARD'};[pscustomobject]@{route=$k;astErrors=0;inert=$true;sha256=([BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($c[$k]))).Replace('-','').ToLowerInvariant())}})
[pscustomobject]@{result='SOURCE_ONLY_CANDIDATES_AST_PASS';candidates=$out;childHashAndStaticLifetimeChecks=5;actualSourceModified=$false;actualCommands=0;actualMutexAcquired=$false}|ConvertTo-Json -Depth 4 -Compress
