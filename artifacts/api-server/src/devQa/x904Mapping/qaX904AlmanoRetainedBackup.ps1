# Authorized source/task-only backup; no config/credential files, source execution,
# task registration, device IO, worker activation or operational restore.
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Security
$pass=0
function Check([bool]$v,[string]$why){if(-not $v){throw $why};$script:pass++}
function Sha([byte[]]$b){$h=[Security.Cryptography.SHA256]::Create();try{[BitConverter]::ToString($h.ComputeHash($b)).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}}
$root=Join-Path $env:LOCALAPPDATA 'GymCST\X904'
$tasks=@('GymCST_X904_SecureRelay','GymCST_X904_ProdAutoSync')
$t=Get-ScheduledTask -TaskName $tasks[0];$action=@($t.Actions);Check ($action.Count -eq 1) 'RELAY_ACTION'
$m=[regex]::Match([string]$action[0].Arguments,'(?i)(?:^|\s)-File\s+(?:"(?<p>[^"]+\.ps1)"|(?<p>[^\s]+\.ps1))');Check $m.Success 'RELAY_SCRIPT'
$paths=[ordered]@{relay=$m.Groups['p'].Value;runner=(Join-Path $root 'probe\x904-almano-prod-runner.ps1');sync=(Join-Path $root 'probe\x904-almano-prod-sync.mjs');autosync=(Join-Path $root 'tunnel\Run-X904-ProdAutoSync.ps1')}
$expected=[ordered]@{relay='f038f71ac0c47975f80b194c467f1f588bc4039d33eb40dd76cc93e304c16cf2';runner='a5c4b20ca327b4cc632de393406f98a598d29226c06ec33e2e75ea575bd89d46';sync='65a7171d48b3c5a3e28cc46aa8cb025a788d68a866f77840bd05c5c3dfe0a152';autosync='151c8a1fbc8d701e4e1c492072b05a2ca17939a28daff4f5770fa17639d2196b';task0='b2fd6353656dc207ec4eb8ed33efb9f10cd6964dc5d5df715aa76a4ee4c4d0f6';task1='c18772190cb920849e561c79393d664e340f05b52fbaa1a3f4204aded76fa54c'}
$member=[ordered]@{};$aclMeta=[ordered]@{}
foreach($k in $paths.Keys){$p=$paths[$k];$i=Get-Item -LiteralPath $p -Force;Check (($i.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0) 'SOURCE_REPARSE';$b=[IO.File]::ReadAllBytes($p);Check ((Sha $b) -ceq $expected[$k]) ('SOURCE_DRIFT_'+$k);$member[$k]=[Convert]::ToBase64String($b);$aclMeta[$k]=(Get-Acl -LiteralPath $p).Sddl;[Array]::Clear($b,0,$b.Length)}
for($i=0;$i -lt $tasks.Count;$i++){$xml=Export-ScheduledTask -TaskName $tasks[$i];$b=[Text.Encoding]::UTF8.GetBytes([string]$xml);Check ((Sha $b) -ceq $expected["task$i"]) ('TASK_DRIFT_'+$i);$member["task$i"]=[Convert]::ToBase64String($b);[Array]::Clear($b,0,$b.Length)}
$me=[Security.Principal.WindowsIdentity]::GetCurrent().User
$allowed=@($me.Value,'S-1-5-18')
function Private([string]$p,[bool]$dir){$a=Get-Acl -LiteralPath $p;$i=Get-Item -LiteralPath $p -Force;return (($i.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0 -and (!$dir -or $a.AreAccessRulesProtected) -and $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -in $allowed -and @($a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|Where-Object{$_.IdentityReference.Value -notin $allowed -or $_.AccessControlType -ne 'Allow'}).Count -eq 0)}
# New isolated custody directory under user LocalAppData, never operational source root.
$name='SC-X904-QA-BACKUP-989-'+[guid]::NewGuid().ToString('N')
$dir=Join-Path $env:LOCALAPPDATA $name
$sec=[Security.AccessControl.DirectorySecurity]::new();$sec.SetOwner($me);$sec.SetAccessRuleProtection($true,$false)
foreach($sid in @($me,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))){$sec.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
[IO.Directory]::CreateDirectory($dir,$sec)|Out-Null
$archivePath=Join-Path $dir 'sources-task-definitions.dpapi';$scratch=Join-Path $dir 'rehearsal';$complete=$false;$plain=$null;$decoded=$null;$cipher=$null
try{
 Check (Private $dir $true) 'BACKUP_CUSTODY'
 $meta=[ordered]@{scope='SOURCE_TASK_ONLY';head='4f0eda840b8af392a8a6c84648a205b61c328d4a';review=6462116666;createdAt=[datetime]::UtcNow.ToString('o');members=$member;acl=$aclMeta;hashes=$expected}
 $plain=[Text.Encoding]::UTF8.GetBytes(($meta|ConvertTo-Json -Depth 6 -Compress));$entropy=[Text.Encoding]::UTF8.GetBytes('SC-X904-ALMANO-BACKUP-989|4f0eda84|6462116666')
 $cipher=[Security.Cryptography.ProtectedData]::Protect($plain,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
 $f=[IO.File]::Open($archivePath,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None);try{$f.Write($cipher,0,$cipher.Length);$f.Flush($true)}finally{$f.Dispose()}
 Check (Private $archivePath $false) 'ARCHIVE_CUSTODY'
 $hash=(Get-FileHash -LiteralPath $archivePath).Hash.ToLowerInvariant();Check ($hash -ceq (Sha $cipher)) 'SEALED_HASH'
 $decoded=[Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($archivePath),$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
 Check ((Sha $decoded) -ceq (Sha $plain)) 'DECRYPT_READBACK'
 $r=[Text.Encoding]::UTF8.GetString($decoded)|ConvertFrom-Json
 Check ($r.scope -ceq 'SOURCE_TASK_ONLY' -and $r.review -eq 6462116666 -and @($r.members.PSObject.Properties).Count -eq 6) 'BACKUP_SCOPE'
 $bad=[byte[]]$cipher.Clone();$bad[-1]=$bad[-1] -bxor 1;$rejected=$false;try{[Security.Cryptography.ProtectedData]::Unprotect($bad,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)|Out-Null}catch{$rejected=$true};Check $rejected 'TAMPER_REJECTED'
 New-Item -ItemType Directory -Path $scratch|Out-Null;Check (Private $scratch $false) 'REHEARSAL_CUSTODY'
 foreach($k in $expected.Keys){$b=[Convert]::FromBase64String($r.members.$k);$p=Join-Path $scratch ($k+'.bin');[IO.File]::WriteAllBytes($p,$b);Check ((Get-FileHash -LiteralPath $p).Hash.ToLowerInvariant() -ceq $expected[$k]) ('RESTORE_'+$k);if($k -match '^task'){Check (([xml][Text.Encoding]::UTF8.GetString($b)).DocumentElement.LocalName -eq 'Task') ('TASK_XML_'+$k)}else{$a=[Security.AccessControl.FileSecurity]::new();$a.SetSecurityDescriptorSddlForm([string]$r.acl.$k);Check ($a.Sddl -ceq $aclMeta[$k]) ('ACL_METADATA_'+$k)};[Array]::Clear($b,0,$b.Length)}
 foreach($k in $paths.Keys){Check ((Get-FileHash -LiteralPath $paths[$k]).Hash.ToLowerInvariant() -ceq $expected[$k] -and (Get-Acl -LiteralPath $paths[$k]).Sddl -ceq $aclMeta[$k]) ('ORIGIN_UNCHANGED_'+$k)}
 for($i=0;$i -lt $tasks.Count;$i++){Check ((Sha ([Text.Encoding]::UTF8.GetBytes([string](Export-ScheduledTask -TaskName $tasks[$i])))) -ceq $expected["task$i"]) ('TASK_UNCHANGED_'+$i)}
 Remove-Item -LiteralPath $scratch -Recurse -Force;Check (-not(Test-Path -LiteralPath $scratch)) 'REHEARSAL_REMOVED'
 $summary=[ordered]@{result='ALMANO_RETAINED_SOURCE_BACKUP_PASS';passed=$pass;backupDirectory=$name;cipherSha256=$hash;cipherBytes=(Get-Item -LiteralPath $archivePath).Length;sourceFiles=4;taskDefinitions=2;backupRetained=$true;custodyProtected=$true;encryption='DPAPI_CURRENT_USER';restoreCopiesVerified=6;actualSourceChanged=0;actualTaskChanged=0;actualCommands=0;actualDeployment=$false;actualOperationalRollback=$false}
 $summary|ConvertTo-Json -Compress;$complete=$true
}finally{if(Test-Path -LiteralPath $scratch){Remove-Item -LiteralPath $scratch -Recurse -Force};if(-not $complete -and (Test-Path -LiteralPath $dir)){Remove-Item -LiteralPath $dir -Recurse -Force};foreach($b in @($plain,$decoded,$cipher)){if($b -is [byte[]]){[Array]::Clear($b,0,$b.Length)}}}
