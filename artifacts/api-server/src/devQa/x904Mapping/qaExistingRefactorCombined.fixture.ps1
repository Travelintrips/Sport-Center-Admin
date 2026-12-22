# Fixture-only integrated coordinator + actual-source mock group body +
# actual-source worker ACK projection. Dot-source only the mock candidates.
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'qaSharedMutexWindowsCoordinator.fixture.ps1')
. (Join-Path $PSScriptRoot 'qaExistingGroupRefactor.fixture.ps1') -LibraryOnly
. (Join-Path $PSScriptRoot 'qaExistingClaimAckRefactor.fixture.ps1') -LibraryOnly
$s=New-X904FixtureCoordinator -Name ('Local\SC_X904_QA_FIXTURE_'+[guid]::NewGuid().ToString('N'))
$pass=0;$transitions=0
try{
 foreach($flow in @('ADMIN_PIN','LAPANGAN_PIN','MANDIRI_PIN','ADMIN_VIS','LAPANGAN_VIS','MANDIRI_VIS')){
  $mock=[X904MockOnlySdk]::new()
  $st=New-State
  foreach($action in @('ACTIVATE_USER','SUSPEND_USER')){
   $j=New-FixtureJob $action
   $cfg=New-Settings $action
   $cfg.command.commandId=$j.commandId;$cfg.command.leaseToken=$j.leaseToken
   $result=Invoke-X904FixturePath -State $s -Route 'user-command-executor' -Claim {if(-not $s.Owned){throw 'CLAIM_LOCK_MISSING'};'GROUP'} -GroupBody {
    $ack=Invoke-WorkerMock $st $j {if(-not $s.Owned -or $st.Claims -lt 1){throw 'EXECUTOR_LOCK_OR_CLAIM_MISSING'};$mock.Cursor=0;Run-Case $cfg $mock (New-Proof) $s.Owned }
    if($ack -ne 'MOCK_ACK_SUCCESS'){throw 'COMBINED_ACK_FAILED'}
   }
   if($result -ne 'FIXTURE_COORDINATED'){throw 'COMBINED_COORDINATION_FAILED'}
   $transitions++
  }
  if($mock.Group -ne 2 -or $mock.Writes -ne 2 -or $mock.Connected -or $st.Completed -ne 2 -or $st.Claims -ne 2){throw 'COMBINED_LIFECYCLE_FAILED'}
  $pass++
 }
 [pscustomobject]@{result='COMBINED_ACTUAL_SOURCE_MOCK_PASS';flows=$pass;simulatedTransitions=$transitions;actualDeviceCommands=0;actualDbClaims=0;actualDbAcks=0;physicalAcceptance=$false}|ConvertTo-Json -Compress
}finally{if($s.Owned){$s.Mutex.ReleaseMutex()};$s.Mutex.Dispose()}
