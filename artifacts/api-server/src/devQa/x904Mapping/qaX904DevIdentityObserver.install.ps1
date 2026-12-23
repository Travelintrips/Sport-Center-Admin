param([Parameter(Mandatory=$true)][string]$Stage,[Parameter(Mandatory=$true)][string]$OperatorSid)
# Only a newly-created DEV service and dedicated directory. Never modifies
# existing gateway, worker, observer, ACL, task, network, device or PROD.
$ErrorActionPreference='Stop'
$name='SC-X904-DEV-Identity-Observer'
$root=Join-Path $env:ProgramData $name
$serviceAccount='NT SERVICE\'+$name
$serviceCreated=$false;$rootCreated=$false;$success=$false
if((Split-Path $Stage -Leaf) -cnotmatch '^sc-x904-dev-identity-992-[a-f0-9]+$'){throw 'STAGE_SCOPE'}
$identity=[Security.Principal.WindowsIdentity]::GetCurrent();$principal=[Security.Principal.WindowsPrincipal]::new($identity)
if(-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'ADMIN_TOKEN_REQUIRED'}
$operator=[Security.Principal.SecurityIdentifier]::new($OperatorSid)
if($operator.Value -ne $identity.User.Value){throw 'OPERATOR_TOKEN_MISMATCH'}
if((Get-Service -Name $name -ErrorAction SilentlyContinue) -or (Test-Path -LiteralPath $root)){throw 'EXISTING_DEV_SERVICE_OR_ROOT_HOLD'}
$sourcePath=Join-Path $Stage 'qaX904DevIdentityObserver.cs'
$sourceHash='2a86c6676ad73e435b25a5dafe49eb1497260642ecfb7727616a84deddcd7547'
$src=[IO.File]::ReadAllBytes($sourcePath)
function Sha([byte[]]$b){$h=[Security.Cryptography.SHA256]::Create();try{[BitConverter]::ToString($h.ComputeHash($b)).Replace('-','').ToLowerInvariant()}finally{$h.Dispose()}}
if((Sha $src) -cne $sourceHash){throw 'SERVICE_SOURCE_HASH'}
$h=[Security.Cryptography.SHA1]::Create();try{$b=$h.ComputeHash([Text.Encoding]::Unicode.GetBytes($name.ToUpperInvariant()))}finally{$h.Dispose()}
$parts=@(for($i=0;$i -lt 5;$i++){[BitConverter]::ToUInt32($b,$i*4)})
$serviceSid=[Security.Principal.SecurityIdentifier]::new(('S-1-5-80-'+($parts -join '-')))
$admins=[Security.Principal.SecurityIdentifier]::new('S-1-5-32-544');$system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
function New-PrivateDirectory([string]$p,[string]$role){
 $acl=[Security.AccessControl.DirectorySecurity]::new();$acl.SetOwner($admins);$acl.SetAccessRuleProtection($true,$false)
 foreach($sid in @($admins,$system)){$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))}
 $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($operator,'ReadAndExecute','ContainerInherit,ObjectInherit','None','Allow'))
 if($role -ne 'audit'){$rights=if($role -eq 'state'){'Modify'}else{'ReadAndExecute'};$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($serviceSid,$rights,'ContainerInherit,ObjectInherit','None','Allow'))}
 [IO.Directory]::CreateDirectory($p,$acl)|Out-Null
 $a=Get-Acl -LiteralPath $p;if(-not $a.AreAccessRulesProtected -or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $admins.Value){throw 'CUSTODY_ACL'}
 $allowed=@($admins.Value,$system.Value,$operator.Value);if($role -ne 'audit'){$allowed+=@($serviceSid.Value)}
 if(@($a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])|Where-Object{$_.IdentityReference.Value -notin $allowed -or $_.AccessControlType -ne 'Allow'}).Count){throw 'CUSTODY_ACE'}
}
try{
 New-PrivateDirectory $root 'root';$rootCreated=$true
 foreach($role in @('bin','input','state','audit')){New-PrivateDirectory (Join-Path $root $role) $role}
 $cs=Join-Path $root 'bin\observer.cs';[IO.File]::WriteAllBytes($cs,$src)
 $exe=Join-Path $root 'bin\observer.exe';$csc=Join-Path $env:windir 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
 & $csc /nologo /target:exe "/out:$exe" /reference:System.ServiceProcess.dll /reference:System.Web.Extensions.dll $cs
 if($LASTEXITCODE -ne 0 -or -not(Test-Path -LiteralPath $exe)){throw 'COMPILE_FAILED'}
 $source='C:\SportCenter-X904-Gateway\scripts\x904-access-snapshot-readonly.ps1'
 $snapshot='C:\SportCenter-X904-Gateway\logs\x904-access-snapshot-pending.json'
 $sourceDigest=(Get-FileHash -LiteralPath $source).Hash.ToLowerInvariant()
 if($sourceDigest -cne '44bf88136fabffd6d8ff480afb33cf1efef1dde933d7a35c03182cdf8d7cb16b'){throw 'SNAPSHOT_SOURCE_DRIFT'}
 $before=Get-Item -LiteralPath $snapshot;$digest=(Get-FileHash -LiteralPath $snapshot).Hash.ToLowerInvariant();$after=Get-Item -LiteralPath $snapshot
 if($before.LastWriteTimeUtc -ne $after.LastWriteTimeUtc -or $before.Length -ne $after.Length){throw 'SNAPSHOT_CHANGED_DURING_READ'}
 $now=[datetime]::UtcNow;$age=($now-$after.LastWriteTimeUtc).TotalSeconds
 $payload=[ordered]@{schema='SC_X904_DEV_IDENTITY_METADATA_V1';sourceSerialGuardVerified=$true;sourceDigest=$sourceDigest;snapshotDigest=$digest;capturedAtUtc=$now.ToString('o');snapshotAgeSeconds=$age;observerReceiptDigest='4c34cb3563c624a4da5811884b2c800e27be3663a29f88374fd2b3e8c34d27ee';actualMachineSerialSigned=$false;actualPeerEndpointSigned=$false}
 $input=Join-Path $root 'input\observation.json';[IO.File]::WriteAllText($input,($payload|ConvertTo-Json -Compress),[Text.UTF8Encoding]::new($false))
 $output=Join-Path $root 'state\status.json'
 & sc.exe create $name 'binPath=' $exe 'start=' 'demand' 'obj=' $serviceAccount
 if($LASTEXITCODE -ne 0){throw 'SC_CREATE_FAILED'};$serviceCreated=$true
 & sc.exe sidtype $name unrestricted;if($LASTEXITCODE -ne 0){throw 'SC_SIDTYPE_FAILED'}
 Start-Service -Name $name
 $end=[datetime]::UtcNow.AddSeconds(15);while(-not(Test-Path -LiteralPath $output) -and [datetime]::UtcNow -lt $end){Start-Sleep -Milliseconds 200}
 if(-not(Test-Path -LiteralPath $output)){throw 'STATUS_MISSING'}
 $q=Get-Content -LiteralPath $output -Raw|ConvertFrom-Json
 $w=Get-CimInstance Win32_Service -Filter "Name='$name'"
 if($w.State -ne 'Running' -or $w.StartMode -ne 'Manual' -or $w.StartName -ne $serviceAccount -or $w.ProcessId -ne $q.processId -or $q.serviceTokenMatched -ne $true -or $q.inputWriteDenied -ne $true -or $q.inputDigest -cne (Get-FileHash -LiteralPath $input).Hash.ToLowerInvariant() -or $q.deviceCommands -ne 0 -or $q.deviceConnections -ne 0 -or $q.bookingWrites -ne 0 -or $q.workerActivated -ne $false -or $q.status -ne 'HOLD_ACTUAL_BINDING'){throw 'SERVICE_READBACK_FAILED'}
 $summary=[ordered]@{result='DEV_ISOLATED_SERVICE_IDENTITY_PASS';approvalPr=992;approvalHead='4aaddb34632d9adf686e024537b857fa60543371';reviewId=6475868874;serviceName=$name;state=$w.State;startMode=$w.StartMode;serviceIdentityMatched=$true;serviceTokenMatched=$q.serviceTokenMatched;inputWriteDenied=$q.inputWriteDenied;serviceOutputReadback=$true;sourceHash=$sourceHash;binaryHash=(Get-FileHash -LiteralPath $exe).Hash.ToLowerInvariant();snapshotAgeSeconds=$age;actualMachineSerialSigned=$false;actualPeerEndpointSigned=$false;actualBinding='HOLD';deviceCommands=0;workerActivated=$false;prodChanged=$false;actualOperationalAclChanged=0}
 [IO.File]::WriteAllText((Join-Path $root 'audit\install.json'),($summary|ConvertTo-Json -Compress),[Text.UTF8Encoding]::new($false))
 $success=$true
 $summary|ConvertTo-Json -Compress
}finally{
 if(-not $success){
  if($serviceCreated){Stop-Service -Name $name -ErrorAction SilentlyContinue;& sc.exe delete $name|Out-Null}
  if($rootCreated -and (Test-Path -LiteralPath $root)){Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue}
 }
}
