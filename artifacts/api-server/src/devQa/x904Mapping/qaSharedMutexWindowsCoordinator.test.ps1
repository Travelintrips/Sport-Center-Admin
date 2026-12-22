$ErrorActionPreference='Stop'
# Dot-source only the fixture coordinator; real source/SDK is never loaded.
. (Join-Path $PSScriptRoot 'qaSharedMutexWindowsCoordinator.fixture.ps1')
$name='Local\SC_X904_QA_FIXTURE_'+[guid]::NewGuid().ToString('N')
$s=New-X904FixtureCoordinator -Name $name
$pass=0
try{
 foreach($path in @('gateway-attendance','heartbeat','prod-sync-chain','snapshot-readonly','qa')){
  $r=Invoke-X904FixturePath -State $s -Route $path -Body {if(-not $s.Owned){throw 'BODY_WITHOUT_LOCK'}}
  if($r -ne 'FIXTURE_COORDINATED'){throw 'PATH_FAILED'};$pass++
 }
 foreach($kind in @('GROUP','USER')){
  $r=Invoke-X904FixturePath -State $s -Route 'user-command-executor' -Claim {if(-not $s.Owned){throw 'CLAIM_WITHOUT_LOCK'};$kind} -GroupBody {if(-not $s.Owned){throw 'GROUP_WITHOUT_LOCK'}} -Body {if(-not $s.Owned){throw 'USER_WITHOUT_LOCK'}}
  if($r -ne 'FIXTURE_COORDINATED'){throw 'WORKER_FAILED'};$pass++
 }
 $n=0;try{Invoke-X904FixturePath -State $s -Route 'group-executor' -Body {$n++}|Out-Null}catch{if($_.Exception.Message -ne 'UNREGISTERED_OR_NESTED_PATH'){throw};$pass++};if($n -ne 0){throw 'NESTED_RAN'}
 try{New-X904FixtureCoordinator -Name 'Global\X904_VMSC_PRIMARY_SYNC'|Out-Null;throw 'PROD_NAME_ALLOWED'}catch{if($_.Exception.Message -ne 'FIXTURE_MUTEX_NAME'){throw};$pass++}
 try{Invoke-X904FixturePath -State $s -Route 'qa' -Body {throw 'AMBIGUOUS_FIXTURE'}|Out-Null}catch{if($_.Exception.Message -ne 'AMBIGUOUS_FIXTURE'){throw};$pass++}
 if(-not $s.Halt -or $s.Owned){throw 'HOLD_OR_RELEASE_FAILED'}
 try{Invoke-X904FixturePath -State $s -Route 'qa' -Body {throw 'MUST_NOT_RUN'}|Out-Null}catch{if($_.Exception.Message -ne 'AMBIGUOUS_HOLD'){throw};$pass++}
 [pscustomobject]@{result='WINDOWS_COORDINATOR_FIXTURE_PASS';passed=$pass;physicalAcceptance=$false;actualCommands=0}|ConvertTo-Json -Compress
}finally{if($s.Owned){$s.Mutex.ReleaseMutex()};$s.Mutex.Dispose()}
