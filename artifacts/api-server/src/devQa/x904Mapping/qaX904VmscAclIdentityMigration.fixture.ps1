# Disposable Windows ACL migration & rollback rehearsal. No operational ACL,
# service registration, account creation, credentials, task, X904 or deployment.
$ErrorActionPreference='Stop'
$pass=0
function Check([bool]$v,[string]$why){if(-not $v){throw $why};$script:pass++}
$me=[Security.Principal.WindowsIdentity]::GetCurrent().User
$system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$admins=[Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
$auth=[Security.Principal.SecurityIdentifier]::new('S-1-5-11')
$fixtureName='SC-X904-DEV-EXCLUSIVE-FIXTURE'
# Windows virtual service SID derivation; source-only fixture name, no account.
$sha=[Security.Cryptography.SHA1]::Create();try{$b=$sha.ComputeHash([Text.Encoding]::Unicode.GetBytes($fixtureName.ToUpperInvariant()))}finally{$sha.Dispose()}
$parts=@(for($i=0;$i -lt 5;$i++){[BitConverter]::ToUInt32($b,$i*4)})
$service=[Security.Principal.SecurityIdentifier]::new(('S-1-5-80-'+($parts -join '-')))
$other=[Security.Principal.SecurityIdentifier]::new('S-1-5-80-123456789-123456790-123456791-123456792-123456793')
Check ($service.Value -ne $other.Value -and $service.Value -match '^S-1-5-80(-\d+){5}$') 'SERVICE_SID_DERIVED'
$root=Join-Path $env:TEMP ('sc-x904-acl-migration-fixture-'+[guid]::NewGuid().ToString('N'))
$operators=@($me.Value,$system.Value,$admins.Value)|Select-Object -Unique
$rootAcl=[Security.AccessControl.DirectorySecurity]::new();$rootAcl.SetOwner($me);$rootAcl.SetAccessRuleProtection($true,$false)
foreach($sid in $operators){$rootAcl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid),'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
[IO.Directory]::CreateDirectory($root,$rootAcl)|Out-Null
$roles=[ordered]@{source='ReadAndExecute';signer='Read';state='Modify'}
$old=@{};$candidate=@{};$hashes=@{}
function FileAcl([string]$role,[bool]$target){
 $a=[Security.AccessControl.FileSecurity]::new();$a.SetAccessRuleProtection($true,$false)
 foreach($sid in $operators){$a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid),'FullControl','Allow'))}
 if($target){$a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($service,[Security.AccessControl.FileSystemRights]$roles[$role],'Allow'))}
 else{$a.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($auth,'Write','Allow'))}
 return $a
}
function PathOf([string]$role){if($role -notin $roles.Keys -or (Split-Path $root -Leaf) -cnotmatch '^sc-x904-acl-migration-fixture-[a-f0-9]{32}$'){throw 'FIXTURE_SCOPE'};return (Join-Path $root ($role+'.bin'))}
function Digest([string]$role){return (Get-FileHash -LiteralPath (PathOf $role)).Hash.ToLowerInvariant()}
function Verify-Target([string]$role){
 $a=Get-Acl -LiteralPath (PathOf $role);$rules=@($a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
 $serviceRules=@($rules|Where-Object{$_.IdentityReference.Value -eq $service.Value -and $_.AccessControlType -eq 'Allow'})
 $expectedMask=[Security.AccessControl.FileSystemRights]$roles[$role] -bor [Security.AccessControl.FileSystemRights]::Synchronize
 return ($a.AreAccessRulesProtected -and $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -in $operators -and $serviceRules.Count -eq 1 -and $serviceRules[0].FileSystemRights -eq $expectedMask -and @($rules|Where-Object{$_.IdentityReference.Value -notin (@($operators)+@($service.Value)) -or $_.AccessControlType -ne 'Allow'}).Count -eq 0)
}
function Classify {
 $states=@(foreach($role in $roles.Keys){$p=PathOf $role;$i=Get-Item -LiteralPath $p -Force;if(($i.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0 -or (Digest $role) -cne $hashes[$role]){throw 'CONTENT_OR_PATH_DRIFT'};$s=(Get-Acl -LiteralPath $p).GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access);if($s -ceq $old[$role]){0}elseif($s -ceq $candidate[$role]){1}else{throw 'ACL_UNKNOWN_DRIFT'}})
 $count=@($states|Where-Object{$_ -eq 1}).Count;for($i=0;$i -lt $states.Count;$i++){if($states[$i] -ne [int]($i -lt $count)){throw 'MIXED_ACL_DRIFT'}};return $count
}
function Dacl([string]$role){return (Get-Acl -LiteralPath (PathOf $role)).GetSecurityDescriptorSddlForm([Security.AccessControl.AccessControlSections]::Access)}
function Set-Exact([string]$role,[string]$sddl){$p=PathOf $role;$a=[Security.AccessControl.FileSecurity]::new();$a.SetSecurityDescriptorSddlForm($sddl,[Security.AccessControl.AccessControlSections]::Access);[IO.File]::SetAccessControl($p,$a)}
function Rollback {
 $count=Classify;$keys=@($roles.Keys);for($i=$count-1;$i -ge 0;$i--){Set-Exact $keys[$i] $old[$keys[$i]];Check ((Classify) -eq $i) 'ROLLBACK_READBACK'}
 Check ((Classify) -eq 0) 'ROLLBACK_ORIGIN'
}
try{
 Check ((Get-Acl -LiteralPath $root).AreAccessRulesProtected) 'ROOT_PROTECTED'
 foreach($role in $roles.Keys){$p=PathOf $role;[IO.File]::WriteAllText($p,('INERT_FIXTURE_'+$role));$hashes[$role]=Digest $role;[IO.File]::SetAccessControl($p,(FileAcl $role $false));$old[$role]=Dacl $role;[IO.File]::SetAccessControl($p,(FileAcl $role $true));Check (Verify-Target $role) ('TARGET_RIGHTS_'+$role);$candidate[$role]=Dacl $role;Set-Exact $role $old[$role]}
 Check ((Classify) -eq 0) 'BASELINE'
 $keys=@($roles.Keys)
 for($stop=0;$stop -le $keys.Count;$stop++){
  for($j=0;$j -lt $stop;$j++){Check ((Classify) -eq $j) 'STAGE_PRECHECK';Set-Exact $keys[$j] $candidate[$keys[$j]];Check ((Classify) -eq ($j+1) -and (Verify-Target $keys[$j])) 'STAGE_READBACK'}
  Check ((Classify) -eq $stop) 'INTERRUPTION_BOUNDARY';Rollback
 }
 # Unknown ACL must fail before overwriting any other member.
 Set-Exact 'source' $candidate.source
 $bad=FileAcl 'state' $false;$bad.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($other,'Read','Allow'));[IO.File]::SetAccessControl((PathOf 'state'),$bad)
 $drift=(Dacl 'state');$rejected=$false;try{Rollback}catch{if($_.Exception.Message -eq 'ACL_UNKNOWN_DRIFT'){$rejected=$true}else{throw}}
 Check ($rejected -and (Dacl 'source') -ceq $candidate.source -and (Dacl 'state') -ceq $drift) 'UNKNOWN_ACL_NOT_OVERWRITTEN'
 Set-Exact 'state' $old.state;Rollback
 [IO.File]::WriteAllText((PathOf 'signer'),'SYNTHETIC_DRIFT');$rejected=$false;try{Rollback}catch{if($_.Exception.Message -eq 'CONTENT_OR_PATH_DRIFT'){$rejected=$true}else{throw}}
 Check ($rejected -and [IO.File]::ReadAllText((PathOf 'signer')) -eq 'SYNTHETIC_DRIFT') 'CONTENT_DRIFT_NOT_OVERWRITTEN'
}finally{Remove-Item -LiteralPath $root -Recurse -Force}
Check (-not(Test-Path -LiteralPath $root)) 'TEMP_CLEANUP'
[pscustomobject]@{result='VMSC_ACL_IDENTITY_MIGRATION_FIXTURE_PASS';passed=$pass;roles=3;boundaries=4;virtualServiceSidDerived=$true;actualServiceInstalled=$false;actualServiceTokenVerified=$false;operationalAclChanged=0;actualDeviceCommands=0;actualDeployment=$false}|ConvertTo-Json -Compress
