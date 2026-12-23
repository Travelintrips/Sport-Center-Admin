param([Parameter(Mandatory=$true)][string]$Scratch,[Parameter(Mandatory=$true)][string]$DllDigest)
# Source-only compiler: never executes the original or candidate; never modifies its path.
$ErrorActionPreference='Stop'
if($DllDigest -cnotmatch '^[a-f0-9]{64}$'){throw 'DLL_DIGEST'}
$root=Join-Path $env:TEMP (Split-Path $Scratch -Leaf)
if((Split-Path $Scratch -Leaf) -cnotmatch '^sc-x904-hook-fixture-[a-f0-9]{32}$' -or [IO.Path]::GetFullPath($Scratch) -cne [IO.Path]::GetFullPath($root)){throw 'SCRATCH_SCOPE'}
if(Test-Path -LiteralPath $root){throw 'SCRATCH_EXISTS'}
$source='C:\SportCenter-X904-Gateway\scripts\x904-access-snapshot-readonly.ps1'
$expected='44bf88136fabffd6d8ff480afb33cf1efeF1dde933d7a35c03182cdf8d7cb16b'.ToLowerInvariant()
function Sha([byte[]]$b){$h=[Security.Cryptography.SHA256]::Create();try{[BitConverter]::ToString($h.ComputeHash($b)).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}}
$raw=[IO.File]::ReadAllBytes($source);if((Sha $raw) -cne $expected){throw 'SOURCE_DRIFT'}
$bom=$raw.Length -gt 3 -and $raw[0] -eq 239 -and $raw[1] -eq 187 -and $raw[2] -eq 191
$encoding=[Text.UTF8Encoding]::new($bom,$true);$start=if($bom){3}else{0};$s=$encoding.GetString($raw,$start,$raw.Length-$start)
$eol=if($s.Contains("`r`n")){"`r`n"}else{"`n"}
$pre=@'
  # DEV_METADATA_BEGIN: fail open, SDK call count unchanged.
  $scDevBefore=$null;$scDevEvidence=$null;$scDevSourceDigest=$null
  try {
    $scDevRoot='C:\ProgramData\SC-X904-DEV-Identity-Observer'
    $scDevDll=Join-Path $scDevRoot 'bin\com-evidence.dll'
    if((Get-FileHash -LiteralPath $scDevDll).Hash.ToLowerInvariant() -cne '__DLL_DIGEST__'){throw 'DEV_DLL_PIN'}
    $scDevSourceDigest=(Get-FileHash -LiteralPath $PSCommandPath).Hash.ToLowerInvariant()
    [void][Reflection.Assembly]::LoadFrom($scDevDll)
    $scDevBefore=[X904ComMetadataCapture]::ReadCurrentProcess()
  }catch{$scDevBefore=$null}
  # DEV_METADATA_END
'@
$post=@'
  # DEV_METADATA_BEGIN: capture metadata after existing physical serial check.
  try {
    if($null -ne $scDevBefore){
      $scDevAfter=[X904ComMetadataCapture]::ReadCurrentProcess()
      $scDevEvidence=[X904ComMetadataCapture]::Correlate($scDevBefore,$scDevAfter,$serial,'TDBD234200545',$cfg['X904_DEVICE_IP'],4370,$scDevSourceDigest,[guid]::NewGuid().ToString('D'))
    }
  }catch{$scDevEvidence=$null}
  # DEV_METADATA_END
'@
$epilogue=@'
# DEV_METADATA_BEGIN: isolated, bounded, immutable metadata write AFTER original cleanup.
try {
  if($null -ne $scDevEvidence){
    $scDevDir=Join-Path $scDevRoot 'input\com-session-events'
    if(-not (Test-Path -LiteralPath $scDevDir -PathType Container)){throw 'DEV_DIR_MISSING'}
    if((Get-Item -LiteralPath $scDevDir).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'DEV_DIR_REPARSE'}
    if(@(Get-ChildItem -LiteralPath $scDevDir -File -ErrorAction Stop|Select-Object -First 65).Count -ge 64){throw 'DEV_METADATA_CAP'}
    $scDevFile=Join-Path $scDevDir ($scDevEvidence.SessionId+'.json')
    $scDevBytes=[Text.Encoding]::UTF8.GetBytes(($scDevEvidence|ConvertTo-Json -Compress -Depth 3))
    if($scDevBytes.Length -gt 4096){throw 'DEV_METADATA_SIZE'}
    $scDevStream=[IO.FileStream]::new($scDevFile,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try{$scDevStream.Write($scDevBytes,0,$scDevBytes.Length);$scDevStream.Flush($true)}finally{$scDevStream.Dispose()}
  }
}catch{}
# DEV_METADATA_END
'@
$pre=$pre.Replace('__DLL_DIGEST__',$DllDigest)
function Normalize([string]$v){($v -replace '\r?\n',$eol)+$eol}
$pre=Normalize $pre;$post=Normalize $post;$epilogue=Normalize $epilogue
$connect='  $connected=[bool]$zk.Connect_Net($cfg[''X904_DEVICE_IP''],4370)'+$eol
$serial='  $serial='''';if(-not $zk.GetSerialNumber(1,[ref]$serial) -or $serial -ne ''TDBD234200545''){throw ''SERIAL_MISMATCH''}'+$eol
if(([regex]::Matches($s,[regex]::Escape($connect))).Count -ne 1 -or ([regex]::Matches($s,[regex]::Escape($serial))).Count -ne 1 -or -not $s.EndsWith($eol)){throw 'ANCHORS'}
$candidate=$s.Replace($connect,$pre+$connect).Replace($serial,$serial+$post)+$epilogue
$reverted=$candidate.Replace($pre,'').Replace($post,'').Substring(0,$candidate.Replace($pre,'').Replace($post,'').Length-$epilogue.Length)
if($reverted -cne $s){throw 'REVERSE_PATCH'}
$t=$null;$errors=$null;$ast=[System.Management.Automation.Language.Parser]::ParseInput($candidate,[ref]$t,[ref]$errors)
if($errors.Count){throw 'CANDIDATE_SYNTAX'}
$tokens=$null;$originalErrors=$null;$originalAst=[Management.Automation.Language.Parser]::ParseInput($s,[ref]$tokens,[ref]$originalErrors)
function Methods($a){@($a.FindAll({param($n) $n -is [Management.Automation.Language.InvokeMemberExpressionAst]},$true)|Where-Object {$_.Expression -is [Management.Automation.Language.VariableExpressionAst] -and $_.Expression.VariablePath.UserPath -eq 'zk'}|ForEach-Object {$_.Member.Value+':'+$_.Arguments.Count}) -join '|'}
if((Methods $ast) -cne (Methods $originalAst)){throw 'SDK_CALL_DIFF'}
if($originalErrors.Count){throw 'ORIGINAL_SYNTAX'}
[IO.Directory]::CreateDirectory($root)|Out-Null
try{
 $backup=Join-Path $root 'backup.ps1';$trial=Join-Path $root 'trial.ps1'
 [IO.File]::WriteAllBytes($backup,$raw)
 $candidateBytes=$encoding.GetPreamble()+$encoding.GetBytes($candidate);[IO.File]::WriteAllBytes($trial,$candidateBytes)
 $candidateHash=Sha ([IO.File]::ReadAllBytes($trial))
 [IO.File]::WriteAllBytes($trial,[IO.File]::ReadAllBytes($backup))
 if((Sha ([IO.File]::ReadAllBytes($trial))) -cne $expected -or (Sha ([IO.File]::ReadAllBytes($source))) -cne $expected){throw 'ROLLBACK_OR_ORIGINAL_CHANGED'}
 [pscustomobject]@{status='SOURCE_ONLY_PATCH_ROLLBACK_FIXTURE_PASS';sourceHash=$expected;candidateHash=$candidateHash;dllDigest=$DllDigest;originalSdkMethods=(Methods $originalAst);candidateSdkMethods=(Methods $ast);sourceUnchanged=$true;rollbackExact=$true;deviceConnections=0;deviceCommands=0;deployment=$false}|ConvertTo-Json -Compress
}finally{Remove-Item -LiteralPath $root -Force -Recurse}
