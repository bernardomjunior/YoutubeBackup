# Installs yt-dlp in server\bin, builds the server and registers a scheduled task of your user that
# starts it at logon, then starts it (the Windows counterpart of install.sh and its systemd unit).
# Makes sure the extension token exists and zips the extension first, like `make install`.

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"  # the progress bar makes Invoke-WebRequest very slow
. "$PSScriptRoot\common.ps1"

& "$PSScriptRoot\token.ps1"
& "$PSScriptRoot\zip-extension.ps1"

Set-Location $ServerRoot

# The absolute path of node for the task, like install.sh does for the systemd unit
$node = (Get-Command node -ErrorAction SilentlyContinue).Source
if (-not $node) { throw "node not found on PATH; install Node 22 first" }

# Warn (but keep going) if ffmpeg or ffprobe is missing; yt-dlp needs ffmpeg for the mp3
foreach ($tool in "ffmpeg", "ffprobe") {
	if (-not (Test-Path (Join-Path $BinDir "$tool.exe")) -and -not (Get-Command $tool -ErrorAction SilentlyContinue)) {
		Write-Warning "$tool not found: put $tool.exe in server\bin\ or in a folder on PATH"
	}
}

# Download the latest yt-dlp release into bin\
New-Item -ItemType Directory -Force $BinDir | Out-Null
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
Invoke-WebRequest -UseBasicParsing -Uri "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe" -OutFile (Join-Path $BinDir "yt-dlp.exe")

# Install dependencies (dev ones too, since TypeScript is needed to build), then compile src\ into dist\
Invoke-Checked "npm" @("install")
Invoke-Checked "npm" @("run", "build")

# The task: run.ps1 at logon with no window, never stopped for running long, one copy at a time.
# conhost --headless gives PowerShell a console that is never shown; started directly, PowerShell opens
# a window first (Windows Terminal ignores -WindowStyle Hidden), and closing it stops the server.
$user = "$env:USERDOMAIN\$env:USERNAME"
$arguments = "--headless powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$PSScriptRoot\run.ps1`" -Node `"$node`""
$action = New-ScheduledTaskAction -Execute "conhost.exe" -Argument $arguments -WorkingDirectory $ServerRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
	-ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Stop-Server
Register-ScheduledTask -TaskName $TaskName -Description "YouTube Music backup server" -Action $action `
	-Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName

Write-Output "Installed. Status: Get-ScheduledTask $TaskName; log: server\logs\server.log (make logs)"
