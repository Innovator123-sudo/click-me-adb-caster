# Installs the Click Me helper to start automatically at sign-in.
# Right-click this file -> Run with PowerShell.

$ErrorActionPreference = "Stop"

$appDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$server = Join-Path $appDir "server.py"
if (-not (Test-Path $server)) {
    throw "server.py was not found next to this script."
}

$pythonw = (Get-Command pythonw.exe -ErrorAction SilentlyContinue).Source
if (-not $pythonw) {
    $candidate = Join-Path $env:LOCALAPPDATA "Programs\Python\Python313\pythonw.exe"
    if (Test-Path $candidate) { $pythonw = $candidate }
}
if (-not $pythonw) {
    throw "pythonw.exe was not found. Install Python 3 from python.org first."
}

$startup = [Environment]::GetFolderPath("Startup")
$programs = [Environment]::GetFolderPath("Programs")
$shell = New-Object -ComObject WScript.Shell

$auto = $shell.CreateShortcut((Join-Path $startup "Click Me ADB Caster.lnk"))
$auto.TargetPath = $pythonw
$auto.Arguments = '"' + $server + '" --no-browser'
$auto.WorkingDirectory = $appDir
$auto.Description = "Click Me ADB video caster (auto-connect)"
$auto.IconLocation = "$pythonw,0"
$auto.Save()

$menu = $shell.CreateShortcut((Join-Path $programs "Click Me ADB Caster.lnk"))
$menu.TargetPath = $pythonw
$menu.Arguments = '"' + $server + '"'
$menu.WorkingDirectory = $appDir
$menu.Description = "Open Click Me ADB video caster"
$menu.IconLocation = "$pythonw,0"
$menu.Save()

Write-Host "Automatic startup installed:"
Write-Host "  $(Join-Path $startup 'Click Me ADB Caster.lnk')"
Write-Host "Start menu shortcut:"
Write-Host "  $(Join-Path $programs 'Click Me ADB Caster.lnk')"

$running = Get-CimInstance Win32_Process -Filter "Name='pythonw.exe'" |
    Where-Object { $_.CommandLine -like "*server.py*" }
if (-not $running) {
    Write-Host "Starting the helper now..."
    Start-Process -FilePath $pythonw -ArgumentList ('"' + $server + '" --no-browser') -WorkingDirectory $appDir
} else {
    Write-Host "The helper is already running."
}

Write-Host "Open http://127.0.0.1:8000/ to cast."
