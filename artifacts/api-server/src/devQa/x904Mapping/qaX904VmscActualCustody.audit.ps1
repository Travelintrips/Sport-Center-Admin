# Read-only metadata audit, not physical polling or live changes.
$ErrorActionPreference='Stop'
$root='C:\SportCenter-X904-Gateway';$qa='C:\ProgramData\SC-X904-PHYSICAL-QA';$observer='C:\ProgramData\SC-X904-DEV-Observer'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$admin=([Security.Principal.NTAccount]::new('VMSC\Admin')).Translate([Security.Principal.SecurityIdentifier]).Value
$allowed=@('S-1-5-18','S-1-5-32-544',$admin)
function Sha([byte[]]$b){$h=[Security.Cryptography.SHA256]::Create();try{[BitConverter]::ToString($h.ComputeHash($b)).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}}
function Sid([string]$a){try{if($a -match '^S-1-') {return ([Security.Principal.SecurityIdentifier]::new($a)).Value};return ([Security.Principal.NTAccount]::new($a)).Translate([Security.Principal.SecurityIdentifier]).Value}catch{return 'UNRESOLVED'}}
function Class([string]$s){if($s -eq 'S-1-5-18'){return 'SYSTEM'};if($s -eq $admin){return 'VMSC_ADMIN'};if($s -eq 'S-1-5-32-544'){return 'ADMINISTRATORS'};return 'OTHER_OR_UNRESOLVED'}
function AclEvidence([string]$p,[string]$role){
 $i=Get-Item -LiteralPath $p -Force;$a=Get-Acl -LiteralPath $p;$rules=@($a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
 $mask=[Security.AccessControl.FileSystemRights]::Write -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership
 $externalWrite=@($rules|Where-Object {$_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin $allowed -and ($_.FileSystemRights -band $mask) -ne 0}).Count
 $externalRead=@($rules|Where-Object {$_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin $allowed -and ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::ReadData) -ne 0}).Count
 return [pscustomobject]@{role=$role;protected=$a.AreAccessRulesProtected;ownerClass=(Class ($a.GetOwner([Security.Principal.SecurityIdentifier]).Value));unexpectedWriteAce=$externalWrite;unexpectedReadAce=$externalRead;reparse=(($i.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0)}
}
# Inspect only three explicitly allowed fields, never emit endpoint or serial.
$envPath=Join-Path $root '.env';$config=@{}
foreach($line in [IO.File]::ReadAllLines($envPath)){if($line -match '^\s*(X904_DEVICE_IP|X904_DEVICE_PORT|X904_DEVICE_SERIAL)\s*=\s*(.*?)\s*$'){if($config.ContainsKey($matches[1])){throw 'DUPLICATE_CONFIG_FIELD'};$config[$matches[1]]=$matches[2].Trim('"',"'")}}
$ip=$null;$port=0;$ipOk=[Net.IPAddress]::TryParse([string]$config.X904_DEVICE_IP,[ref]$ip);$portOk=[int]::TryParse([string]$config.X904_DEVICE_PORT,[ref]$port)
$endpointValid=$ipOk -and $portOk -and $port -ge 1 -and $port -le 65535
$serialMatch=$config.X904_DEVICE_SERIAL -ceq 'TDBD234200545'
$tasks=@('SportCenter-X904-DEV-Receipt-Observer','SportCenter-X904-Gateway','SportCenter-X904-Prod-Sync-VMSC','SportCenter-X904-User-Command-Worker','SportCenter-X904-VMSC-Heartbeat')
$taskRows=@(foreach($n in $tasks){$t=@(Get-ScheduledTask -TaskName $n);if($t.Count -ne 1){throw 'TASK_NOT_UNIQUE'};$s=Sid ([string]$t[0].Principal.UserId);[pscustomobject]@{role=$n;state=[string]$t[0].State;identityClass=(Class $s);logonType=[string]$t[0].Principal.LogonType;runLevel=[string]$t[0].Principal.RunLevel;actions=@($t[0].Actions).Count}})
$acls=@(AclEvidence $root 'gateway-root';AclEvidence $envPath 'gateway-config';AclEvidence $observer 'observer-root';AclEvidence (Join-Path $observer 'sender-private.pem') 'observer-key-file-metadata';AclEvidence $qa 'qa-custody-root')
# Read only the previously sealed archive, verify the original source and task hashes.
$backupDir=Join-Path $qa 'backup-source-976-20261222-125605-40b3a28a'
$backupPath=Join-Path $backupDir 'source-task-definitions.dpapi';$b=[IO.File]::ReadAllBytes($backupPath)
$expected='6b412cafe3b4de7c2bf7aff259a67ab21ded378352c9ea3e4cdfdc1d5fc0bd85'
$hash=Sha $b;if($hash -cne $expected){throw 'PRIOR_BACKUP_HASH_DRIFT'}
$entropy=[Text.Encoding]::UTF8.GetBytes('SC-X904-SOURCE-BACKUP-V1|618ab4d4c9957803193d8743780349f0f8cfd868|6460221777')
Add-Type -AssemblyName System.Security
$plain=[Security.Cryptography.ProtectedData]::Unprotect($b,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser)
try{
 $archive=[Text.Encoding]::UTF8.GetString($plain)|ConvertFrom-Json
 $sourceMatch=0;$sourceAclMatch=0;$taskMatch=0
 foreach($f in $archive.files){$p=Join-Path $root $f.relative;if((Get-FileHash -LiteralPath $p).Hash.ToLowerInvariant() -ceq $f.sha256){$sourceMatch++};if((Get-Acl -LiteralPath $p).Sddl -ceq $f.aclSddl){$sourceAclMatch++}}
 foreach($t in $archive.tasks){$xml=Export-ScheduledTask -TaskName $t.name -TaskPath $t.taskPath;if((Sha ([Text.Encoding]::UTF8.GetBytes([string]$xml))) -ceq $t.sha256){$taskMatch++}}
 $backupAcl=@(AclEvidence $backupDir 'retained-backup-dir';AclEvidence $backupPath 'retained-backup-file')
}finally{[Array]::Clear($plain,0,$plain.Length);[Array]::Clear($b,0,$b.Length)}
$last=Get-Content -LiteralPath (Join-Path $observer 'last-run.json') -Raw|ConvertFrom-Json
[pscustomobject]@{result='VMSC_ACTUAL_CUSTODY_METADATA';observedAt=[datetime]::UtcNow.ToString('o');configEndpointValid=$endpointValid;configuredSerialMatches=$serialMatch;configFields=$config.Count;endpointNotDisclosed=$true;actualPipeServiceInstalled=$false;inspectionIdentity=(Class $identity);tasks=$taskRows;acls=$acls;backup=[ordered]@{hash=$hash;sourceMatches=$sourceMatch;sourceAclMatches=$sourceAclMatch;sourceTotal=$archive.files.Count;taskMatches=$taskMatch;taskTotal=$archive.tasks.Count;acl=$backupAcl};relay=[ordered]@{status=$last.status;observedAtUtc=$last.observedAtUtc;deviceReads=$last.deviceReadsInitiated;commands=$last.deviceCommandsIssued;bookingWrites=$last.bookingDatabaseWrites};actualDeviceCommands=0;actualChanges=0}|ConvertTo-Json -Depth 7 -Compress
