# Removes the Click Me startup shortcuts and stops the helper.
# Right-click this file -> Run with PowerShell.

$startup = [Environment]::GetFolderPath("Startup")
$programs = [Environment]::GetFolderPath("Programs")

foreach ($path in @(
    (Join-Path $startup "Click Me ADB Caster.lnk"),
    (Join-Path $programs "Click Me ADB Caster.lnk")
)) {
    if (Test-Path $path) {
        Remove-Item $path -Force
        Write-Host "Removed $path"
    }
}

Get-CimInstance Win32_Process -Filter "Name='pythonw.exe'" |
    Where-Object { $_.CommandLine -like "*server.py*" } |
    ForEach-Object {
        Stop-Process -Id $_.ProcessId -Force
        Write-Host "Stopped helper process $($_.ProcessId)"
    }

Write-Host "Automatic startup removed. start.bat still works manually."
