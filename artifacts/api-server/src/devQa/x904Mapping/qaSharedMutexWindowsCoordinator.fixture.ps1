# Source-only Windows coordination component. Only fixture names allowed.
# No SDK, production mutex, command/DB credentials or operational process.
function New-X904FixtureCoordinator {
 param([Parameter(Mandatory=$true)][string]$Name)
 if($Name -notmatch '^Local\\SC_X904_QA_FIXTURE_[a-f0-9]{32}$'){throw 'FIXTURE_MUTEX_NAME'}
 $mutex=[System.Threading.Mutex]::new($false,$Name)
 $state=[pscustomobject]@{Halt=$false;Owned=$false;Mutex=$mutex;Trace=(New-Object System.Collections.Generic.List[string])}
 return $state
}
function Invoke-X904FixturePath {
 param($State,[string]$Route,[scriptblock]$Body,[scriptblock]$Claim,[scriptblock]$GroupBody)
 if($Route -notin @('gateway-attendance','heartbeat','prod-sync-chain','snapshot-readonly','user-command-executor','qa')){throw 'UNREGISTERED_OR_NESTED_PATH'}
 if($State.Halt){throw 'AMBIGUOUS_HOLD'}
 if($State.Owned){throw 'REENTRANT_PATH_FORBIDDEN'}
 try{$State.Owned=$State.Mutex.WaitOne(0)}
 catch [System.Threading.AbandonedMutexException]{$State.Owned=$true;$State.Halt=$true;$State.Trace.Add("ABANDONED_HOLD:$Route");$State.Mutex.ReleaseMutex();$State.Owned=$false;return 'HOLD'}
 if(-not $State.Owned){$State.Trace.Add("BUSY_NO_IO:$Route");return 'BUSY'}
 $State.Trace.Add("LOCK_ACQUIRED:$Route")
 try{
  if($Route -eq 'user-command-executor'){
   if($null -eq $Claim){throw 'CLAIM_REQUIRED'}
   $State.Trace.Add("CLAIM_AFTER_LOCK:$Route")
   $job=& $Claim
   if($null -eq $job){return 'NO_JOB'}
   if($job -eq 'GROUP'){
    if($null -eq $GroupBody){throw 'GROUP_BODY_REQUIRED'}
    $State.Trace.Add("GROUP_IN_PROCESS:$Route")
    & $GroupBody | Out-Null
   }elseif($job -eq 'USER'){
    if($null -eq $Body){throw 'USER_BODY_REQUIRED'}
    & $Body | Out-Null
   }else{throw 'UNKNOWN_JOB'}
  }else{if($null -eq $Body){throw 'BODY_REQUIRED'};& $Body|Out-Null}
  return 'FIXTURE_COORDINATED'
 }catch{$State.Halt=$true;$State.Trace.Add("ERROR_HOLD:$Route");throw}
 finally{$State.Mutex.ReleaseMutex();$State.Owned=$false;$State.Trace.Add("LOCK_RELEASED:$Route")}
}
