$ErrorActionPreference='Continue'
$base='C:\SportCenter-X904-Gateway'
$log=Join-Path $base 'logs\vmsc-auto-prod.log'
$marker=Join-Path $base 'state\vmsc-auto-prod.json'
$markerHelper=Join-Path $base 'migration\x904-vmsc-marker.mjs'
$mutexName='Global\X904_VMSC_PRIMARY_SYNC'
$mutexSecurity=New-Object System.Security.AccessControl.MutexSecurity
$mutexSecurity.AddAccessRule((New-Object System.Security.AccessControl.MutexAccessRule('NT AUTHORITY\SYSTEM',[System.Security.AccessControl.MutexRights]::FullControl,[System.Security.AccessControl.AccessControlType]::Allow)))
$mutexSecurity.AddAccessRule((New-Object System.Security.AccessControl.MutexAccessRule('BUILTIN\Administrators',[System.Security.AccessControl.MutexRights]::Synchronize,[System.Security.AccessControl.AccessControlType]::Allow)))
$mutexSecurity.AddAccessRule((New-Object System.Security.AccessControl.MutexAccessRule('BUILTIN\Administrators',[System.Security.AccessControl.MutexRights]::Modify,[System.Security.AccessControl.AccessControlType]::Allow)))
$mutexSecurity.AddAccessRule((New-Object System.Security.AccessControl.MutexAccessRule('VMSC\Admin',[System.Security.AccessControl.MutexRights]::FullControl,[System.Security.AccessControl.AccessControlType]::Allow)))
$created=$false
$mutex=New-Object System.Threading.Mutex($false,$mutexName,[ref]$created,$mutexSecurity)
$owned=$false
try {
 try {$owned=$mutex.WaitOne(0)} catch [System.Threading.AbandonedMutexException] {$owned=$true}
 if(!$owned){exit 0}
 $envs=@{}
 Get-Content (Join-Path $base '.env')|Where-Object {$_ -match '^[A-Z0-9_]+='}|ForEach-Object{$pair=$_.Split('=',2);$envs[$pair[0]]=$pair[1]}
 if($envs['X904_SEND_ENABLED'] -ne 'false'){throw 'SAFETY_FLAG_NOT_FALSE'}
 $key=[IO.File]::ReadAllText((Join-Path $base 'migration\vmsc-lan-ingest-user.key'))
 $markerStateRaw = & 'C:\Program Files\nodejs\node.exe' $markerHelper read $marker
 if($LASTEXITCODE -ne 0){throw 'MARKER_READ_FAILED'}
 $markerState = $markerStateRaw | ConvertFrom-Json -ErrorAction Stop
 $previous = $markerState.previous
 if($markerState.recovered){Add-Content $log ((Get-Date -Format o)+' MARKER_RECOVERED reason='+$markerState.reason)}
 $cfg=@{target='PROD';deviceIp=$envs['X904_DEVICE_IP'];commKey=$envs['X904_DEVICE_COMM_KEY'];endpoint='https://nzdweipzckfszczzqtuw.supabase.co/functions/v1/x904-lan-prod/api';serial='TDBD234200545';ingestKey=$key;previous=$previous}|ConvertTo-Json -Compress
 Push-Location $base
 try {
 $tmp=Join-Path $base 'logs\vmsc-auto-check.tmp'
 for($attempt=1;$attempt -le 3;$attempt++){
  $cfg | & 'C:\Program Files\nodejs\node.exe' 'migration\x904-almano-prod-sync.mjs' --auto *> $tmp
  if($LASTEXITCODE -eq 0){break}
  if($attempt -lt 3){Start-Sleep -Seconds 8}
 }
 $exitCode=$LASTEXITCODE
 $raw=Get-Content $tmp -Raw
 Remove-Item $tmp -Force
 if($exitCode -ne 0 -or $raw -notmatch 'read_authenticated=true'){throw 'READ_FAILED'}
 $u=[int]([regex]::Match($raw,'device_user_count=(\d+)').Groups[1].Value)
 $n=[int]([regex]::Match($raw,'device_log_count=(\d+)').Groups[1].Value)
 if($previous -and $n -lt $previous.logs){throw 'DEVICE_LOG_COUNT_DECREASED'}
 if($raw -match 'up_to_date=true'){Add-Content $log ((Get-Date -Format o)+' UP_TO_DATE logs='+$n);exit 0}
 if($raw -notmatch 'durable_database_ack=true' -or $raw -notmatch ('stored_users='+$u) -or $raw -notmatch ('stored_logs='+$n)){throw 'ACK_FAILED'}
 $markerJson = @{users=$u;logs=$n;last_ack_utc=[DateTimeOffset]::UtcNow.ToString('o')}|ConvertTo-Json -Compress
 $markerJson | & 'C:\Program Files\nodejs\node.exe' $markerHelper write $marker
 if($LASTEXITCODE -ne 0){throw 'MARKER_WRITE_FAILED'}
 Add-Content $log ((Get-Date -Format o)+' DURABLE_ACK_PASS users='+$u+' logs='+$n)
 } finally {Pop-Location}
} catch {
 $reason=if($_.Exception.Message -in @('READ_FAILED','ACK_FAILED','SAFETY_FLAG_NOT_FALSE','DEVICE_LOG_COUNT_DECREASED','MARKER_READ_FAILED','MARKER_WRITE_FAILED')){$_.Exception.Message}else{'UNCLASSIFIED_FAILURE'}
 Add-Content $log ((Get-Date -Format o)+' FAILED reason='+$reason)
 throw
} finally {if($owned){$mutex.ReleaseMutex()};$mutex.Dispose()}
