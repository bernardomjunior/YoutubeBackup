# Shows the server log, server\logs\server.log (the Windows counterpart of logs.sh).
#   logs.ps1       follows the new lines from now on (Ctrl+C stops)
#   logs.ps1 -All  the whole log so far

param([switch]$All)

$ErrorActionPreference = "Stop"
. "$PSScriptRoot\common.ps1"

if (-not (Test-Path $LogFile)) {
	Write-Output "No log yet ($LogFile): the server has not run as a service."
	exit 0
}

if ($All) {
	Get-Content -Encoding UTF8 -Path $LogFile
} else {
	Get-Content -Encoding UTF8 -Path $LogFile -Tail 0 -Wait
}
