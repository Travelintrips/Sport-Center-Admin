# One frame, native local-only pipe, exact peer SID, fixed fixture stdio bridge.
param([string]$Name,[ValidateSet('CURRENT','WRONG_FIXTURE_SERVICE')][string]$Peer)
$ErrorActionPreference='Stop'
if($Name -cnotmatch '^SC_X904_NATIVE_FIXTURE_[a-f0-9]{32}$'){throw 'FIXTURE_NAME'}
$src=Join-Path $PSScriptRoot 'qaX904VmscExclusivePipe.fixture.ps1'
if((Get-FileHash -LiteralPath $src).Hash.ToLowerInvariant() -cne '7ef9e346737b559a7a489fd29071553da100f729ef733a868dd0db9baba40fad'){throw 'SOURCE_HASH'}
# Extract only the pinned literal C# definition. Never run the prior test.
$tokens=$null;$errors=$null;$ast=[Management.Automation.Language.Parser]::ParseFile($src,[ref]$tokens,[ref]$errors)
$cmd=@($ast.FindAll({param($x)$x -is [Management.Automation.Language.CommandAst] -and $x.GetCommandName() -eq 'Add-Type'},$true))
if($errors.Count -ne 0 -or $cmd.Count -ne 1 -or $cmd[0].CommandElements.Count -ne 3 -or $cmd[0].CommandElements[2] -isnot [Management.Automation.Language.StringConstantExpressionAst]){throw 'PINNED_AST'}
Add-Type -TypeDefinition $cmd[0].CommandElements[2].Value
$me=[Security.Principal.WindowsIdentity]::GetCurrent().User
$system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$network=[Security.Principal.SecurityIdentifier]::new('S-1-5-2')
$wrong=[Security.Principal.SecurityIdentifier]::new('S-1-5-80-123456789-123456790-123456791-123456792-123456793')
$sec=[IO.Pipes.PipeSecurity]::new();$sec.SetOwner($me);$sec.SetAccessRuleProtection($true,$false)
$rights=[IO.Pipes.PipeAccessRights]::FullControl
$sec.AddAccessRule([IO.Pipes.PipeAccessRule]::new($network,$rights,'Deny'))
$allow=@($me.Value,$system.Value,$wrong.Value)|Select-Object -Unique
foreach($sid in $allow){$sec.AddAccessRule([IO.Pipes.PipeAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid),$rights,'Allow'))}
$handle=$null;$server=$null
try{
 $handle=[ScX904FixturePipe]::Create($Name,$sec.GetSecurityDescriptorBinaryForm())
 $server=[IO.Pipes.NamedPipeServerStream]::new([IO.Pipes.PipeDirection]::InOut,$true,$false,$handle)
 $a=$server.GetAccessControl();$rules=@($a.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
 if(-not $a.AreAccessRulesProtected -or $a.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $me.Value -or @($rules|Where-Object{$_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin $allow}).Count -ne 0 -or @($rules|Where-Object{$_.AccessControlType -eq 'Deny' -and $_.IdentityReference.Value -eq $network.Value -and ($_.PipeAccessRights -band $rights) -eq $rights}).Count -ne 1){throw 'KERNEL_DACL'}
 $async=$server.BeginWaitForConnection($null,$null);[Console]::WriteLine('READY')
 if(-not $async.AsyncWaitHandle.WaitOne(8000)){throw 'CONNECT_TIMEOUT'};$server.EndWaitForConnection($async)
 # Consume only a bounded authentication challenge byte before checking peer.
 if($server.ReadByte() -ne 42){throw 'CHALLENGE'}
 $sid=([Security.Principal.NTAccount]::new($server.GetImpersonationUserName())).Translate([Security.Principal.SecurityIdentifier]).Value
 $expect=if($Peer -eq 'CURRENT'){$me.Value}else{$wrong.Value}
 if($sid -cne $expect){$server.WriteByte(0);$server.Flush();[Console]::WriteLine('DENIED_PEER');return}
 $server.WriteByte(43);$server.Flush()
 $buf=[Collections.Generic.List[byte]]::new()
 while($true){$b=$server.ReadByte();if($b -lt 0){throw 'TRUNCATED'};if($b -eq 10){break};if($buf.Count -ge 16384){throw 'FRAME_LIMIT'};$buf.Add([byte]$b)}
 [Console]::WriteLine('FRAME:'+ [Convert]::ToBase64String($buf.ToArray()))
 $response=[Console]::ReadLine();if($null -eq $response -or $response.Length -gt 22000){throw 'RESPONSE_LIMIT'}
 $out=[Convert]::FromBase64String($response);if($out.Length -gt 16384){throw 'RESPONSE_LIMIT'}
 $server.Write($out,0,$out.Length);$server.WriteByte(10);$server.Flush()
}finally{if($server){$server.Dispose()}elseif($handle){$handle.Dispose()}}
