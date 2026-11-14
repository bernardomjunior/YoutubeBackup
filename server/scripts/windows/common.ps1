# Shared by the Windows scripts (dot-sourced): the folders, the scheduled task's name and helpers.
# The Windows counterpart of the background service is a scheduled task of your own user that
# starts at logon and runs run.ps1, which keeps the server running and writes its log.

$ServerRoot = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
$ProjectRoot = Split-Path -Parent $ServerRoot
$BinDir = Join-Path $ServerRoot "bin"
$LogDir = Join-Path $ServerRoot "logs"
$LogFile = Join-Path $LogDir "server.log"
$MainJs = Join-Path $ServerRoot "dist\main.js"
$TaskName = "youtube-backup"

# Text files are written as UTF-8 without a BOM (Windows PowerShell 5.1 adds one, or writes ANSI)
$Utf8NoBom = New-Object System.Text.UTF8Encoding $false

# Runs a program and stops the script if it fails (a failing program does not stop it by itself)
function Invoke-Checked([string]$Command, [string[]]$Arguments) {
	& $Command @Arguments
	if ($LASTEXITCODE -ne 0) { throw "$Command $($Arguments -join ' ') failed (exit code $LASTEXITCODE)" }
}

# True if the scheduled task was registered by install.ps1
function Test-ServerTask {
	$null -ne (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue)
}

# The node processes running this server (matched by the full path of dist\main.js)
function Get-ServerProcess {
	Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
		Where-Object { $_.CommandLine -and $_.CommandLine.Contains($MainJs) }
}

# Stops the task and its server; stopping the task can leave the node it started behind
function Stop-Server {
	if (Test-ServerTask) { Stop-ScheduledTask -TaskName $TaskName }
	Get-ServerProcess | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}
