# Test source AST and separate LOCAL-only durable marker fixture. No candidate
# code is executed; no global mutex or actual source is written.
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'qaX904SourceCoordinationPatch.ps1') -LibraryOnly
$c=New-X904SourceCandidates
$pass=0
foreach($route in $c.Keys){
 $text=$c[$route];$ast=Parse-X904Candidate $text
 if($ast.EndBlock.Statements[0].Extent.Text -cne "throw 'SOURCE_ONLY_CANDIDATE_NOT_DEPLOYED'"){throw 'INERT_GUARD'};$pass++
 if($route -eq 'group-executor'){
  if($text -match 'SetUserGroup|Connect_Net|WaitOne'){throw 'STANDALONE_GROUP_NOT_DENIED'};$pass++;continue
 }
 if(([regex]::Matches($text,'Global\\X904_VMSC_PRIMARY_SYNC')).Count -ne 1 -or ([regex]::Matches($text,'\$primaryMutex\.WaitOne\(')).Count -ne 1){throw 'PRIMARY_MUTEX_COUNT'};$pass++
 if($text.IndexOf('COORDINATION_ACL_UNEXPECTED') -ge $text.IndexOf('$primaryMutex.WaitOne(0)') -or $text -notmatch 'COORDINATION_REPARSE_POINT'){throw 'CUSTODY_GATE'};$pass++
 if($text.IndexOf('PRIOR_AMBIGUITY_HOLD') -ge $text.IndexOf('$candidateOutput=@(& {') -or $text.IndexOf('CreateNew') -ge $text.IndexOf('$candidateOutput=@(& {')){throw 'DURABLE_MARKER_ORDER'};$pass++
 if($text.IndexOf('$candidateExit=[int]$candidateOutput[-1]') -ge $text.IndexOf('$safeComplete=$true') -or $text.IndexOf('Remove-Item -LiteralPath $marker') -ge $text.IndexOf('$primaryMutex.ReleaseMutex()')){throw 'CLEANUP_ORDER'};$pass++
}
$w=$c['user-command-executor'];if($w.IndexOf('$primaryMutex.WaitOne(0)') -ge $w.IndexOf('if($SelfTest)') -or $w.IndexOf('$primaryMutex.WaitOne(0)') -ge $w.IndexOf('x904_claim_user_command')){throw 'CLAIM_OR_SELFTEST_BYPASS'};$pass++
if($w -match 'powershell.exe.*groupExecutor|\[Console\]::|\$mutex=.*X904_VMSC_PRIMARY_SYNC' -or $w -notmatch 'Invoke-X904GroupUnderPrimary \$cfg' -or $w -notmatch 'PRIMARY_OWNERSHIP_REQUIRED'){throw 'NESTED_GROUP'};$pass++
if($w -notmatch '\$mutex.ReleaseMutex\(\)' -or $w -notmatch '\$primaryMutex.ReleaseMutex\(\)' -or $w -notmatch 'x904_complete_group_command' -or $w -notmatch 'x904_complete_user_command'){throw 'WORKER_ACK_OR_MUTEX_DRIFT'};$pass++
if($c['snapshot-readonly'] -notmatch '\$zk.Disconnect\(' -or $c['snapshot-readonly'] -match 'SetUserGroup'){throw 'SNAPSHOT_READONLY'};$pass++
if($c['prod-sync-chain'] -notmatch 'for\(\$attempt=1;\$attempt -le 3;\$attempt\+\+\)'){throw 'RETRY_POLICY_CHANGED'};$pass++
# Isolated model of NEW durable reservation and crash handling, not prior
# simple coordinator tests. Marker created before mock body and retained when
# completion/cleanup uncertain. Existing/global mutex is never opened.
function Invoke-DurableFixture($Dir,[string]$Name,[scriptblock]$Body){
 if($Name -notmatch '^Local\\SC_X904_QA_FIXTURE_[a-f0-9]{32}$' -or (Split-Path $Dir -Leaf) -notmatch '^sc-x904-coordination-fixture-[a-f0-9]{32}$'){throw 'FIXTURE_ONLY'}
 $m=[Threading.Mutex]::new($false,$Name);$held=$false;$started=$false;$safe=$false
 $marker=Join-Path $Dir 'inflight';$hold=Join-Path $Dir 'quarantine'
 try{
  try{$held=$m.WaitOne(0)}catch [Threading.AbandonedMutexException]{$held=$true;[IO.File]::WriteAllText($hold,'ABANDONED');return 'HOLD'}
  if(-not $held){return 'BUSY'}
  if((Test-Path -LiteralPath $marker) -or (Test-Path -LiteralPath $hold)){return 'HOLD'}
  $fd=[IO.File]::Open($marker,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None);try{$fd.Flush($true);$started=$true}finally{$fd.Dispose()}
  $x=& $Body;if($x -cne 'COMPLETE'){return 'HOLD'}
  $safe=$true;return 'PASS'
 }finally{try{if($started -and $safe){Remove-Item -LiteralPath $marker -Force}}finally{if($held){$m.ReleaseMutex()};$m.Dispose()}}
}
$d=Join-Path ([IO.Path]::GetTempPath()) ('sc-x904-coordination-fixture-'+[guid]::NewGuid().ToString('N'));New-Item -ItemType Directory -Path $d|Out-Null
try{
 $name='Local\SC_X904_QA_FIXTURE_'+[guid]::NewGuid().ToString('N')
 if((Invoke-DurableFixture $d $name {if(-not(Test-Path (Join-Path $d 'inflight'))){throw 'MARKER_NOT_DURABLE'};'COMPLETE'}) -cne 'PASS' -or (Test-Path (Join-Path $d 'inflight'))){throw 'CLEAN_SUCCESS'};$pass++
 if((Invoke-DurableFixture $d $name {'AMBIGUOUS'}) -cne 'HOLD' -or -not(Test-Path (Join-Path $d 'inflight'))){throw 'AMBIGUITY_NOT_DURABLE'};$pass++
 # Re-open new mutex handle and ensure no body/claim occurs.
 if((Invoke-DurableFixture $d $name {throw 'MUST_NOT_RUN'}) -cne 'HOLD'){throw 'REOPEN_NOT_HELD'};$pass++
 # Simulate interrupted process marker retained even when no mutex exists.
 $other='Local\SC_X904_QA_FIXTURE_'+[guid]::NewGuid().ToString('N')
 if((Invoke-DurableFixture $d $other {throw 'MUST_NOT_RUN'}) -cne 'HOLD'){throw 'LOST_MUTEX_HANDLE_BYPASS'};$pass++
 Remove-Item -LiteralPath (Join-Path $d 'inflight') -Force
 try{Invoke-DurableFixture $d $name {throw 'MOCK_CLEANUP_FAILED'};throw 'MUST_THROW'}catch{if($_.Exception.Message -cne 'MOCK_CLEANUP_FAILED'){throw}}
 if((Invoke-DurableFixture $d $name {throw 'MUST_NOT_RUN'}) -cne 'HOLD'){throw 'ERROR_NOT_HELD'};$pass++
 [pscustomobject]@{result='SOURCE_COORDINATION_AST_AND_DURABLE_FIXTURE_PASS';passed=$pass;inertCandidates=6;childSourceChecks=5;actualCommands=0;actualMutexAcquired=$false;actualSourceModified=$false}|ConvertTo-Json -Compress
}finally{Remove-Item -LiteralPath $d -Recurse -Force}
