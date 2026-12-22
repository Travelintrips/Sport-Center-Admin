# Fixture-only bridge, exact existing source body. No worker/SDK/network/DB.
$ErrorActionPreference='Stop'
$inputFixture=[Console]::In.ReadToEnd()|ConvertFrom-Json
if($inputFixture.mode -cne 'FIXTURE_ONLY' -or $inputFixture.dispatchAuthorized -ne $false -or $inputFixture.serial -cne 'TDBD234200545' -or $inputFixture.commandId -notmatch '^[0-9a-f-]{36}$' -or $inputFixture.leaseId -notmatch '^[0-9a-f-]{36}$' -or $inputFixture.commandId -eq $inputFixture.leaseId){throw 'FIXTURE_REQUEST'}
if($inputFixture.action -notin @('ACTIVATE_USER','SUSPEND_USER') -or $inputFixture.before -ne $(if($inputFixture.action -eq 'ACTIVATE_USER'){2}else{1}) -or $inputFixture.after -ne (3-$inputFixture.before)){throw 'FIXTURE_TRANSITION'}
. (Join-Path $PSScriptRoot 'qaSharedMutexWindowsCoordinator.fixture.ps1')
. (Join-Path $PSScriptRoot 'qaExistingGroupRefactor.fixture.ps1') -LibraryOnly
. (Join-Path $PSScriptRoot 'qaExistingClaimAckRefactor.fixture.ps1') -LibraryOnly
$coordinator=New-X904FixtureCoordinator -Name ('Local\SC_X904_QA_FIXTURE_'+[guid]::NewGuid().ToString('N'))
$mock=[X904MockOnlySdk]::new();$mock.Group=[int]$inputFixture.before
$st=New-State;$j=New-FixtureJob $inputFixture.action
$j.commandId=$inputFixture.commandId;$j.leaseToken=$inputFixture.leaseId
$cfg=New-Settings $inputFixture.action;$cfg.command.commandId=$j.commandId;$cfg.command.leaseToken=$j.leaseToken
$holder=@{}
try{
 $outcome=Invoke-X904FixturePath -State $coordinator -Route 'user-command-executor' -Claim {if(-not $coordinator.Owned){throw 'FIXTURE_LOCK_REQUIRED'};'GROUP'} -GroupBody {
  $ack=Invoke-WorkerMock $st $j {
    if(-not $coordinator.Owned -or $st.Claims -ne 1){throw 'FIXTURE_CLAIM_REQUIRED'}
    $holder.result=Run-Case $cfg $mock (New-Proof) $coordinator.Owned
    $holder.result
  }
  if($ack -cne 'MOCK_ACK_SUCCESS'){throw 'LEGACY_ACK_PROJECTION_REJECTED'}
 }
 if($outcome -cne 'FIXTURE_COORDINATED' -or $mock.Writes -ne 1 -or $mock.Connected -or -not $mock.Disconnected -or $st.Completed -ne 1 -or $mock.Group -ne $inputFixture.after){throw 'FIXTURE_COMPLETION_REQUIRED'}
 [pscustomobject]@{mode='FIXTURE_ONLY';commandId=$j.commandId;leaseId=$j.leaseToken;sourceHash='5804c5b7d92c2d7c009b2b15ed028acaf9d3062d2735e9f9ee9953d2b7b947c0';legacyProjection='MOCK_ACK_SUCCESS';mockPersistedState='completed';mockGroup=$mock.Group;mockWrites=$mock.Writes;result=$holder.result;actualCommands=0}|ConvertTo-Json -Depth 8 -Compress
}finally{if($coordinator.Owned){$coordinator.Mutex.ReleaseMutex()};$coordinator.Mutex.Dispose()}
