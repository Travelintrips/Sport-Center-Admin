# Read-only fail-closed VMSC release preflight: never starts a task or touches the device.
param(
 [string]$GatewayRoot = 'C:\SportCenter-X904-Gateway',
 [string]$ExpectedUploaderSha256 = '8153FD65B4DAA33D02CE7608DD3636B7DA63326B289C44ADED98A2FA1A13CA55',
 [string]$ExpectedWrapperSha256 = 'C7A9146569E3AB79B2868CE81BFACA06B09B72EC7A789471F733EF3369D0C5C1',
 [switch]$FixtureMode
)
$ErrorActionPreference='Stop'
$checks=[ordered]@{}
function Get-X904FileSha256 {
 param([Parameter(Mandatory=$true)][string]$Path)
 $stream=[System.IO.File]::OpenRead($Path)
 $sha=[System.Security.Cryptography.SHA256]::Create()
 try { return ([BitConverter]::ToString($sha.ComputeHash($stream))).Replace('-','') }
 finally { $sha.Dispose(); $stream.Dispose() }
}
$stage='resolve_paths'
try {
 $u=Join-Path $GatewayRoot 'migration\x904-almano-prod-sync.mjs'
 $w=Join-Path $GatewayRoot 'migration\run-vmsc-auto-prod.ps1'
 $helper=Join-Path $GatewayRoot 'migration\x904-vmsc-lan-freshness.mjs'
 $markerHelper=Join-Path $GatewayRoot 'migration\x904-vmsc-marker.mjs'
 $deviceAuthHelper=Join-Path $GatewayRoot 'migration\x904-vmsc-device-auth.mjs'
 $resultContract=Join-Path $GatewayRoot 'migration\x904-vmsc-result-contract.psm1'
 $envFile=Join-Path $GatewayRoot '.env'
 $stage='verify_gateway_root'
 $checks['gateway_root_exists']=(Test-Path -LiteralPath $GatewayRoot -PathType Container)
 $checks['uploader_file_exists']=(Test-Path -LiteralPath $u -PathType Leaf)
 $checks['wrapper_file_exists']=(Test-Path -LiteralPath $w -PathType Leaf)
 $checks['env_file_exists']=(Test-Path -LiteralPath $envFile -PathType Leaf)
 $stage='verify_uploader_hash'
 if($checks['uploader_file_exists']){$checks['uploader_baseline_hash']=((Get-X904FileSha256 -Path $u) -eq $ExpectedUploaderSha256)}else{$checks['uploader_baseline_hash']=$false}
 $stage='verify_wrapper_hash'
 if($checks['wrapper_file_exists']){$checks['wrapper_baseline_hash']=((Get-X904FileSha256 -Path $w) -eq $ExpectedWrapperSha256)}else{$checks['wrapper_baseline_hash']=$false}
 $checks['helper_absent']= !(Test-Path -LiteralPath $helper)
 $checks['marker_helper_absent']= !(Test-Path -LiteralPath $markerHelper)
 $checks['device_auth_helper_absent']= !(Test-Path -LiteralPath $deviceAuthHelper)
 $checks['result_contract_helper_absent']= !(Test-Path -LiteralPath $resultContract)
 $stage='verify_safety_flag'
 if($checks['env_file_exists']){
  $safety=@(Get-Content -LiteralPath $envFile | Where-Object {$_ -match '^X904_SEND_ENABLED='})
  $checks['physical_commands_disabled']=($safety.Count -eq 1 -and $safety[0] -ceq 'X904_SEND_ENABLED=false')
 }else{$checks['physical_commands_disabled']=$false}
 if (!$FixtureMode) {
  $stage='verify_scheduled_task'
  $task=Get-ScheduledTask -TaskName 'SportCenter-X904-Prod-Sync-VMSC'
  $action=@($task.Actions)
  $checks['task_action_pinned']=($action.Count -eq 1 -and $action[0].Execute -ieq 'powershell.exe' -and $action[0].Arguments.Contains('C:\SportCenter-X904-Gateway\migration\run-vmsc-auto-prod.ps1'))
  $checks['task_not_disabled']=($task.State.ToString() -ne 'Disabled')
 }
 $pass= !(@($checks.Values | Where-Object {$_ -ne $true}).Count)
 $out=[ordered]@{release_preflight=if($pass){'PASS_BASELINE_ONLY'}else{'NO_GO'};checked_at_utc=[DateTimeOffset]::UtcNow.ToString('o');fixture_mode=[bool]$FixtureMode;checks=$checks}
 $out|ConvertTo-Json -Depth 5
 if (!$pass){exit 2};exit 0
} catch {
 $failureMessage=([string]$_.Exception.Message -replace '[\r\n\t]+',' ').Trim()
 if($failureMessage.Length -gt 160){$failureMessage=$failureMessage.Substring(0,160)}
 [ordered]@{release_preflight='NO_GO';reason='MISSING_OR_INVALID_BASELINE';failure_stage=$stage;failure_message=$failureMessage;checks=$checks}|ConvertTo-Json -Depth 5
 exit 2
}