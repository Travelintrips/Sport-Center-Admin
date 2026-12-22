# FIXTURE ONLY. Uses only random Local mutex, mock SDK, pinned source extraction.
# No actual scheduled task, physical mutex, SDK, network, DB or ACK writes.
$ErrorActionPreference='Stop'
$in=[Console]::In.ReadToEnd()|ConvertFrom-Json
if($in.mode -cne 'FIXTURE_ONLY' -or $in.actualDispatch -isnot [bool] -or $in.actualDispatch -ne $false -or $in.mutex -cnotmatch '^Local\\SC_X904_QA_FIXTURE_[a-f0-9]{32}$' -or $in.id -cnotmatch '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' -or $in.fence -lt 1 -or $in.digest -cnotmatch '^[a-f0-9]{64}$'){throw 'FIXTURE_SCOPE'}
if($in.route -cnotin @('gateway-attendance','heartbeat','prod-sync-chain','snapshot-readonly','user-command-executor','qa','remote-mediated')){throw 'FIXTURE_ROUTE'}
if($in.route -cin @('remote-mediated','user-command-executor')){
 if($in.mockAction -cnotin @('ACTIVATE_USER','SUSPEND_USER')){throw 'FIXTURE_ACTION'}
}else{if($in.mockAction -cne 'NO_IO'){throw 'FIXTURE_ACTION'}}
if($in.fault -cnotin @('NONE','MOCK_POST_READ_FAIL')){throw 'FIXTURE_FAULT'}
. (Join-Path $PSScriptRoot 'qaSharedMutexWindowsCoordinator.fixture.ps1')
. (Join-Path $PSScriptRoot 'qaExistingGroupRefactor.fixture.ps1') -LibraryOnly
. (Join-Path $PSScriptRoot 'qaExistingClaimAckRefactor.fixture.ps1') -LibraryOnly
$coordinator=New-X904FixtureCoordinator -Name $in.mutex
$mock=[X904MockOnlySdk]::new()
$st=New-State
$outcome='HOLD';$ack='NONE';$holder=@{ack='NONE';bodyCount=0}
try {
 if($in.route -cin @('remote-mediated','user-command-executor')){
  $mock.Group=if($in.mockAction -ceq 'ACTIVATE_USER'){2}else{1}
  if($in.fault -ceq 'MOCK_POST_READ_FAIL'){$mock.PostReadFail=$true}
  $j=New-FixtureJob $in.mockAction;$j.commandId=$in.id
  $cfg=New-Settings $in.mockAction;$cfg.command.commandId=$j.commandId;$cfg.command.leaseToken=$j.leaseToken
  try{
   $outcome=Invoke-X904FixturePath -State $coordinator -Route 'user-command-executor' -Claim {if(-not $coordinator.Owned){throw 'LOCK_REQUIRED'};'GROUP'} -GroupBody {
    $holder.bodyCount++
    $holder.ack=Invoke-WorkerMock $st $j {
      if(-not $coordinator.Owned -or $st.Claims -ne 1){throw 'CLAIM_REQUIRED'}
      Run-Case $cfg $mock (New-Proof) $coordinator.Owned
    } -owned $coordinator.Owned -mutationPossible $true
    if($holder.ack -cne 'MOCK_ACK_SUCCESS' -or $mock.Connected -or -not $mock.Disconnected -or $mock.Writes -ne 1 -or $st.Completed -ne 1){throw 'MOCK_RESULT_HOLD'}
   }
  }catch{$outcome='HOLD'}
 }else{
  $outcome=Invoke-X904FixturePath -State $coordinator -Route $in.route -Body {if(-not $coordinator.Owned){throw 'LOCK_REQUIRED'};$holder.bodyCount++}
 }
 [pscustomobject]@{mode='FIXTURE_ONLY';id=$in.id;fence=$in.fence;digest=$in.digest;route=$in.route;outcome=$outcome;trace=@($coordinator.Trace.ToArray());claims=$st.Claims;mockWrites=$mock.Writes;ackAttempts=$st.AckAttempts;completed=$st.Completed;mockAck=$holder.ack;mockBodyCount=$holder.bodyCount;mockGroup=$mock.Group;mockDisconnected=$mock.Disconnected;actualCommands=0;actualDbWrites=0;actualDispatch=$false}|ConvertTo-Json -Depth 5 -Compress
}finally{if($coordinator.Owned){$coordinator.Mutex.ReleaseMutex()};$coordinator.Mutex.Dispose()}
