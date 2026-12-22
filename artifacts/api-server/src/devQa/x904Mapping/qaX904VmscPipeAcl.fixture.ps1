# Disposable Windows pipe DACL and local peer SID fixture; no TCP or SDK.
$ErrorActionPreference='Stop'
$pass=0
function Check([bool]$v,[string]$why){if(-not $v){throw $why};$script:pass++}
$me=[Security.Principal.WindowsIdentity]::GetCurrent().User
$system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$admins=[Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
$network=[Security.Principal.SecurityIdentifier]::new('S-1-5-2')
$everyone=[Security.Principal.SecurityIdentifier]::new('S-1-1-0')
$rights=[IO.Pipes.PipeAccessRights]::FullControl
$sec=[IO.Pipes.PipeSecurity]::new();$sec.SetAccessRuleProtection($true,$false)
$sec.AddAccessRule([IO.Pipes.PipeAccessRule]::new($network,$rights,'Deny'))
foreach($sid in @($me,$system,$admins)|Sort-Object Value -Unique){$sec.AddAccessRule([IO.Pipes.PipeAccessRule]::new($sid,$rights,'Allow'))}
$name='SC_X904_QA_ACL_FIXTURE_'+[guid]::NewGuid().ToString('N')
$server=$null;$client=$null
function Validate-Acl($acl){
 $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
 $allow=@($rules|Where-Object AccessControlType -eq 'Allow')
 $deny=@($rules|Where-Object AccessControlType -eq 'Deny')
 $ids=@($me.Value,$system.Value,$admins.Value)
 return ($acl.AreAccessRulesProtected -and @($allow|Where-Object{$_.IdentityReference.Value -notin $ids}).Count -eq 0 -and @($ids|Where-Object{$_ -notin @($allow.IdentityReference.Value)}).Count -eq 0 -and @($deny|Where-Object{$_.IdentityReference.Value -eq $network.Value -and ($_.PipeAccessRights -band $rights) -eq $rights}).Count -eq 1)
}
try{
 Check (Validate-Acl $sec) 'POLICY_DACL'
 $server=[IO.Pipes.NamedPipeServerStream]::new($name,[IO.Pipes.PipeDirection]::InOut,1,[IO.Pipes.PipeTransmissionMode]::Byte,[IO.Pipes.PipeOptions]::Asynchronous,4096,4096,$sec)
 $actual=$server.GetAccessControl()
 Check (Validate-Acl $actual) 'ACTUAL_DACL'
 $async=$server.BeginWaitForConnection($null,$null)
 $client=[IO.Pipes.NamedPipeClientStream]::new('.',$name,[IO.Pipes.PipeDirection]::InOut,[IO.Pipes.PipeOptions]::None,[Security.Principal.TokenImpersonationLevel]::Identification)
 $client.Connect(1500);Check ($async.AsyncWaitHandle.WaitOne(1500)) 'LOCAL_CONNECT';$server.EndWaitForConnection($async)
 $client.WriteByte(42);$client.Flush();Check ($server.ReadByte() -eq 42) 'SYNTHETIC_BODY'
 $peer=$server.GetImpersonationUserName();$peerSid=([Security.Principal.NTAccount]::new($peer)).Translate([Security.Principal.SecurityIdentifier]).Value
 Check ($peerSid -ceq $me.Value) 'PEER_IDENTITY'
 $server.WriteByte(43);$server.Flush();Check ($client.ReadByte() -eq 43) 'SYNTHETIC_RESPONSE'
 # Mutated descriptors only in memory, never applied to actual pipe.
 $bad=[IO.Pipes.PipeSecurity]::new();$bad.SetSecurityDescriptorBinaryForm($sec.GetSecurityDescriptorBinaryForm());$bad.AddAccessRule([IO.Pipes.PipeAccessRule]::new($everyone,$rights,'Allow'));Check (-not(Validate-Acl $bad)) 'WORLD_DENIED'
 $bad=[IO.Pipes.PipeSecurity]::new();$bad.SetSecurityDescriptorBinaryForm($sec.GetSecurityDescriptorBinaryForm());$bad.RemoveAccessRuleSpecific([IO.Pipes.PipeAccessRule]::new($network,$rights,'Deny'));Check (-not(Validate-Acl $bad)) 'NETWORK_DENY_REQUIRED'
 Check (Validate-Acl ($server.GetAccessControl())) 'DACL_UNCHANGED'
}finally{if($client){$client.Dispose()};if($server){$server.Dispose()}}
[pscustomobject]@{result='VMSC_LOCAL_PIPE_DACL_FIXTURE_PASS';passed=$pass;actualWindowsDaclReadBack=$true;localPeerSidVerified=$true;networkDenyAce=$true;remoteAttemptPerformed=$false;dedicatedServiceInstalled=$false;actualDeviceCommands=0;actualDeployment=$false}|ConvertTo-Json -Compress
