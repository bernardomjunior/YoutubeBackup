# Stops and removes the youtube-backup scheduled task and the local yt-dlp (the Windows counterpart
# of uninstall.sh). Keeps your music, the work folders, the log, an ffmpeg you put in server\bin and
# the project files.

$ErrorActionPreference = "Stop"
. "$PSScriptRoot\common.ps1"

Stop-Server
if (Test-ServerTask) { Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false }

Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $BinDir "yt-dlp.exe")

Write-Output "Service removed."
