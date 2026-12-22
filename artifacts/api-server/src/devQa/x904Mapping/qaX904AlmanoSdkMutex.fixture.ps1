# Synthetic mutex-only body. Does not load or execute any connector source.
$ErrorActionPreference='Stop'
$x=[Console]::In.ReadToEnd()|ConvertFrom-Json
if($x.actualDispatch -isnot [bool] -or $x.actualDispatch -ne $false -or $x.sourceId -cnotmatch '^SDK-[1-5]$' -or $x.sourceHash -cnotmatch '^[a-f0-9]{64}$' -or $x.id -cnotmatch '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' -or $x.fence -lt 1 -or $x.digest -cnotmatch '^[a-f0-9]{64}$' -or $x.mutex -cnotmatch '^Local\\SC_X904_QA_FIXTURE_[a-f0-9]{32}$'){throw 'FIXTURE_SCOPE'}
. (Join-Path $PSScriptRoot 'qaSharedMutexWindowsCoordinator.fixture.ps1')
$s=New-X904FixtureCoordinator -Name $x.mutex
$h=@{body=0}
try{
 $r=Invoke-X904FixturePath -State $s -Route 'qa' -Body {if(-not $s.Owned){throw 'FIXTURE_LOCK_REQUIRED'};$h.body++}
 [pscustomobject]@{sourceId=$x.sourceId;sourceHash=$x.sourceHash;id=$x.id;fence=$x.fence;digest=$x.digest;result=if($r -eq 'FIXTURE_COORDINATED'){'MOCK_LOCKED_NO_IO'}else{$r};bodyCount=$h.body;trace=@($s.Trace.ToArray());actualCommands=0;actualDispatch=$false}|ConvertTo-Json -Depth 4 -Compress
}finally{if($s.Owned){$s.Mutex.ReleaseMutex()};$s.Mutex.Dispose()}
