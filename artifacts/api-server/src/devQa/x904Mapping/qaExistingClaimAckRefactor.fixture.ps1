# Read exact legacy worker source, extract ACK projection *only*; no original
# script execution, DB claim/ACK, physical API, or operational mutex.
param([switch]$LibraryOnly)
$ErrorActionPreference='Stop'
$p='C:\SportCenter-X904-Gateway\migration\run-x904-user-command-worker.ps1'
$h=(Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant()
if($h -cne 'eb07e26803d75c40cc70ccfd542a32ce27702930dc3899f61ff140cdb0495d35'){throw 'WORKER_SOURCE_DRIFT'}
$l=Get-Content -LiteralPath $p
if($l.Count -ne 93 -or $l[31] -notmatch 'x904_claim_user_command' -or $l[77] -notmatch 'x904_complete_group_command' -or $l[79] -notmatch 'x904_complete_user_command' -or $l[81] -notmatch 'psql'){throw 'WORKER_ANCHOR_DRIFT'}
# Exact existing ACK projection: parse last JSON, validate legacy field ranges,
# produce group/user function signature/argument string. Never execute that SQL.
$code=@(
 'param([string]$id,[string]$lease,[bool]$isGroup,[int]$nodeExit,[string[]]$output)'
 $l[58..80]
 'return [pscustomobject]@{ok=$ok;sql=$ackSql;uid=$uid;before=$before;after=$after;errorCode=$errorCode;groupBefore=$gBefore;groupAfter=$gAfter}'
) -join [Environment]::NewLine
$t=$null;$e=$null;$ast=[Management.Automation.Language.Parser]::ParseInput($code,[ref]$t,[ref]$e)
if($e.Count -ne 0 -or $code -match '\bpsql\b|Invoke-Expression|Start-Process|ComObject|Connect_Net|\$conn\b'){throw 'WORKER_REFACTOR_IO'}
if(@($ast.FindAll({param($n)$n -is [Management.Automation.Language.CommandAst]},$true)|Where-Object {$_.GetCommandName() -notin @('Select-Object','ConvertFrom-Json')}).Count -ne 0){throw 'WORKER_REFACTOR_UNKNOWN_COMMAND'}
$projection=[scriptblock]::Create($code)
$now=[datetime]::SpecifyKind([datetime]'2026-12-22T11:00:00',[DateTimeKind]::Utc)
function New-FixtureJob([string]$action='ACTIVATE_USER'){
 [pscustomobject]@{commandId=[guid]::NewGuid().ToString();leaseToken=[guid]::NewGuid().ToString();deviceSerial='TDBD234200545';commandType=$action;expectedUid=1234;expiresAt=$now.AddSeconds(30)}
}
function New-FixtureResult([int]$before=2,[int]$after=1){
 [pscustomobject]@{readBackConfirmed=$true;deviceUid=1234;beforeCount=2;afterCount=2;beforeGroup=$before;afterGroup=$after;enabledAfter=$true;accessBlockedByGroup=($after -eq 2);errorCode=$null}
}
function New-State { [pscustomobject]@{Claims=0;Projections=0;AckAttempts=0;Completed=0;Hold=$false;Used=@{}} }
function Invoke-WorkerMock($state,$job,$r,[bool]$owned=$true,[bool]$mockAckOk=$true,[bool]$mutationPossible=$false,[int]$exitCode=0){
 if($state.Hold){return 'HOLD'}
 if(-not $owned){return 'BUSY_NO_CLAIM'}
 $state.Claims++
 if($null -eq $job){return 'IDLE'}
 $id=[string]$job.commandId;$lease=[string]$job.leaseToken
 $guidPattern='^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$'
 if($id -notmatch $guidPattern -or $lease -notmatch $guidPattern -or $id -eq $lease -or $job.deviceSerial -ne 'TDBD234200545' -or $job.expiresAt -le $now -or $state.Used.ContainsKey($id) -or $state.Used.ContainsKey($lease)){
  $state.Hold=$true;return 'CLAIM_REJECTED'
 }
 $isGroup=@('SUSPEND_USER','ACTIVATE_USER') -ccontains [string]$job.commandType
 # The only accepted non-group action in this fixture is a synthetic marker.
 if(-not $isGroup -and $job.commandType -cne 'FIXTURE_USER'){ $state.Hold=$true;return 'CLAIM_REJECTED' }
 $state.Used[$id]=$true;$state.Used[$lease]=$true
 if($r -is [scriptblock]){try{$r=& $r}catch{$state.Hold=$true;return 'AMBIGUOUS_HOLD'}}
 $output=if($r -is [string]){@($r)}else{@(($r|ConvertTo-Json -Depth 8 -Compress))}
 $q=& $projection $id $lease $isGroup $exitCode $output
 $state.Projections++
 # QA strict result gate: never turn partial/ambiguous mutation into a
 # completion. Existing legacy parser alone can report ok on malformed fields.
 if($q.ok){
  if($null -eq $r -or $r.readBackConfirmed -isnot [bool] -or $r.deviceUid -isnot [int] -or $r.deviceUid -ne $job.expectedUid -or $r.beforeCount -isnot [int] -or $r.afterCount -isnot [int] -or $r.beforeCount -lt 1 -or $r.beforeCount -gt 10000 -or $r.afterCount -ne $r.beforeCount -or $r.errorCode -ne $null){$state.Hold=$true;return 'ACK_SHAPE_HOLD'}
  if($isGroup){
   $before=if($job.commandType -eq 'ACTIVATE_USER'){2}else{1};$after=3-$before
   if($r.beforeGroup -ne $before -or $r.afterGroup -ne $after -or $r.enabledAfter -ne $true -or $r.accessBlockedByGroup -ne ($after -eq 2)){$state.Hold=$true;return 'ACK_TRANSITION_HOLD'}
  }
 }elseif($mutationPossible -or $r -is [string] -or $null -eq $r){$state.Hold=$true;return 'AMBIGUOUS_HOLD'}
 # Compare the actual projection with expected procedure contract, not execute SQL.
 $success=if($q.ok){'true'}else{'false'}
 $expectedPrefix=if($isGroup){"SELECT sport_center.x904_complete_group_command('$id'::uuid,'$lease'::uuid,$success,"}else{"SELECT sport_center.x904_complete_user_command('$id'::uuid,'$lease'::uuid,$success,"}
 if(-not $q.sql.StartsWith($expectedPrefix)){throw 'LEGACY_PROJECTION_MISMATCH'}
 $state.AckAttempts++
 if(-not $mockAckOk){$state.Hold=$true;return 'ACK_REJECTED_HOLD'}
 $state.Completed++
 return $(if($q.ok){'MOCK_ACK_SUCCESS'}else{'MOCK_ACK_FAILURE'})
}
if($LibraryOnly){return}
$pass=0
$s=New-State;if((Invoke-WorkerMock $s (New-FixtureJob) (New-FixtureResult) $false) -ne 'BUSY_NO_CLAIM' -or $s.Claims -ne 0 -or $s.AckAttempts -ne 0){throw 'BUSY_CLAIM'};$pass++
$s=New-State;if((Invoke-WorkerMock $s $null $null) -ne 'IDLE' -or $s.AckAttempts -ne 0){throw 'IDLE'};$pass++
$s=New-State;if((Invoke-WorkerMock $s (New-FixtureJob) (New-FixtureResult)) -ne 'MOCK_ACK_SUCCESS' -or $s.Completed -ne 1){throw 'GROUP_ACTIVATION'};$pass++
$s=New-State;if((Invoke-WorkerMock $s (New-FixtureJob 'SUSPEND_USER') (New-FixtureResult 1 2)) -ne 'MOCK_ACK_SUCCESS'){throw 'GROUP_SUSPEND'};$pass++
$s=New-State;if((Invoke-WorkerMock $s (New-FixtureJob 'FIXTURE_USER') (New-FixtureResult)) -ne 'MOCK_ACK_SUCCESS'){throw 'USER_CONTRACT'};$pass++
$s=New-State;$j=New-FixtureJob;$r=[pscustomobject]@{readBackConfirmed=$false;errorCode='DEVICE_BUSY'};if((Invoke-WorkerMock $s $j $r $true $true $false 1) -ne 'MOCK_ACK_FAILURE'){throw 'KNOWN_PREWRITE_FAILURE'};$pass++
foreach($k in @('commandId','leaseToken','deviceSerial','expiresAt')){
 $s=New-State;$j=New-FixtureJob;if($k -eq 'expiresAt'){$j.$k=$now.AddSeconds(-1)}else{$j.$k='invalid'}
 if((Invoke-WorkerMock $s $j (New-FixtureResult)) -ne 'CLAIM_REJECTED' -or $s.AckAttempts -ne 0){throw 'INVALID_CLAIM'};$pass++
}
$s=New-State;$j=New-FixtureJob;Invoke-WorkerMock $s $j (New-FixtureResult)|Out-Null;if((Invoke-WorkerMock $s $j (New-FixtureResult)) -ne 'CLAIM_REJECTED' -or $s.AckAttempts -ne 1){throw 'REPLAY'};$pass++
foreach($k in @('deviceUid','beforeCount','afterCount','errorCode','readBackConfirmed')){
 $s=New-State;$r=New-FixtureResult
 if($k -eq 'readBackConfirmed'){$r.$k='true'}elseif($k -eq 'errorCode'){$r.$k='WRONG'}elseif($k -eq 'beforeCount'){$r.$k=0}else{$r.$k=999}
 if((Invoke-WorkerMock $s (New-FixtureJob) $r) -ne 'ACK_SHAPE_HOLD' -or $s.AckAttempts -ne 0){throw 'ACK_SHAPE'};$pass++
}
foreach($k in @('beforeGroup','afterGroup','enabledAfter','accessBlockedByGroup')){
 $s=New-State;$r=New-FixtureResult
 if($k -eq 'beforeGroup'){$r.$k=1}elseif($k -eq 'afterGroup'){$r.$k=2}else{$r.$k=-not $r.$k}
 if((Invoke-WorkerMock $s (New-FixtureJob) $r) -ne 'ACK_TRANSITION_HOLD' -or $s.AckAttempts -ne 0){throw 'ACK_TRANSITION'};$pass++
}
$s=New-State;if((Invoke-WorkerMock $s (New-FixtureJob) 'invalid json') -ne 'AMBIGUOUS_HOLD' -or $s.AckAttempts -ne 0){throw 'MALFORMED'};$pass++
$s=New-State;$r=[pscustomobject]@{readBackConfirmed=$false;errorCode='GROUP_READBACK_MISMATCH'};if((Invoke-WorkerMock $s (New-FixtureJob) $r $true $true $true 1) -ne 'AMBIGUOUS_HOLD' -or $s.AckAttempts -ne 0){throw 'POSSIBLE_MUTATION'};$pass++
$s=New-State;$j=New-FixtureJob;if((Invoke-WorkerMock $s $j (New-FixtureResult) $true $false) -ne 'ACK_REJECTED_HOLD' -or (Invoke-WorkerMock $s $j (New-FixtureResult)) -ne 'HOLD' -or $s.AckAttempts -ne 1){throw 'ACK_RETRY'};$pass++
[pscustomobject]@{result='ACTUAL_WORKER_ACK_PROJECTION_MOCK_PASS';sourceHash=$h;candidateAstErrors=0;passed=$pass;actualDbClaims=0;actualDbAcks=0;actualDeviceCommands=0;physicalAcceptance=$false;sourceFileModified=$false}|ConvertTo-Json -Compress
