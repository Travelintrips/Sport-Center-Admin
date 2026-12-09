param([switch]$Run)
$ErrorActionPreference='Stop'
if(-not $Run){Write-Output 'PLAN_ONLY one DEV access snapshot cycle; pass -Run to collect and publish';exit 0}
$dev='C:\SportCenter-X904-Gateway\dev\access-snapshot'
if([IO.Path]::GetFullPath($PSScriptRoot) -ne $dev){throw 'DEV_INSTALL_PATH_REQUIRED'}
$ps='C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
$mutex=New-Object System.Threading.Mutex($false,'Global\X904_DEV_ACCESS_SNAPSHOT_CYCLE')
$owned=$false
function Stop-OwnedProcessTree([System.Diagnostics.Process]$root){
  $all=@(Get-CimInstance Win32_Process)
  $ids=New-Object 'System.Collections.Generic.HashSet[int]'
  [void]$ids.Add($root.Id)
  do {
    $added=$false
    foreach($entry in $all){
      if($ids.Contains([int]$entry.ParentProcessId) -and $ids.Add([int]$entry.ProcessId)){$added=$true}
    }
  }while($added)
  $owned=@($all|Where-Object{$ids.Contains([int]$_.ProcessId)})
  $oldPreference=$ErrorActionPreference
  try{
    $ErrorActionPreference='Continue'
    & "$env:SystemRoot\System32\taskkill.exe" /PID $root.Id /T /F 2>$null | Out-Null
    foreach($entry in $owned){
      $live=Get-CimInstance Win32_Process -Filter ("ProcessId="+$entry.ProcessId) -ErrorAction SilentlyContinue
      if($null -ne $live -and $live.CreationDate -eq $entry.CreationDate){
        & "$env:SystemRoot\System32\taskkill.exe" /PID $entry.ProcessId /T /F 2>$null | Out-Null
      }
    }
  }finally{$ErrorActionPreference=$oldPreference}
  foreach($entry in $owned){
    $live=Get-CimInstance Win32_Process -Filter ("ProcessId="+$entry.ProcessId) -ErrorAction SilentlyContinue
    if($null -ne $live -and $live.CreationDate -eq $entry.CreationDate){throw 'CHILD_TERMINATION_FAILED'}
  }
}
function Invoke-Bounded([string]$scriptName,[string]$flag,[int]$timeoutMs){
  $stdout=Join-Path $dev ('logs\'+$scriptName+'.stdout.log')
  $stderr=Join-Path $dev ('logs\'+$scriptName+'.stderr.log')
  $scriptPath=Join-Path $dev $scriptName
  $p=Start-Process -FilePath $ps -ArgumentList @('-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',$scriptPath,$flag) -RedirectStandardOutput $stdout -RedirectStandardError $stderr -PassThru -WindowStyle Hidden
  [void]$p.Handle
  if(-not $p.WaitForExit($timeoutMs)){
    Stop-OwnedProcessTree $p
    throw 'CHILD_TIMEOUT'
  }
  $p.WaitForExit()
  if($p.ExitCode -ne 0){throw 'CHILD_FAILED'}
  return (Get-Content -LiteralPath $stdout -Raw)
}
try {
  try{$owned=$mutex.WaitOne(0)} catch [System.Threading.AbandonedMutexException]{$owned=$true}
  if(-not $owned){throw 'DEV_CYCLE_BUSY'}
  $start=[datetime]::UtcNow
  $read=Invoke-Bounded 'collect.ps1' '-Collect' 90000
  if($read -notmatch 'SNAPSHOT_SDK_READ_PASS count=(\d+)'){throw 'COLLECT_RECEIPT_MISSING'}
  $count=[int]$Matches[1]
  $pending=Get-Item -LiteralPath (Join-Path $dev 'logs\pending.json')
  if($pending.LastWriteTimeUtc -lt $start){throw 'SNAPSHOT_NOT_FRESH'}
  $published=Invoke-Bounded 'publish.ps1' '-Publish' 45000
  if($published -notmatch 'SNAPSHOT_PUBLISHED id=(\d+) count=(\d+)'){throw 'PUBLISH_RECEIPT_MISSING'}
  $id=[long]$Matches[1]
  if([int]$Matches[2] -ne $count){throw 'PUBLISH_COUNT_MISMATCH'}
  Write-Output "DEV_SNAPSHOT_CYCLE_PASS snapshot_id=$id count=$count"
}catch{
  $code=$_.Exception.Message;if($code -notmatch '^[A-Z_]+$'){$code='CYCLE_EXCEPTION'}
  Write-Output ('FAILED='+$code);exit 1
}finally{if($owned){$mutex.ReleaseMutex()};$mutex.Dispose()}
