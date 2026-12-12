# Read-only fail-closed VMSC release preflight: never starts a task or touches the device.
param(
 [string]$GatewayRoot = 'C:\SportCenter-X904-Gateway',
 [string]$ExpectedUploaderSha256 = '8153FD65B4DAA33D02CE7608DD3636B7DA63326B289C44ADED98A2FA1A13CA55',
 [string]$ExpectedWrapperSha256 = 'C7A9146569E3AB79B2868CE81BFACA06B09B72EC7A789471F733EF3369D0C5C1',
 [switch]$FixtureMode
)
$ErrorActionPreference='Stop'
$checks=[ordered]@{}
try {
 $u=Join-Path $GatewayRoot 'migration\x904-almano-prod-sync.mjs'
 $w=Join-Path $GatewayRoot 'migration\run-vmsc-auto-prod.ps1'
 $helper=Join-Path $GatewayRoot 'migration\x904-vmsc-lan-freshness.mjs'
 $markerHelper=Join-Path $GatewayRoot 'migration\x904-vmsc-marker.mjs'
 $deviceAuthHelper=Join-Path $GatewayRoot 'migration\x904-vmsc-device-auth.mjs'
 $resultContract=Join-Path $GatewayRoot 'migration\x904-vmsc-result-contract.psm1'
 $envFile=Join-Path $GatewayRoot '.env'
 $checks['uploader_baseline_hash']=((Get-FileHash -LiteralPath $u -Algorithm SHA256).Hash -eq $ExpectedUploaderSha256)
 $checks['wrapper_baseline_hash']=((Get-FileHash -LiteralPath $w -Algorithm SHA256).Hash -eq $ExpectedWrapperSha256)
 $checks['helper_absent']= !(Test-Path -LiteralPath $helper)
 $checks['marker_helper_absent']= !(Test-Path -LiteralPath $markerHelper)
 $checks['device_auth_helper_absent']= !(Test-Path -LiteralPath $deviceAuthHelper)
 $checks['result_contract_helper_absent']= !(Test-Path -LiteralPath $resultContract)
 $safety=@(Get-Content -LiteralPath $envFile | Where-Object {$_ -match '^X904_SEND_ENABLED='})
 $checks['physical_commands_disabled']=($safety.Count -eq 1 -and $safety[0] -ceq 'X904_SEND_ENABLED=false')
 if (!$FixtureMode) {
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
 [ordered]@{release_preflight='NO_GO';reason='MISSING_OR_INVALID_BASELINE';checks=$checks}|ConvertTo-Json -Depth 5
 exit 2
}