# Source-only local Windows pipe boundary. Random fixture names only.
# No real service installation, credential, task, device SDK, TCP listener,
# remote probe, or operational ACL mutation.
$ErrorActionPreference='Stop'
$pass=0
function Check([bool]$v,[string]$why){if(-not $v){throw $why};$script:pass++}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class ScX904FixturePipe {
 [StructLayout(LayoutKind.Sequential)]
 private struct SA {public int Length; public IntPtr Descriptor; public int Inherit;}
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
 private static extern SafePipeHandle CreateNamedPipe(string name,uint open,uint mode,uint max,uint outSize,uint inSize,uint timeout,ref SA sa);
 public static SafePipeHandle Create(string name,byte[] descriptor) {
  if(!System.Text.RegularExpressions.Regex.IsMatch(name,@"^SC_X904_NATIVE_FIXTURE_[a-f0-9]{32}$"))throw new ArgumentException("FIXTURE_NAME");
  IntPtr ptr=Marshal.AllocHGlobal(descriptor.Length);
  try {
   Marshal.Copy(descriptor,0,ptr,descriptor.Length);
   SA sa=new SA{Length=Marshal.SizeOf(typeof(SA)),Descriptor=ptr,Inherit=0};
   // DUPLEX | FIRST_PIPE_INSTANCE | OVERLAPPED; byte mode | REJECT_REMOTE_CLIENTS.
   SafePipeHandle h=CreateNamedPipe(@"\\.\pipe\"+name,0x40080003,0x00000008,1,4096,4096,1000,ref sa);
   if(h.IsInvalid){int e=Marshal.GetLastWin32Error();h.Dispose();throw new System.ComponentModel.Win32Exception(e);}
   return h;
  }finally{Marshal.FreeHGlobal(ptr);}
 }
}
'@
$me=[Security.Principal.WindowsIdentity]::GetCurrent().User
$system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$network=[Security.Principal.SecurityIdentifier]::new('S-1-5-2')
$world=[Security.Principal.SecurityIdentifier]::new('S-1-1-0')
# This SID represents a synthetic service identity only; no account created.
$fixtureService=[Security.Principal.SecurityIdentifier]::new('S-1-5-80-123456789-123456790-123456791-123456792-123456793')
$rights=[IO.Pipes.PipeAccessRights]::FullControl
$sec=[IO.Pipes.PipeSecurity]::new();$sec.SetOwner($me);$sec.SetAccessRuleProtection($true,$false)
$sec.AddAccessRule([IO.Pipes.PipeAccessRule]::new($network,$rights,'Deny'))
$allowIds=@($me.Value,$system.Value,$fixtureService.Value)|Select-Object -Unique
foreach($sid in $allowIds){$sec.AddAccessRule([IO.Pipes.PipeAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid),$rights,'Allow'))}
function Validate-Dacl($a){
 $rules=@($a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]));$allows=@($rules|Where-Object AccessControlType -eq 'Allow');$denies=@($rules|Where-Object AccessControlType -eq 'Deny')
 return ($a.AreAccessRulesProtected -and $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -eq $me.Value -and $allows.Count -eq $allowIds.Count -and @($allows|Where-Object{$_.IdentityReference.Value -notin $allowIds -or ($_.PipeAccessRights -band $rights) -ne $rights}).Count -eq 0 -and @($allowIds|Where-Object{$_ -notin @($allows.IdentityReference.Value)}).Count -eq 0 -and $denies.Count -eq 1 -and $denies[0].IdentityReference.Value -eq $network.Value -and ($denies[0].PipeAccessRights -band $rights) -eq $rights)
}
function Test-Peer([string]$expected,[bool]$shouldAccept){
 $name='SC_X904_NATIVE_FIXTURE_'+[guid]::NewGuid().ToString('N')
 $handle=$null;$server=$null;$client=$null
 try{
  $handle=[ScX904FixturePipe]::Create($name,$sec.GetSecurityDescriptorBinaryForm())
  Check (-not $handle.IsInvalid) 'NATIVE_REMOTE_REJECT_CREATE'
  $server=[IO.Pipes.NamedPipeServerStream]::new([IO.Pipes.PipeDirection]::InOut,$true,$false,$handle)
  Check (Validate-Dacl ($server.GetAccessControl())) 'KERNEL_DACL_READBACK'
  $duplicate=$false;try{$h2=[ScX904FixturePipe]::Create($name,$sec.GetSecurityDescriptorBinaryForm());$h2.Dispose()}catch{$duplicate=$true};Check $duplicate 'FIRST_INSTANCE_COLLISION_DENIED'
  $async=$server.BeginWaitForConnection($null,$null)
  $client=[IO.Pipes.NamedPipeClientStream]::new('.',$name,[IO.Pipes.PipeDirection]::InOut,[IO.Pipes.PipeOptions]::None,[Security.Principal.TokenImpersonationLevel]::Identification)
  $client.Connect(1500);Check ($async.AsyncWaitHandle.WaitOne(1500)) 'CONNECT';$server.EndWaitForConnection($async)
  # Read one challenge byte only, then authenticate the actual local peer.
  $client.WriteByte(42);$client.Flush();Check ($server.ReadByte() -eq 42) 'CHALLENGE'
  $peer=([Security.Principal.NTAccount]::new($server.GetImpersonationUserName())).Translate([Security.Principal.SecurityIdentifier]).Value
  Check ($peer -ceq $me.Value) 'PEER_SID_READBACK'
  $authorized=$peer -ceq $expected;Check ($authorized -eq $shouldAccept) 'EXACT_PEER_POLICY'
  # The single byte response is synthetic, not device ACK or SDK dispatch.
  $bodyCount=0;if($authorized){$bodyCount++;$server.WriteByte(43)}else{$server.WriteByte(0)};$server.Flush()
  Check ($bodyCount -eq [int]$shouldAccept) 'BODY_AFTER_PEER_AUTH'
  Check ($client.ReadByte() -eq $(if($shouldAccept){43}else{0})) 'SYNTHETIC_RESPONSE'
  Check (Validate-Dacl ($server.GetAccessControl())) 'DACL_STABLE'
 }finally{if($client){$client.Dispose()};if($server){$server.Dispose()}elseif($handle){$handle.Dispose()}}
}
Check (Validate-Dacl $sec) 'CANDIDATE_DACL'
$bad=[IO.Pipes.PipeSecurity]::new();$bad.SetSecurityDescriptorBinaryForm($sec.GetSecurityDescriptorBinaryForm());$bad.AddAccessRule([IO.Pipes.PipeAccessRule]::new($world,$rights,'Allow'));Check (-not(Validate-Dacl $bad)) 'WORLD_ACCESS_DENIED'
$bad=[IO.Pipes.PipeSecurity]::new();$bad.SetSecurityDescriptorBinaryForm($sec.GetSecurityDescriptorBinaryForm());$bad.RemoveAccessRuleSpecific([IO.Pipes.PipeAccessRule]::new($network,$rights,'Deny'));Check (-not(Validate-Dacl $bad)) 'NETWORK_DENY_REQUIRED'
Test-Peer $me.Value $true
Test-Peer $fixtureService.Value $false
[pscustomobject]@{result='VMSC_NATIVE_EXCLUSIVE_PIPE_FIXTURE_PASS';passed=$pass;kernelDaclReadback=$true;nativeRejectRemoteFlag=$true;firstInstanceFlag=$true;exactLocalPeerSid=$true;wrongServiceSidDenied=$true;remoteAttemptPerformed=$false;realServiceInstalled=$false;nodeAdapterIntegrated=$false;actualCommands=0;actualDeployment=$false}|ConvertTo-Json -Compress
