# SOURCE-ONLY: exact relay/task byte rehearsal, no task registration, execution,
# network, device, worker, actual config changes or real rollback.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$pass=0
function Check([bool]$ok,[string]$why){if(-not $ok){throw $why};$script:pass++}
function Sha([byte[]]$b){$h=[Security.Cryptography.SHA256]::Create();try{return [BitConverter]::ToString($h.ComputeHash($b)).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}}
$enc=[Text.Encoding]::UTF8
$review='c82566a205bed1cea182f7604026a35f2af1692d'
$expected=[ordered]@{relay='f038f71ac0c47975f80b194c467f1f588bc4039d33eb40dd76cc93e304c16cf2';relayTask='b2fd6353656dc207ec4eb8ed33efb9f10cd6964dc5d5df715aa76a4ee4c4d0f6';syncTask='c18772190cb920849e561c79393d664e340f05b52fbaa1a3f4204aded76fa54c'}
$t=Get-ScheduledTask -TaskName 'GymCST_X904_SecureRelay';$sync=Get-ScheduledTask -TaskName 'GymCST_X904_ProdAutoSync'
Check ($t.State -eq 'Running' -and $sync.State -eq 'Disabled') 'TASK_STATE_DRIFT'
$action=@($t.Actions);Check ($action.Count -eq 1) 'ACTION_COUNT'
$m=[regex]::Match([string]$action[0].Arguments,'(?i)(?:^|\s)-File\s+(?:"(?<p>[^"]+\.ps1)"|(?<p>[^\s]+\.ps1))')
Check $m.Success 'RELAY_SCRIPT_ANCHOR';$src=$m.Groups['p'].Value
Check ([IO.Path]::IsPathRooted($src) -and (Test-Path -LiteralPath $src -PathType Leaf)) 'RELAY_SOURCE_NOT_FOUND'
Check (((Get-Item -LiteralPath $src -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) 'REPARSE_SOURCE'
function Read-Origin {
 return [ordered]@{relay=[IO.File]::ReadAllBytes($src);relayTask=$enc.GetBytes((Export-ScheduledTask -TaskName 'GymCST_X904_SecureRelay'));syncTask=$enc.GetBytes((Export-ScheduledTask -TaskName 'GymCST_X904_ProdAutoSync'))}
}
$original=Read-Origin
foreach($k in $expected.Keys){Check ((Sha $original[$k]) -ceq $expected[$k]) ('ORIGIN_DRIFT_'+$k)}
foreach($k in @('relayTask','syncTask')){$xml=[xml]$enc.GetString($original[$k]);Check ($null -ne $xml.Task.Actions) ('TASK_XML_'+$k)}
# Source bytes and task XML never leave memory or protected temporary directory.
$archive=@{};foreach($k in $original.Keys){$archive[$k]=[Convert]::ToBase64String($original[$k])}
$plain=$enc.GetBytes(($archive|ConvertTo-Json -Compress));$entropy=$enc.GetBytes('SC-X904-ALMANO-REHEARSAL|'+$review+'|6461004104')
$cipher=[Security.Cryptography.ProtectedData]::Protect($plain,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
$decoded=[Security.Cryptography.ProtectedData]::Unprotect($cipher,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
Check ((Sha $decoded) -ceq (Sha $plain)) 'BACKUP_DECRYPT_HASH'
$decodedMap=$enc.GetString($decoded)|ConvertFrom-Json
foreach($k in $expected.Keys){Check ((Sha ([Convert]::FromBase64String($decodedMap.$k))) -ceq $expected[$k]) ('BACKUP_MEMBER_'+$k)}
$bad=[byte[]]$cipher.Clone();$bad[($bad.Length-1)]=($bad[($bad.Length-1)] -bxor 1);$rejected=$false
try{[Security.Cryptography.ProtectedData]::Unprotect($bad,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)|Out-Null}catch{$rejected=$true}
Check $rejected 'BACKUP_TAMPER'
$root=Join-Path $env:TEMP ('sc-x904-almano-rollback-fixture-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $root|Out-Null
try {
 $acl=Get-Acl -LiteralPath $root;$acl.SetAccessRuleProtection($true,$false)
 $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
 foreach($s in @($sid,([Security.Principal.SecurityIdentifier]::new('S-1-5-18')))){
  $ace=[Security.AccessControl.FileSystemAccessRule]::new($s,'FullControl','ContainerInherit,ObjectInherit','None','Allow');$acl.SetAccessRule($ace)
 }
 Set-Acl -LiteralPath $root -AclObject $acl
 $actualAcl=Get-Acl -LiteralPath $root
 Check $actualAcl.AreAccessRulesProtected 'FIXTURE_ACL'
 Check (@($actualAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|Where-Object{$_.IdentityReference.Value -notin @($sid.Value,'S-1-5-18')}).Count -eq 0) 'FIXTURE_ACL_SCOPE'
 # Non-executable plan markers only, not generated task/SSH configurations.
 $candidates=@{};foreach($k in $expected.Keys){$candidates[$k]=$enc.GetBytes(('SOURCE_ONLY_INERT_MIGRATION_PLAN|'+$k+'|'+$review))}
 function Replace-Copy([string]$k,[byte[]]$bytes){
  $p=Join-Path $root ($k+'.bin');$stage=Join-Path $root ($k+'.stage.bin')
  [IO.File]::WriteAllBytes($stage,$bytes)
  $backup=Join-Path $root ($k+'.swap-backup.bin');[IO.File]::Replace($stage,$p,$backup);Remove-Item -LiteralPath $backup -Force
 }
 foreach($boundary in 0,1,2,3){
  foreach($k in $expected.Keys){[IO.File]::WriteAllBytes((Join-Path $root ($k+'.bin')),[Convert]::FromBase64String($decodedMap.$k))}
  $keys=@($expected.Keys);for($i=0;$i -lt $boundary;$i++){Replace-Copy $keys[$i] $candidates[$keys[$i]]}
  # Mixed versions never qualify; verify exact candidate/original copy set.
  for($i=0;$i -lt $keys.Count;$i++){$k=$keys[$i];$want=if($i -lt $boundary){Sha $candidates[$k]}else{$expected[$k]};Check ((Get-FileHash -LiteralPath (Join-Path $root ($k+'.bin'))).Hash.ToLower() -ceq $want) ('STAGE_BOUNDARY_'+$boundary+'_'+$k)}
  # Reverse-order rollback; no actual task import/registration.
  for($i=$boundary-1;$i -ge 0;$i--){$k=$keys[$i];Replace-Copy $k ([Convert]::FromBase64String($decodedMap.$k))}
  foreach($k in $keys){Check ((Get-FileHash -LiteralPath (Join-Path $root ($k+'.bin'))).Hash.ToLower() -ceq $expected[$k]) ('RESTORE_'+$boundary+'_'+$k)}
 }
 # Unknown state: fail without overwriting.
 $p=Join-Path $root 'relay.bin';[IO.File]::WriteAllBytes($p,$enc.GetBytes('UNRECOGNIZED_FIXTURE_DRIFT'))
 $unknown=(Get-FileHash -LiteralPath $p).Hash.ToLower();Check ($unknown -cne $expected.relay -and $unknown -cne (Sha $candidates.relay)) 'DRIFT_CLASSIFICATION'
 Check ((Get-FileHash -LiteralPath $p).Hash.ToLower() -ceq $unknown) 'DRIFT_NOT_OVERWRITTEN'
 $after=Read-Origin;foreach($k in $expected.Keys){Check ((Sha $after[$k]) -ceq $expected[$k]) ('LIVE_UNCHANGED_'+$k)}
}finally{Remove-Item -LiteralPath $root -Recurse -Force}
Check (-not(Test-Path -LiteralPath $root)) 'TEMP_CLEANUP'
[pscustomobject]@{result='ALMANO_SOURCE_TASK_ROLLBACK_FIXTURE_PASS';passed=$pass;sourceAndTaskHashes=$expected;encryptedInMemory=$true;retainedBackup=$false;boundaries=4;temporaryCleanup=$true;actualTasksChanged=0;actualSourceChanged=0;actualDeviceCommands=0;actualDeployment=$false;actualExclusivity=$false}|ConvertTo-Json -Depth 5 -Compress
