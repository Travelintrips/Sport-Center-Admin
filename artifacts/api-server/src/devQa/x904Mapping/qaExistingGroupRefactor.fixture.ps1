# SOURCE-ONLY actual legacy extraction into a mock-only function. The original
# script is NEVER invoked. No file modifications, no SDK/COM/network/DB calls.
param([switch]$LibraryOnly)
$ErrorActionPreference='Stop'
$path='C:\SportCenter-X904-Gateway\migration\x904-vmsc-group-executor-stage.ps1'
$hash=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
if($hash -cne '5804c5b7d92c2d7c009b2b15ed028acaf9d3062d2735e9f9ee9953d2b7b947c0'){throw 'SOURCE_DRIFT'}
$l=Get-Content -LiteralPath $path
if($l.Count -ne 126 -or $l[14] -notmatch 'Console.*ReadToEnd' -or $l[30] -notmatch 'X904_VMSC_PRIMARY_SYNC' -or $l[50] -notmatch 'ComObject' -or $l[98] -notmatch 'SetUserGroup' -or $l[114] -notmatch 'readBackConfirmed'){throw 'ANCHOR_DRIFT'}
class X904MockOnlySdk {
 [int]$Group=2
 [int]$Writes=0
 [int]$Reads=0
 [int]$UnlockReads=0
 [int]$Cursor=0
 [bool]$Connected=$false
 [bool]$Disconnected=$false
 [bool]$ConnectOk=$true
 [bool]$RosterOk=$true
 [bool]$UnlockUnsafe=$false
 [bool]$UnlockReadFail=$false
 [bool]$SetOk=$true
 [bool]$PostReadFail=$false
 [bool]$InitialReadFail=$false
 [bool]$PostIdentityChanged=$false
 [bool]$TargetChanged=$false
 [bool]$Enabled=$true
 [int]$Role=0
 [bool]ConnectFixture(){ $this.Connected=$this.ConnectOk; return $this.Connected }
 [bool]ReadAllUserID([int]$machine){$this.Cursor=0;return $this.RosterOk}
 [bool]SSR_GetAllUserInfo([int]$machine,[ref]$pin,[ref]$name,[ref]$pw,[ref]$role,[ref]$enabled){
  $this.Cursor++
  if($this.Cursor -gt 2){return $false}
  if($this.Cursor -eq 1){$pin.Value='999';$name.Value=if($this.TargetChanged){'WRONG'}else{'QA-FIXTURE'};$role.Value=$this.Role;$enabled.Value=$this.Enabled}
  else{$pin.Value='998';$name.Value='OTHER-FIXTURE';$role.Value=0;$enabled.Value=$true}
  $pw.Value='';return $true
 }
 [bool]GetUserGroup([int]$machine,[int]$pin,[ref]$g){$this.Reads++;if($this.InitialReadFail -or ($this.Writes -gt 0 -and $this.PostReadFail)){return $false};$g.Value=$this.Group;return $true}
 [bool]SSR_GetUnLockGroup([int]$machine,[int]$i,[ref]$a,[ref]$b,[ref]$c,[ref]$d,[ref]$e){
  $this.UnlockReads++;if($this.UnlockReadFail){return $false};$a.Value=1;$b.Value=0;$c.Value=0;$d.Value=0;$e.Value=0;if($this.UnlockUnsafe){$b.Value=2};return $true
 }
 [bool]SetUserGroup([int]$machine,[int]$pin,[int]$desired){$this.Writes++;if(-not $this.SetOk){return $false};$this.Group=$desired;return $true}
 [bool]SSR_GetUserInfo([int]$machine,[string]$pin,[ref]$name,[ref]$pw,[ref]$role,[ref]$enabled){$name.Value=if($this.PostIdentityChanged){'WRONG'}else{'QA-FIXTURE'};$pw.Value='';$role.Value=$this.Role;$enabled.Value=$this.Enabled;return $true}
 [void]Disconnect(){$this.Disconnected=$true;$this.Connected=$false}
}
# Build in-memory candidate from exact audited source, replacing every real
# transport/attestor/mutex/console boundary. Secret-bearing config lines omitted.
$code=@(
 'param([string]$InputJson,[X904MockOnlySdk]$MockSdk,$FixtureProof,[bool]$FixtureOwned,[bool]$ExecuteClaimed,[datetime]$FixtureNow)'
 '$ErrorActionPreference=''Stop''; $zk=$null;$connected=$false'
 $l[4]
 ($l[5..12] -replace '\[DateTime\]::UtcNow.AddHours\(7\)','$FixtureNow.AddHours(7)')
 'try {'
 '  Require $FixtureOwned ''FIXTURE_LOCK_REQUIRED'''
 '  $raw=$InputJson'
 $l[15..17]
 '  Require ($cfg.fixtureOnly -eq $true -and $cfg.sendEnabled -ceq ''false'' -and $cfg.userWriteEnabled -ceq ''true'') ''FIXTURE_CONFIG_REQUIRED'''
 $l[19..23]
 '  if(-not $ExecuteClaimed){return [pscustomobject]@{dryRun=$true;readBackConfirmed=$false;errorCode=$null}}'
 $l[29]
 '  $proof=$FixtureProof; $proofExit=0'
 $l[45..49]
 '  $zk=$MockSdk; $connected=$zk.ConnectFixture()'
 $l[55..94]
 # For QA a no-op is not a transition ACK. Retain source group policy checks.
 '  Require ($before -ne $desired) ''QA_TRANSITION_REQUIRED'''
 $l[95..113]
 '  Require $verifyEnabled ''QA_ENABLED_STATE_CHANGED'''
 '  return [pscustomobject]@{readBackConfirmed=$true;deviceUid=[int]$cmd.payload.expectedUid;beforeCount=$count;afterCount=$count;beforeGroup=$before;afterGroup=$after;enabledAfter=[bool]$verifyEnabled;accessBlockedByGroup=($after -eq 2);errorCode=$null}'
 '} catch {'
 $l[116..117]
 '  return [pscustomobject]@{readBackConfirmed=$false;errorCode=$code}'
 '} finally {if($connected){$zk.Disconnect()}}'
) -join [Environment]::NewLine
# Remove only fixture sleeps; preserve retry counts and all readback predicates.
$code=$code.Replace('Start-Sleep -Milliseconds 200','Out-Null')
$t=$null;$err=$null;$ast=[Management.Automation.Language.Parser]::ParseInput($code,[ref]$t,[ref]$err)
if($err.Count -ne 0){throw 'REFACTOR_AST'}
$allowed=@('Require','NormalizeName','AssertGymPaidActivationOpen','ConvertFrom-Json','Out-Null')
$unknown=@($ast.FindAll({param($a)$a -is [Management.Automation.Language.CommandAst]},$true)|Where-Object {$_.GetCommandName() -notin $allowed})
if($unknown.Count -ne 0 -or $code -match 'ComObject|Connect_Net|SetCommPassword|Console|Global\\|Invoke-Expression|Start-Process|\$node\b|\$attestor\b|\bpsql\b|\bexit\b'){throw 'REAL_IO_BOUNDARY_REMAINS'}
# Invoke only transformed, parsed, allowlisted mock function in memory.
$fn=[scriptblock]::Create($code)
function New-Settings([string]$action='ACTIVATE_USER'){
 [ordered]@{fixtureOnly=$true;sendEnabled='false';userWriteEnabled='true';manualAccessEnabled='true';command=[ordered]@{commandType=$action;deviceSerial='TDBD234200545';commandId=[guid]::NewGuid().ToString();leaseToken=[guid]::NewGuid().ToString();userPin='999';payload=[ordered]@{expectedUid=1234;expectedName='QA-FIXTURE';source='AUTO_NONMEMBER_GYM_12H'}}}
}
function New-Proof { [pscustomobject]@{uidAttestedByWorker=$true;verifiedUid=1234;verifiedPin='999';verifiedName='QA-FIXTURE';userCount=2} }
$clock=[datetime]::SpecifyKind([datetime]'2026-12-22T11:00:00',[DateTimeKind]::Utc);$pass=0
function Run-Case($cfg,$sdk,$proof,$own=$true,$exec=$true,$now=$clock){& $fn ($cfg|ConvertTo-Json -Depth 6 -Compress) $sdk $proof $own $exec $now}
function Assert-Fail($r,$sdk,[string]$code,[int]$writes=0){if($r.readBackConfirmed -ne $false -or $r.errorCode -cne $code -or $sdk.Writes -ne $writes -or $sdk.Connected){throw ('UNEXPECTED_FIXTURE_RESULT_'+$code)}}
if($LibraryOnly){return}
$s=[X904MockOnlySdk]::new();$r=Run-Case (New-Settings) $s (New-Proof);if(-not $r.readBackConfirmed -or $r.beforeGroup -ne 2 -or $r.afterGroup -ne 1 -or $s.Writes -ne 1 -or -not $s.Disconnected){throw 'ACTIVATION_FIXTURE'};$pass++
$s=[X904MockOnlySdk]::new();$s.Group=1;$r=Run-Case (New-Settings 'SUSPEND_USER') $s (New-Proof);if(-not $r.readBackConfirmed -or $r.afterGroup -ne 2 -or $s.UnlockReads -ne 10 -or $s.Writes -ne 1 -or -not $s.Disconnected){throw 'SUSPEND_FIXTURE'};$pass++
$s=[X904MockOnlySdk]::new();$r=Run-Case (New-Settings) $s (New-Proof) $false;Assert-Fail $r $s 'FIXTURE_LOCK_REQUIRED';$pass++
$s=[X904MockOnlySdk]::new();$r=Run-Case (New-Settings) $s (New-Proof) $true $false;if(-not $r.dryRun -or $r.readBackConfirmed -or $s.Writes -ne 0){throw 'DRY_RUN'};$pass++
$s=[X904MockOnlySdk]::new();$cfg=New-Settings;$cfg.manualAccessEnabled='false';Assert-Fail (Run-Case $cfg $s (New-Proof)) $s 'MANUAL_ACCESS_DISABLED';$pass++
$s=[X904MockOnlySdk]::new();$cfg=New-Settings;$cfg.command.leaseToken='invalid';$r=Run-Case $cfg $s (New-Proof);if($r.readBackConfirmed -ne $false -or $s.Writes -ne 0){throw 'LEASE_SHAPE'};$pass++
$s=[X904MockOnlySdk]::new();$p=New-Proof;$p.verifiedUid=555;Assert-Fail (Run-Case (New-Settings) $s $p) $s 'UID_ATTESTATION_REQUIRED';$pass++
$s=[X904MockOnlySdk]::new();$s.TargetChanged=$true;Assert-Fail (Run-Case (New-Settings) $s (New-Proof)) $s 'TARGET_CHANGED_REVIEW_REQUIRED';$pass++
$s=[X904MockOnlySdk]::new();$s.InitialReadFail=$true;Assert-Fail (Run-Case (New-Settings) $s (New-Proof)) $s 'GROUP_READ_FAILED';if($s.Reads -ne 3){throw 'READ_RETRY'};$pass++
$s=[X904MockOnlySdk]::new();$s.Group=1;Assert-Fail (Run-Case (New-Settings) $s (New-Proof)) $s 'QA_TRANSITION_REQUIRED';$pass++
$s=[X904MockOnlySdk]::new();$s.Group=1;$s.UnlockUnsafe=$true;Assert-Fail (Run-Case (New-Settings 'SUSPEND_USER') $s (New-Proof)) $s 'SUSPEND_GROUP_CAN_UNLOCK';$pass++
$s=[X904MockOnlySdk]::new();$s.Group=1;$s.UnlockReadFail=$true;Assert-Fail (Run-Case (New-Settings 'SUSPEND_USER') $s (New-Proof)) $s 'UNLOCK_COMBINATION_READ_FAILED';if($s.UnlockReads -ne 3){throw 'UNLOCK_RETRY'};$pass++
$s=[X904MockOnlySdk]::new();$s.SetOk=$false;Assert-Fail (Run-Case (New-Settings) $s (New-Proof)) $s 'SET_GROUP_FAILED' 1;$pass++
$s=[X904MockOnlySdk]::new();$s.PostReadFail=$true;Assert-Fail (Run-Case (New-Settings) $s (New-Proof)) $s 'GROUP_READBACK_MISMATCH' 1;$pass++
$s=[X904MockOnlySdk]::new();$s.PostIdentityChanged=$true;Assert-Fail (Run-Case (New-Settings) $s (New-Proof)) $s 'POST_WRITE_IDENTITY_CHANGED' 1;$pass++
$s=[X904MockOnlySdk]::new();Assert-Fail (Run-Case (New-Settings) $s (New-Proof) $true $true ([datetime]::SpecifyKind([datetime]'2026-12-22T17:00:00',[DateTimeKind]::Utc))) $s 'GYM_CLOSED';$pass++
[pscustomobject]@{result='ACTUAL_SOURCE_MOCK_REFACTOR_PASS';sourceHash=$hash;candidateAstErrors=0;passed=$pass;actualDeviceCommands=0;physicalAcceptance=$false;sourceFileModified=$false}|ConvertTo-Json -Compress
