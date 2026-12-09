param([switch]$Collect)
$ErrorActionPreference='Stop'
if(-not $Collect){Write-Output 'PLAN_ONLY DEV access snapshot collector; pass -Collect to read the device';exit 0}
$base='C:\SportCenter-X904-Gateway'
$dev=Join-Path $base 'dev\access-snapshot'
if([IO.Path]::GetFullPath($PSScriptRoot) -ne $dev){throw 'DEV_INSTALL_PATH_REQUIRED'}
if(-not(Test-Path (Join-Path $dev 'logs'))){throw 'DEV_LOG_DIRECTORY_REQUIRED'}
$mutex=New-Object System.Threading.Mutex($false,'Global\X904_VMSC_PRIMARY_SYNC')
$owned=$false;$zk=$null;$connected=$false;$cfg=@{}
try {
  try {$owned=$mutex.WaitOne(15000)} catch [System.Threading.AbandonedMutexException] {$owned=$true}
  if(-not $owned){throw 'DEVICE_BUSY'}
  Get-Content (Join-Path $base '.env')|Where-Object{$_ -match '^[A-Z0-9_]+='}|ForEach-Object{$p=$_.Split('=',2);$cfg[$p[0]]=$p[1]}
  if($cfg['X904_DEVICE_IP'] -ne '192.168.100.185' -or $cfg['X904_SEND_ENABLED'] -ne 'false'){throw 'SAFETY_CONFIG_MISMATCH'}
  $key=[uint32]::Parse($cfg['X904_DEVICE_COMM_KEY'])
  $zk=New-Object -ComObject zkemkeeper.ZKEM.1
  $zk.PullMode=1
  $zk.SetCommPassword([BitConverter]::ToInt32([BitConverter]::GetBytes($key),0))|Out-Null
  $cfg['X904_DEVICE_COMM_KEY']=$null;$key=0
  $connected=[bool]$zk.Connect_Net('192.168.100.185',4370)
  if(-not $connected){throw 'CONNECT_FAILED'}
  $serial=''
  if(-not $zk.GetSerialNumber(1,[ref]$serial) -or $serial -ne 'TDBD234200545'){throw 'SERIAL_MISMATCH'}
  $observedAt=[datetime]::UtcNow.ToString('o')
  [int]$machineCountBefore=0
  if(-not $zk.GetDeviceStatus(1,2,[ref]$machineCountBefore) -or $machineCountBefore -lt 1 -or $machineCountBefore -gt 2000){throw 'MACHINE_COUNT_READ_FAILED'}
  if(-not $zk.ReadAllUserID(1)){throw 'READ_FAILED'}
  $users=New-Object 'System.Collections.Generic.List[object]'
  $pin='';$name='';$pw='';$priv=0;$enabled=$false
  while($zk.SSR_GetAllUserInfo(1,[ref]$pin,[ref]$name,[ref]$pw,[ref]$priv,[ref]$enabled)){
    $pw=''
    $group=0;$groupReadOk=$false
    for($attempt=1;$attempt -le 3;$attempt++){
      $group=0;$groupReadOk=[bool]$zk.GetUserGroup(1,[int]$pin,[ref]$group)
      if($groupReadOk){break}
      if($attempt -lt 3){Start-Sleep -Milliseconds 200}
    }
    if(-not $groupReadOk){throw 'GROUP_READ_FAILED'}
    if($pin -notmatch '^[0-9]{1,8}$' -or $name -notmatch '^[A-Za-z0-9 ._-]{0,24}$' -or $priv -lt 0 -or $priv -gt 15 -or $group -lt 0 -or $group -gt 99){throw 'INVALID_ACCESS_FIELD'}
    $users.Add(@{pin=[string]$pin;name=[string]$name;role=[int]$priv;group=[int]$group;enabled=[bool]$enabled})
  }
  [int]$machineCountAfter=0
  if(-not $zk.GetDeviceStatus(1,2,[ref]$machineCountAfter)){throw 'MACHINE_COUNT_READ_FAILED'}
  if($users.Count -ne $machineCountBefore -or $users.Count -ne $machineCountAfter){throw 'INCOMPLETE_OR_CHANGED_CENSUS'}
  $data=@($users.ToArray());$seen=@{}
  foreach($entry in $data){$p=[string]$entry['pin'];if($seen.ContainsKey($p)){throw 'DUPLICATE_PIN'};$seen[$p]=$true}
  $envelope=@{formatVersion=1;targetProject='xssrfshdrtdfupgqwfdw';deviceSerial=$serial;observedAt=$observedAt;completedAt=[datetime]::UtcNow.ToString('o');count=$users.Count;machineCountBefore=$machineCountBefore;machineCountAfter=$machineCountAfter;users=$data}
  $out=Join-Path $dev 'logs\pending.json'
  [IO.File]::WriteAllText(($out+'.next'),(ConvertTo-Json -InputObject $envelope -Compress -Depth 6),(New-Object Text.UTF8Encoding($false)))
  Move-Item -LiteralPath ($out+'.next') -Destination $out -Force
  Write-Output ('SNAPSHOT_SDK_READ_PASS count='+$users.Count)
}catch{
  $reason=$_.Exception.Message;if($reason -notmatch '^[A-Z_]+$'){$reason='COLLECTOR_EXCEPTION'}
  Write-Output ('FAILED='+$reason);exit 1
}finally{
  $cfg.Clear();$pw=''
  if($connected){try{$zk.Disconnect()|Out-Null}catch{}}
  if($null -ne $zk){try{[void][Runtime.InteropServices.Marshal]::ReleaseComObject($zk)}catch{}}
  if($owned){$mutex.ReleaseMutex()}
  $mutex.Dispose()
}
