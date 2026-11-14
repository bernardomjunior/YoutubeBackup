# Rebuilds the server and restarts its scheduled task; starts it if it is not running (the Windows
# counterpart of restart.sh). Makes sure the extension token exists and zips the extension first,
# like `make restart`.

$ErrorActionPreference = "Stop"
. "$PSScriptRoot\common.ps1"

# Abort if the task was never registered
if (-not (Test-ServerTask)) {
	Write-Error "Service not installed. Run server\scripts\windows\install.ps1 first."
	exit 1
}

& "$PSScriptRoot\token.ps1"
& "$PSScriptRoot\zip-extension.ps1"

# Rebuild from the TypeScript sources so the restart picks up code changes
Set-Location $ServerRoot
Invoke-Checked "npm" @("run", "build")

Stop-Server
Start-ScheduledTask -TaskName $TaskName

# Give the server a moment to start (or crash) before checking it
Start-Sleep -Seconds 3

if (Get-ServerProcess) {
	Write-Output "youtube-backup is running"
} else {
	Write-Error "youtube-backup failed to start; see server\logs\server.log"
	exit 1
}
