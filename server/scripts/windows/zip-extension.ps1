# Zips the Firefox extension (with its token.js) to Downloads\firefoxExtension.zip, its files at the
# zip root, replacing any old zip (the Windows counterpart of `make zip-extension`). Run token.ps1 first.

$ErrorActionPreference = "Stop"
. "$PSScriptRoot\common.ps1"

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem

$source = Join-Path $ProjectRoot "firefoxExtension"
$zip = Join-Path $env:USERPROFILE "Downloads\firefoxExtension.zip"

if (Test-Path $zip) { Remove-Item -Force $zip }
# Written entry by entry so the paths inside use "/" (Firefox rejects a zip with "\" in them, which
# Compress-Archive of Windows PowerShell 5.1 writes for files in subfolders)
$archive = [System.IO.Compression.ZipFile]::Open($zip, [System.IO.Compression.ZipArchiveMode]::Create)
try {
	foreach ($file in Get-ChildItem -Path $source -Recurse -File) {
		$name = $file.FullName.Substring($source.Length + 1).Replace("\", "/")
		[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, $name) | Out-Null
	}
} finally {
	$archive.Dispose()
}
Write-Output "extension zipped to $zip"
