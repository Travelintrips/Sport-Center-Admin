param([switch]$Publish)
$ErrorActionPreference='Stop'
if(-not $Publish){Write-Output 'PLAN_ONLY DEV access snapshot publisher; pass -Publish for verified DEV DB publication';exit 0}
$base='C:\SportCenter-X904-Gateway'
$dev=Join-Path $base 'dev\access-snapshot'
if([IO.Path]::GetFullPath($PSScriptRoot) -ne $dev){throw 'DEV_INSTALL_PATH_REQUIRED'}
$psql='C:\Program Files\PostgreSQL\17\bin\psql.exe'
$secret=Join-Path $dev 'secrets\evidence-password.dpapi'
$ca=Join-Path $dev 'supabase-prod-ca-2021.crt'
$caHash='700723581420dd1ac98fd7e9ac529f0ef210eadcaf87fc868a3ad7d114c2f3b7'
$stage='PRECHECK'
function Query([string]$sql){
  $old=$ErrorActionPreference
  try {
    $ErrorActionPreference='Continue'
    $output=@(& $psql $script:conn -X -w -t -A -v ON_ERROR_STOP=1 -c $sql 2>&1)
    $code=$LASTEXITCODE
  }finally{$ErrorActionPreference=$old}
  if($code -ne 0){throw 'DEV_DB_COMMAND_FAILED'}
  return (($output|Out-String).Trim())
}
try {
  if($env:PGPASSWORD){throw 'EXISTING_DATABASE_CREDENTIAL_ENVIRONMENT'}
  foreach($path in @($psql,$secret,$ca)){if(-not(Test-Path -LiteralPath $path)){throw 'DEV_BINDING_NOT_PROVISIONED'}}
  if((Get-FileHash -LiteralPath $ca -Algorithm SHA256).Hash.ToLowerInvariant() -ne $caHash){throw 'DEV_CA_HASH_MISMATCH'}
  $item=Get-Item -LiteralPath (Join-Path $dev 'logs\pending.json')
  $snapshot=ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($item.FullName,[Text.Encoding]::UTF8))
  if($snapshot.formatVersion -ne 1 -or $snapshot.targetProject -ne 'xssrfshdrtdfupgqwfdw' -or $snapshot.deviceSerial -ne 'TDBD234200545'){throw 'SNAPSHOT_BINDING_MISMATCH'}
  $observed=[datetime]::Parse($snapshot.observedAt).ToUniversalTime()
  $completed=[datetime]::Parse($snapshot.completedAt).ToUniversalTime()
  $now=[datetime]::UtcNow
  if($observed -gt $now.AddSeconds(10) -or $completed -lt $observed -or $completed -gt $now.AddSeconds(10) -or ($now-$observed).TotalSeconds -gt 120){throw 'SNAPSHOT_NOT_FRESH'}
  $users=@($snapshot.users)
  if($users.Count -lt 1 -or $users.Count -gt 2000 -or $users.Count -ne [int]$snapshot.count -or $users.Count -ne [int]$snapshot.machineCountBefore -or $users.Count -ne [int]$snapshot.machineCountAfter){throw 'SNAPSHOT_COUNT_MISMATCH'}
  $seen=@{}
  foreach($u in $users){
    $pin=[string]$u.pin
    if($pin -notmatch '^[0-9]{1,8}$' -or $seen.ContainsKey($pin) -or [string]$u.name -notmatch '^[A-Za-z0-9 ._-]{0,24}$' -or $u.enabled -isnot [bool] -or $u.role -isnot [int] -or $u.group -isnot [int] -or $u.role -lt 0 -or $u.role -gt 15 -or $u.group -lt 0 -or $u.group -gt 99){throw 'INVALID_ACCESS_FIELD'}
    $seen[$pin]=$true
  }
  $json=ConvertTo-Json -InputObject $users -Compress -Depth 4
  $encoded=[Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($json))
  $stage='CREDENTIAL_ACCESS'
  Add-Type -AssemblyName System.Security
  $cipher=[Convert]::FromBase64String((Get-Content -LiteralPath $secret -Raw).Trim())
  $plain=[Security.Cryptography.ProtectedData]::Unprotect($cipher,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)
  try{$env:PGPASSWORD=[Text.Encoding]::UTF8.GetString($plain)}finally{[Array]::Clear($plain,0,$plain.Length)}
  $caForLibpq=$ca.Replace('\','/')
  $script:conn="host=aws-1-ap-southeast-2.pooler.supabase.com port=5432 dbname=postgres user=x904_vmsc_evidence_login.xssrfshdrtdfupgqwfdw sslmode=verify-full sslrootcert=$caForLibpq connect_timeout=15"
  $stage='DB_ROLE_GUARD'
  $identity=Query "SELECT session_user || '|' || current_database() || '|' || has_schema_privilege(session_user,'sport_center','USAGE')::text || '|' || has_schema_privilege(session_user,'x904_dev_evidence','USAGE')::text"
  if($identity -ne 'x904_vmsc_evidence_login|postgres|false|true'){throw 'DEV_ROLE_GUARD_FAILED'}
  if(([datetime]::UtcNow-$observed).TotalSeconds -gt 120){throw 'SNAPSHOT_NOT_FRESH'}
  $stage='DB_PUBLISH'
  $observedSql=$observed.ToString('o')
  $id=Query "SELECT x904_dev_evidence.publish_access_snapshot(convert_from(decode('$encoded','base64'),'UTF8')::jsonb,$($users.Count),'$observedSql'::timestamptz)"
  if($id -notmatch '^[0-9]+$'){throw 'INVALID_PUBLISH_RECEIPT'}
  Add-Content -LiteralPath (Join-Path $dev 'logs\publisher-status.log') -Value (([datetime]::UtcNow.ToString('o'))+" SNAPSHOT_PUBLISHED id=$id count=$($users.Count)")
  Write-Output "SNAPSHOT_PUBLISHED id=$id count=$($users.Count)"
}catch{
  $reason=$_.Exception.Message;if($reason -notmatch '^[A-Z_]+$'){$reason='PUBLISHER_EXCEPTION_'+$stage}
  Write-Output ('FAILED='+$reason);exit 1
}finally{$env:PGPASSWORD=$null;$script:conn=$null}
