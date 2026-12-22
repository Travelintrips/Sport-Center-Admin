# ACTUAL encrypted source/task-definition backup + offline rollback rehearsal.
# No deployment, register/import task, device SDK, mutex acquisition or DB.
# Requires prior source-only compiler beside this file, never executes its outputs.
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'qaX904SourceCoordinationPatch.ps1') -LibraryOnly
Add-Type -AssemblyName System.Security
$reviewHead='618ab4d4c9957803193d8743780349f0f8cfd868';$reviewId=6460221777
$qaRoot='C:\ProgramData\SC-X904-PHYSICAL-QA'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$allow=@('S-1-5-18','S-1-5-32-544',$identity)
function Assert-PrivatePath([string]$p,[bool]$protected){
 $x=Get-Item -LiteralPath $p -Force;$a=Get-Acl -LiteralPath $p
 if(($x.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or ($protected -and -not $a.AreAccessRulesProtected) -or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $allow){throw 'PRIVATE_PATH_CUSTODY'}
 if(@($a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|Where-Object {$_.IdentityReference.Value -notin $allow -or $_.AccessControlType -ne 'Allow'}).Count){throw 'PRIVATE_PATH_ACL'}
}
function Hash-Bytes([byte[]]$b){$h=[Security.Cryptography.SHA256]::Create();try{return ([BitConverter]::ToString($h.ComputeHash($b))).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}}
function Hash-File([string]$p){return (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash.ToLowerInvariant()}
function Write-New([string]$p,[byte[]]$b){$f=[IO.File]::Open($p,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None);try{$f.Write($b,0,$b.Length);$f.Flush($true)}finally{$f.Dispose()}}
function Get-TaskEvidence([string]$name){
 $t=@(Get-ScheduledTask -TaskName $name -ErrorAction Stop);if($t.Count -ne 1){throw 'TASK_NOT_UNIQUE'}
 # Export only; never import, start, stop, register, or modify.
 $xml=Export-ScheduledTask -TaskName $name -TaskPath $t[0].TaskPath
 $b=[Text.Encoding]::UTF8.GetBytes([string]$xml)
 $doc=[xml]$xml;if($doc.DocumentElement.LocalName -ne 'Task'){throw 'TASK_XML'}
 return [pscustomobject]@{name=$name;taskPath=$t[0].TaskPath;sha256=(Hash-Bytes $b);content=[Convert]::ToBase64String($b)}
}
Assert-PrivatePath $qaRoot $true
$tasks=@('SportCenter-X904-DEV-Receipt-Observer','SportCenter-X904-Gateway','SportCenter-X904-Prod-Sync-VMSC','SportCenter-X904-User-Command-Worker','SportCenter-X904-VMSC-Heartbeat')
$routes=@('gateway-attendance','heartbeat','prod-sync-chain','snapshot-readonly','user-command-executor','group-executor')
$expectedCandidate=@('2dad8e7958dcbbf18ec3feb3c1912f7d320ff3d4da872ed3a6ee64a47d1ea1a1','73811b5c662539d3f0c3ced2f1f0c73bd2ffd0dd069855f5afa63d21058aa806','b3507178f6cc4c8eb0d4cec802170dac10c8a0a28ba8db228d8b5b8b316ccb05','1d643a1bb4d7e00015324c2295c50219aec4bc2c178e3833ae72ed05d4107d78','0875d1aa68933630ad1cc638b2fc60d27a480bfdab503b770a100c56815c90bb','845ab16cf9711bdc48f658a99569d6b9ebb6d9863f677c1ffb1be7844e66887b')
$c=New-X904SourceCandidates
$candidateBytes=@{};for($i=0;$i -lt 6;$i++){
 $b=[Text.Encoding]::UTF8.GetBytes($c[$routes[$i]])
 if((Hash-Bytes $b) -cne $expectedCandidate[$i]){throw 'CANDIDATE_DIGEST'}
 $ast=Parse-X904Candidate $c[$routes[$i]];if($ast.EndBlock.Statements[0].Extent.Text -cne "throw 'SOURCE_ONLY_CANDIDATE_NOT_DEPLOYED'"){throw 'MISSING_INERT_GUARD'}
 $candidateBytes[$routes[$i]]=$b
}
$files=@();$idx=0
foreach($map in @($spec,$childSpec)){foreach($rel in $map.Keys){
 $p=Join-Path $root $rel;$item=Get-Item -LiteralPath $p
 if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0){throw 'SOURCE_REPARSE_POINT'}
 $b=[IO.File]::ReadAllBytes($p);$h=Hash-Bytes $b
 if($h -cne $map[$rel] -or (Hash-File $p) -cne $h){throw 'SOURCE_DRIFT'}
 $acl=Get-Acl -LiteralPath $p
 $files+=[pscustomobject]@{id=$idx;relative=$rel;sha256=$h;size=$b.Length;aclSddl=$acl.Sddl;content=[Convert]::ToBase64String($b)}
 [Array]::Clear($b,0,$b.Length);$idx++
}}
$taskData=@(foreach($name in $tasks){Get-TaskEvidence $name})
$archive=[ordered]@{schema='SC_X904_SOURCE_BACKUP_V1';purpose='SOURCE_METADATA_ONLY';reviewHead=$reviewHead;reviewId=$reviewId;createdAt=[datetime]::UtcNow.ToString('o');files=$files;tasks=$taskData;actualDispatch=$false}
$backupName='backup-source-976-'+[datetime]::UtcNow.ToString('yyyyMMdd-HHmmss')+'-'+[guid]::NewGuid().ToString('N').Substring(0,8)
$backupDir=Join-Path $qaRoot $backupName
if(Test-Path -LiteralPath $backupDir){throw 'BACKUP_EXISTS'}
New-Item -ItemType Directory -Path $backupDir|Out-Null
Set-Acl -LiteralPath $backupDir -AclObject (Get-Acl -LiteralPath $qaRoot)
Assert-PrivatePath $backupDir $true
$archivePath=Join-Path $backupDir 'source-task-definitions.dpapi'
$readmePath=Join-Path $backupDir 'public-metadata.json'
$entropy=[Text.Encoding]::UTF8.GetBytes('SC-X904-SOURCE-BACKUP-V1|'+$reviewHead+'|'+$reviewId)
$plain=$null;$decrypted=$null;$cipher=$null;$rehearsal=$null;$pass=0
try{
 $plain=[Text.Encoding]::UTF8.GetBytes(($archive|ConvertTo-Json -Depth 8 -Compress));$plainHash=Hash-Bytes $plain
 $cipher=[Security.Cryptography.ProtectedData]::Protect($plain,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
 Write-New $archivePath $cipher
 Assert-PrivatePath $archivePath $false
 $cipherHash=Hash-File $archivePath;if($cipherHash -cne (Hash-Bytes $cipher)){throw 'SEALED_WRITE_HASH'};$pass++
 $decrypted=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($archivePath),$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
 if((Hash-Bytes $decrypted) -cne $plainHash){throw 'SEALED_READBACK'};$pass++
 $restored=[Text.Encoding]::UTF8.GetString($decrypted)|ConvertFrom-Json
 if($restored.schema -cne 'SC_X904_SOURCE_BACKUP_V1' -or $restored.purpose -cne 'SOURCE_METADATA_ONLY' -or $restored.reviewHead -cne $reviewHead -or $restored.reviewId -ne $reviewId -or $restored.actualDispatch -ne $false -or $restored.files.Count -ne 11 -or $restored.tasks.Count -ne 5){throw 'ARCHIVE_SCOPE'};$pass++
 # Integrity failure must be detected, without modifying the real archive.
 $bad=[byte[]]$cipher.Clone();$bad[$bad.Length-1]=$bad[$bad.Length-1] -bxor 1;$rejected=$false
 try{$null=[Security.Cryptography.ProtectedData]::Unprotect($bad,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)}catch{$rejected=$true}
 if(-not $rejected){throw 'CORRUPT_ARCHIVE_ACCEPTED'};$pass++;[Array]::Clear($bad,0,$bad.Length)
 $rehearsal=Join-Path $backupDir ('rehearsal-'+[guid]::NewGuid().ToString('N'));New-Item -ItemType Directory -Path $rehearsal|Out-Null;Assert-PrivatePath $rehearsal $false
 # Only .bin files in isolated directory. Never write executable extension.
 foreach($f in $restored.files){
  $b=[Convert]::FromBase64String($f.content);if((Hash-Bytes $b) -cne $f.sha256 -or $f.size -ne $b.Length){throw 'RESTORE_SOURCE_HASH'}
  Write-New (Join-Path $rehearsal ('source-'+$f.id+'.bin')) $b
  $acl=[Security.AccessControl.FileSecurity]::new();$acl.SetSecurityDescriptorSddlForm($f.aclSddl)
  if($acl.Sddl -cne $f.aclSddl){throw 'RESTORE_ACL_METADATA'}
  [Array]::Clear($b,0,$b.Length);$pass++
 }
 for($i=0;$i -lt $restored.tasks.Count;$i++){
  $t=$restored.tasks[$i];$b=[Convert]::FromBase64String($t.content)
  if((Hash-Bytes $b) -cne $t.sha256){throw 'TASK_BACKUP_HASH'}
  $xml=[xml][Text.Encoding]::UTF8.GetString($b);if($xml.DocumentElement.LocalName -ne 'Task'){throw 'TASK_BACKUP_XML'}
  Write-New (Join-Path $rehearsal ('task-'+$i+'.bin')) $b;[Array]::Clear($b,0,$b.Length);$pass++
 }
 function Restore-Fixture([int]$id,[string]$currentAllowed){
  if($id -lt 0 -or $id -ge 6 -or $currentAllowed -cne $expectedCandidate[$id]){throw 'FIXTURE_SCOPE'}
  $f=$restored.files[$id];$p=Join-Path $rehearsal ('source-'+$id+'.bin')
  $h=Hash-File $p;if($h -cne $f.sha256 -and $h -cne $currentAllowed){throw 'ROLLBACK_UNKNOWN_DRIFT'}
  if($h -ceq $currentAllowed){$tmp=Join-Path $rehearsal ('restore-'+$id+'-'+[guid]::NewGuid().ToString('N')+'.bin');$b=[Convert]::FromBase64String($f.content);try{Write-New $tmp $b;[IO.File]::Replace($tmp,$p,($tmp+'.old'));Remove-Item -LiteralPath ($tmp+'.old') -Force}finally{[Array]::Clear($b,0,$b.Length);if(Test-Path -LiteralPath $tmp){Remove-Item -LiteralPath $tmp -Force}}}
  if((Hash-File $p) -cne $f.sha256){throw 'ROLLBACK_VERIFY'}
 }
 # Four distinct interrupted-stage boundaries + complete six-file replacement.
 foreach($prefix in @(0,1,3,5,6)){
  for($i=0;$i -lt $prefix;$i++){
   $p=Join-Path $rehearsal ('source-'+$i+'.bin');$tmp=Join-Path $rehearsal ('candidate-'+$i+'-'+[guid]::NewGuid().ToString('N')+'.bin')
   Write-New $tmp $candidateBytes[$routes[$i]];[IO.File]::Replace($tmp,$p,($tmp+'.old'));Remove-Item -LiteralPath ($tmp+'.old') -Force
   if((Hash-File $p) -cne $expectedCandidate[$i]){throw 'STAGE_HASH'}
  }
  for($i=5;$i -ge 0;$i--){Restore-Fixture $i $expectedCandidate[$i]}
  foreach($f in $restored.files){if((Hash-File (Join-Path $rehearsal ('source-'+$f.id+'.bin'))) -cne $f.sha256){throw 'PARTIAL_ROLLBACK_VERIFY'}}
  $pass++
 }
 # Unknown mutation must not be overwritten automatically.
 $p=Join-Path $rehearsal 'source-0.bin';[IO.File]::WriteAllBytes($p,[Text.Encoding]::UTF8.GetBytes('synthetic unknown drift'));$drift=Hash-File $p
 $reject=$false;try{Restore-Fixture 0 $expectedCandidate[0]}catch{if($_.Exception.Message -ceq 'ROLLBACK_UNKNOWN_DRIFT'){$reject=$true}else{throw}}
 if(-not $reject -or (Hash-File $p) -cne $drift){throw 'DRIFT_OVERWRITTEN'};$pass++
 # Verify originals and live task XML metadata remained unchanged.
 foreach($f in $restored.files){$p=Join-Path $root $f.relative;if((Hash-File $p) -cne $f.sha256 -or (Get-Acl -LiteralPath $p).Sddl -cne $f.aclSddl){throw 'LIVE_SOURCE_DRIFT'};$pass++}
 foreach($t in $restored.tasks){$q=Get-TaskEvidence $t.name;if($q.sha256 -cne $t.sha256 -or $q.taskPath -cne $t.taskPath){throw 'LIVE_TASK_DRIFT'};$pass++}
 if((Hash-File $archivePath) -cne $cipherHash){throw 'BACKUP_DRIFT'}
 Remove-Item -LiteralPath $rehearsal -Recurse -Force;$rehearsal=$null
 $summary=[ordered]@{result='ACTUAL_SOURCE_BACKUP_AND_DISPOSABLE_ROLLBACK_PASS';reviewHead=$reviewHead;reviewId=$reviewId;backupDirectory=$backupName;cipherSha256=$cipherHash;cipherBytes=(Get-Item -LiteralPath $archivePath).Length;sourceFiles=11;taskDefinitions=5;candidateFiles=6;rollbackBoundaries=5;passed=$pass;encryption='DPAPI_CURRENT_USER';custodyProtected=$true;actualSourceModified=$false;actualTaskModified=$false;actualCommands=0;actualDeployment=$false;actualOSRollback=$false;backupScope='SOURCE_TASK_DEFINITIONS_ONLY';workerObserved=[string](Get-ScheduledTask -TaskName 'SportCenter-X904-User-Command-Worker').State}
 Write-New $readmePath ([Text.Encoding]::UTF8.GetBytes(($summary|ConvertTo-Json -Compress)))
 $summary|ConvertTo-Json -Compress
}finally{
 if($rehearsal -and (Test-Path -LiteralPath $rehearsal)){Remove-Item -LiteralPath $rehearsal -Recurse -Force}
 foreach($b in @($plain,$decrypted,$cipher)){if($b -is [byte[]]){[Array]::Clear($b,0,$b.Length)}}
}
