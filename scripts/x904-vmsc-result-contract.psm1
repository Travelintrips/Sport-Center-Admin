function Test-X904NonNegativeInteger {
  param([object]$Value)
  if ($Value -is [bool]) { return $false }
  return (($Value -is [int] -or $Value -is [long]) -and $Value -ge 0)
}

function ConvertFrom-X904VmscSyncResult {
  [CmdletBinding()]
  param([Parameter(Mandatory=$true)][string]$Json)

  $result = ConvertFrom-Json -InputObject $Json -ErrorAction Stop
  if ($null -eq $result -or $result -isnot [pscustomobject]) {
    throw 'SYNC_RESULT_INVALID_OBJECT'
  }
  if ($result.schemaVersion -ne 1) { throw 'SYNC_RESULT_INVALID_VERSION' }

  $status = [string]$result.status
  if ($status -eq 'ERROR') {
    if ([string]$result.stage -notin @('configuration','tcp_connect','authentication','device_info','users','logs','prod_ingest')) {
      throw 'SYNC_RESULT_INVALID_ERROR_STAGE'
    }
    if ([string]$result.code -notmatch '^[A-Z0-9_]{1,64}$') {
      throw 'SYNC_RESULT_INVALID_ERROR_CODE'
    }
    return [pscustomobject]@{
      schemaVersion = 1
      status = 'ERROR'
      stage = [string]$result.stage
      code = [string]$result.code
    }
  }

  if ($result.readAuthenticated -isnot [bool] -or $result.readAuthenticated -ne $true) {
    throw 'SYNC_RESULT_NOT_AUTHENTICATED'
  }
  if (!(Test-X904NonNegativeInteger $result.deviceUserCount) -or
      !(Test-X904NonNegativeInteger $result.deviceLogCount)) {
    throw 'SYNC_RESULT_INVALID_DEVICE_COUNTS'
  }

  if ($status -eq 'DRY_RUN') {
    if ($result.durableDatabaseAck -isnot [bool] -or $result.durableDatabaseAck -ne $false) {
      throw 'SYNC_RESULT_INVALID_DRY_RUN_ACK'
    }
    $dryRunProperties = @($result.PSObject.Properties.Name)
    if ($dryRunProperties -notcontains 'storedUsers' -or
        $dryRunProperties -notcontains 'storedLogs' -or
        $dryRunProperties -notcontains 'snapshotId') {
      throw 'SYNC_RESULT_DRY_RUN_RECEIPT_FIELDS_MISSING'
    }
    if ($null -ne $result.storedUsers -or $null -ne $result.storedLogs -or
        $null -ne $result.snapshotId) {
      throw 'SYNC_RESULT_DRY_RUN_HAS_STORED_RECEIPT'
    }
    return $result
  }

  if ($status -eq 'UP_TO_DATE') {
    if ($result.durableDatabaseAck -isnot [bool] -or $result.durableDatabaseAck -ne $false) {
      throw 'SYNC_RESULT_INVALID_UP_TO_DATE_ACK'
    }
    $upToDateProperties = @($result.PSObject.Properties.Name)
    if ($upToDateProperties -notcontains 'storedUsers' -or
        $upToDateProperties -notcontains 'storedLogs' -or
        $upToDateProperties -notcontains 'snapshotId') {
      throw 'SYNC_RESULT_UP_TO_DATE_RECEIPT_FIELDS_MISSING'
    }
    if ($null -ne $result.storedUsers -or $null -ne $result.storedLogs -or
        $null -ne $result.snapshotId) {
      throw 'SYNC_RESULT_UP_TO_DATE_HAS_STORED_RECEIPT'
    }
    return $result
  }

  if ($status -eq 'ACKED') {
    if ($result.durableDatabaseAck -isnot [bool] -or $result.durableDatabaseAck -ne $true) {
      throw 'SYNC_RESULT_DURABLE_ACK_REQUIRED'
    }
    if (!(Test-X904NonNegativeInteger $result.storedUsers) -or
        !(Test-X904NonNegativeInteger $result.storedLogs) -or
        $result.storedUsers -ne $result.deviceUserCount -or
        $result.storedLogs -ne $result.deviceLogCount) {
      throw 'SYNC_RESULT_ACK_COUNT_MISMATCH'
    }
    if ([string]::IsNullOrWhiteSpace([string]$result.snapshotId)) {
      throw 'SYNC_RESULT_SNAPSHOT_ID_MISSING'
    }
    return $result
  }

  throw 'SYNC_RESULT_INVALID_STATUS'
}

Export-ModuleMember -Function ConvertFrom-X904VmscSyncResult
