# Isolated OS synchronization fixture; NEVER opens operational mutex/device.
$ErrorActionPreference='Stop'
$name='Local\SC_X904_QA_FIXTURE_'+[guid]::NewGuid().ToString('N')
if($name -notmatch '^Local\\SC_X904_QA_FIXTURE_[a-f0-9]{32}$'){throw 'FIXTURE_NAME'}
$m=[System.Threading.Mutex]::new($false,$name)
$owned=$false
function Invoke-Child([string]$n,[string]$mode){
 if($n -notmatch '^Local\\SC_X904_QA_FIXTURE_[a-f0-9]{32}$' -or $mode -notin @('try','abandon')){throw 'FIXTURE_ARGUMENT'}
 $script=@'
 $ErrorActionPreference='Stop'
 $x=[System.Threading.Mutex]::new($false,'__NAME__')
 $got=$false
 try{
   $got=$x.WaitOne(0)
   if(-not $got){[Console]::WriteLine('BUSY');exit 0}
   if('__MODE__' -eq 'abandon'){[Console]::WriteLine('ABANDON');[Environment]::Exit(0)}
   [Console]::WriteLine('ACQUIRED')
 }finally{if($got){$x.ReleaseMutex()};$x.Dispose()}
'@
 $script=$script.Replace('__NAME__',$n).Replace('__MODE__',$mode)
 $encoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
 $psi=[Diagnostics.ProcessStartInfo]::new()
 $psi.FileName=Join-Path $PSHOME 'powershell.exe'
 $psi.Arguments="-NoProfile -NonInteractive -EncodedCommand $encoded"
 $psi.UseShellExecute=$false;$psi.RedirectStandardOutput=$true;$psi.RedirectStandardError=$true;$psi.CreateNoWindow=$true
 $p=[Diagnostics.Process]::Start($psi)
 try{if(-not $p.WaitForExit(10000)){try{$p.Kill()}catch{};throw 'FIXTURE_CHILD_TIMEOUT'};$out=$p.StandardOutput.ReadToEnd().Trim();if($p.ExitCode -ne 0){throw 'FIXTURE_CHILD_FAILED'};return $out}
 finally{$p.Dispose()}
}
try{
 $owned=$m.WaitOne(0);if(-not $owned){throw 'FIXTURE_ACQUIRE'}
 if((Invoke-Child $name 'try') -ne 'BUSY'){throw 'COMPETITOR_NOT_REJECTED'}
 $m.ReleaseMutex();$owned=$false
 if((Invoke-Child $name 'try') -ne 'ACQUIRED'){throw 'RELEASE_NOT_CONFIRMED'}
 if((Invoke-Child $name 'abandon') -ne 'ABANDON'){throw 'ABANDON_NOT_CREATED'}
 $abandoned=$false
 try{$owned=$m.WaitOne(0)}catch [System.Threading.AbandonedMutexException]{$owned=$true;$abandoned=$true}
 if(-not $abandoned){throw 'ABANDON_NOT_DETECTED'}
 $m.ReleaseMutex();$owned=$false
 [pscustomobject]@{result='WINDOWS_ISOLATED_MUTEX_PASS';competingProcessRejected=$true;releaseConfirmed=$true;abandonedDetected=$true;usedOperationalMutex=$false;deviceCommands=0}|ConvertTo-Json -Compress
}finally{if($owned){$m.ReleaseMutex()};$m.Dispose()}
