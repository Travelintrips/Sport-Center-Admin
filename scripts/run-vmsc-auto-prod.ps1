param(
 [string]$GatewayRoot = 'C:\SportCenter-X904-Gateway',
 [switch]$FixtureMode,
 [string]$FixtureNodeExecutable
)
$ErrorActionPreference='Continue'
$productionRoot=[IO.Path]::GetFullPath('C:\SportCenter-X904-Gateway')
$base=[IO.Path]::GetFullPath($GatewayRoot)
if($FixtureMode){
 if($base -ieq $productionRoot){throw 'FIXTURE_ROOT_MUST_BE_SEPARATE'}
 if(!(Test-Path -LiteralPath (Join-Path $base '.x904-vmsc-fixture') -PathType Leaf)){throw 'FIXTURE_MARKER_REQUIRED'}
 if([string]::IsNullOrWhiteSpace($FixtureNodeExecutable) -or !(Test-Path -LiteralPath $FixtureNodeExecutable -PathType Leaf)){throw 'FIXTURE_NODE_EXECUTABLE_REQUIRED'}
 $nodePath=$FixtureNodeExecutable
 $mutexName='Local\X904_VMSC_FIXTURE_'+[guid]::NewGuid().ToString('N')
} else {
 if($base -ine $productionRoot -or ![string]::IsNullOrWhiteSpace($FixtureNodeExecutable)){throw 'PRODUCTION_GATEWAY_ROOT_PINNED'}
 $nodePath='C:\Program Files\nodejs\node.exe'
 $mutexName='Global\X904_VMSC_PRIMARY_SYNC'
}
$log=Join-Path $base 'logs\vmsc-auto-prod.log'
$marker=Join-Path $base 'state\vmsc-auto-prod.json'
$markerHelper=Join-Path $base 'migration\x904-vmsc-marker.mjs'
$resultContract=Join-Path $base 'migration\x904-vmsc-result-contract.psm1'
$created=$false
if($FixtureMode){
 $mutex=New-Object System.Threading.Mutex($false,$mutexName,[ref]$created)
} else {
 $mutexSecurity=New-Object System.Security.AccessControl.MutexSecurity
 $mutexSecurity.AddAccessRule((New-Object System.Security.AccessControl.MutexAccessRule('NT AUTHORITY\SYSTEM',[System.Security.AccessControl.MutexRights]::FullControl,[System.Security.AccessControl.AccessControlType]::Allow)))
 $mutexSecurity.AddAccessRule((New-Object System.Security.AccessControl.MutexAccessRule('BUILTIN\Administrators',[System.Security.AccessControl.MutexRights]::Synchronize,[System.Security.AccessControl.AccessControlType]::Allow)))
 $mutexSecurity.AddAccessRule((New-Object System.Security.AccessControl.MutexAccessRule('BUILTIN\Administrators',[System.Security.AccessControl.MutexRights]::Modify,[System.Security.AccessControl.AccessControlType]::Allow)))
 $mutexSecurity.AddAccessRule((New-Object System.Security.AccessControl.MutexAccessRule('VMSC\Admin',[System.Security.AccessControl.MutexRights]::FullControl,[System.Security.AccessControl.AccessControlType]::Allow)))
 $mutex=New-Object System.Threading.Mutex($false,$mutexName,[ref]$created,$mutexSecurity)
}
$owned=$false
try {
 try {$owned=$mutex.WaitOne(0)} catch [System.Threading.AbandonedMutexException] {$owned=$true}
 if(!$owned){
  try { Add-Content -LiteralPath $log -Value ((Get-Date -Format o)+' SKIPPED_MUTEX another sync owns lock') -ErrorAction Stop } catch {}
  Write-Output 'SKIPPED_MUTEX'
  exit 0
 }
 Import-Module $resultContract -Force -ErrorAction Stop
 $envs=@{}
 Get-Content -LiteralPath (Join-Path $base '.env')|Where-Object {$_ -match '^[A-Z0-9_]+='}|ForEach-Object{$pair=$_.Split('=',2);$envs[$pair[0]]=$pair[1]}
 if($envs['X904_SEND_ENABLED'] -ne 'false'){throw 'SAFETY_FLAG_NOT_FALSE'}
 if($FixtureMode -and $envs['X904_DEVICE_IP'] -notin @('127.0.0.1','::1','localhost')){throw 'FIXTURE_DEVICE_IP_MUST_BE_LOOPBACK'}
 $key=[IO.File]::ReadAllText((Join-Path $base 'migration\vmsc-lan-ingest-user.key'))
 $markerReadOutput = @(& $nodePath $markerHelper read $marker 2>&1)
 $markerReadExit = $LASTEXITCODE
 $markerReadText = ($markerReadOutput | ForEach-Object { [string]$_ }) -join ([Environment]::NewLine)
 if($markerReadExit -ne 0 -or $markerReadOutput.Count -ne 1){
  $detail=($markerReadText -replace '[\r\n\t]+',' ').Trim()
  if($detail.Length -gt 160){$detail=$detail.Substring(0,160)}
  Add-Content $log ((Get-Date -Format o)+' MARKER_READ_FAILED detail='+($detail -replace '[^A-Za-z0-9_.:-]','?'))
  throw 'MARKER_READ_FAILED'
 }
 try {
  $markerState = $markerReadText | ConvertFrom-Json -ErrorAction Stop
  $markerProperties = @($markerState.PSObject.Properties.Name)
  if($markerProperties -notcontains 'previous' -or $markerProperties -notcontains 'recovered' -or $markerProperties -notcontains 'reason' -or $markerState.recovered -isnot [bool] -or [string]::IsNullOrWhiteSpace([string]$markerState.reason)){throw 'INVALID_MARKER_READ_OUTPUT'}
 } catch {
  Add-Content $log ((Get-Date -Format o)+' MARKER_READ_FAILED detail=INVALID_JSON_OR_SHAPE')
  throw 'MARKER_READ_FAILED'
 }
 $previous = $markerState.previous
 if($markerState.recovered){Add-Content $log ((Get-Date -Format o)+' MARKER_RECOVERED reason='+$markerState.reason)}
 $cfg=@{target='PROD';deviceIp=$envs['X904_DEVICE_IP'];commKey=$envs['X904_DEVICE_COMM_KEY'];endpoint='https://nzdweipzckfszczzqtuw.supabase.co/functions/v1/x904-lan-prod/api';serial='TDBD234200545';ingestKey=$key;previous=$previous}|ConvertTo-Json -Compress
 Push-Location $base
 try {
  $syncResult=$null
  $exitCode=1
  for($attempt=1;$attempt -le 3;$attempt++){
   # Never accept an ACK from an earlier, failed native process.
   $syncResult=$null
   $LASTEXITCODE=0
   # Keep native stderr out of the one-line JSON stdout contract.
   $attemptOutput = @($cfg | & $nodePath 'migration\x904-almano-prod-sync.mjs' --auto --json 2>$null | ForEach-Object { [string]$_ })
   $exitCode=$LASTEXITCODE
   if($attemptOutput.Count -eq 1){
    try {
     $syncResult=ConvertFrom-X904VmscSyncResult -Json ([string]$attemptOutput[0])
    } catch {
     $syncResult=$null
    }
   }
   if($exitCode -eq 0 -and $null -ne $syncResult -and $syncResult.status -ne 'ERROR'){break}
   $failureCode=if($null -ne $syncResult -and $syncResult.status -eq 'ERROR'){$syncResult.code}else{'INVALID_STRUCTURED_RESULT'}
   Add-Content $log ((Get-Date -Format o)+' DEVICE_RETRY attempt='+$attempt+' code='+$failureCode)
   if($attempt -lt 3 -and !$FixtureMode){Start-Sleep -Seconds 8}
  }
  if($null -eq $syncResult){throw 'SYNC_RESULT_INVALID'}
  if($exitCode -ne 0 -or $syncResult.status -eq 'ERROR'){throw 'SYNC_FAILED'}
  $u=[long]$syncResult.deviceUserCount
  $n=[long]$syncResult.deviceLogCount
  if($previous -and $n -lt $previous.logs){throw 'DEVICE_LOG_COUNT_DECREASED'}
  if($syncResult.status -eq 'UP_TO_DATE'){
   Add-Content $log ((Get-Date -Format o)+' UP_TO_DATE users='+$u+' logs='+$n)
   exit 0
  }
  if($syncResult.status -ne 'ACKED'){throw 'SYNC_RESULT_STATUS_INVALID'}
  $markerJson = @{users=$u;logs=$n;last_ack_utc=[DateTimeOffset]::UtcNow.ToString('o')}|ConvertTo-Json -Compress
  $markerWriteOutput = @($markerJson | & $nodePath $markerHelper write $marker 2>&1)
  $markerWriteExit = $LASTEXITCODE
  $markerWriteText = ($markerWriteOutput | ForEach-Object { [string]$_ }) -join ''
  if($markerWriteExit -ne 0 -or $markerWriteOutput.Count -ne 1 -or $markerWriteText.Trim() -cne 'MARKER_WRITE_OK'){
   $detail=($markerWriteText -replace '[\r\n\t]+',' ').Trim()
   if($detail.Length -gt 160){$detail=$detail.Substring(0,160)}
   Add-Content $log ((Get-Date -Format o)+' MARKER_WRITE_FAILED detail='+($detail -replace '[^A-Za-z0-9_.:-]','?'))
   throw 'MARKER_WRITE_FAILED'
  }
  Add-Content $log ((Get-Date -Format o)+' DURABLE_ACK_PASS users='+$u+' logs='+$n)
 } finally {Pop-Location}
} catch {
 $reason=if($_.Exception.Message -in @('READ_FAILED','ACK_FAILED','SAFETY_FLAG_NOT_FALSE','DEVICE_LOG_COUNT_DECREASED','MARKER_READ_FAILED','MARKER_WRITE_FAILED','SYNC_RESULT_INVALID','SYNC_FAILED','SYNC_RESULT_STATUS_INVALID','FIXTURE_MARKER_REQUIRED','FIXTURE_ROOT_MUST_BE_SEPARATE','FIXTURE_NODE_EXECUTABLE_REQUIRED','FIXTURE_DEVICE_IP_MUST_BE_LOOPBACK')){$_.Exception.Message}else{'UNCLASSIFIED_FAILURE'}
 Add-Content $log ((Get-Date -Format o)+' FAILED reason='+$reason)
 throw
} finally {if($owned){$mutex.ReleaseMutex()};$mutex.Dispose()}
