# Puts Toolwindow into Herdr on this computer. Run it again to update.
$ErrorActionPreference = 'Stop'
$to = if ($env:HERDR_APP_HOME) { $env:HERDR_APP_HOME } else { Join-Path $HOME '.config\herdr-app' }
if (-not (Test-Path (Join-Path $to 'mods'))) { throw "Herdr's folder wasn't found at $to. Open Herdr once, then run this again." }
foreach ($part in 'mods', 'layouts') { Copy-Item (Join-Path $PSScriptRoot "$part\*") (Join-Path $to $part) -Recurse -Force }
herdr-app do layout.switch --name toolwindow | Out-Null
if ($LASTEXITCODE -eq 0) { 'Installed, and Herdr now shows Toolwindow.' } else { 'Installed. Open Herdr and press Ctrl+Shift+L until Toolwindow shows.' }
