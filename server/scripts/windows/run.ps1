# What the scheduled task runs (Windows): the server, started again 5 seconds after it stops (like
# Restart=always in the systemd unit), with each line of its output appended to server\logs\server.log
# with the time in front (the journal does that on Linux).
#   run.ps1 [-Node <path of node.exe>]

param([string]$Node = "node")

. "$PSScriptRoot\common.ps1"

Set-Location $ServerRoot
New-Item -ItemType Directory -Force $LogDir | Out-Null
# Read node's output as UTF-8 (the console's code page would garble song titles)
[Console]::OutputEncoding = $Utf8NoBom

while ($true) {
	# Start a new log when the old one is over 10 MB, keeping one older copy
	if ((Test-Path $LogFile) -and (Get-Item $LogFile).Length -gt 10MB) {
		Move-Item -Force $LogFile "$LogFile.old"
	}
	$writer = New-Object System.IO.StreamWriter($LogFile, $true, $Utf8NoBom)
	try {
		$writer.WriteLine("$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') server starting")
		$writer.Flush()
		& $Node $MainJs 2>&1 | ForEach-Object {
			$writer.WriteLine("$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') $_")
			$writer.Flush()
		}
		$writer.WriteLine("$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') server stopped (exit code $LASTEXITCODE), starting again in 5 s")
	} catch {
		$writer.WriteLine("$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss') could not start the server: $_")
	} finally {
		$writer.Dispose()
	}
	Start-Sleep -Seconds 5
}
