# Richtet den Werkbank-Runner als Windows-Aufgabe ein, die bei der Anmeldung startet. Eine Aufgabe
# statt eines Dienstes: sie laeuft als du, also mit deiner claude-/gh-Anmeldung.
#   powershell -ExecutionPolicy Bypass -File install-runner.ps1 -Server https://werkbank.example -Program C:\pfad\werkbank-runner.mjs
# Cmdlets: Microsoft Learn, Modul "ScheduledTasks". Noch nicht auf einem echten Windows ausgefuehrt.
# Nur ASCII: Windows PowerShell 5.1 liest Dateien ohne BOM nicht als UTF-8.
param(
    [Parameter(Mandatory = $true)][string]$Server,
    [Parameter(Mandatory = $true)][string]$Program,
    [string]$TaskName = 'Werkbank-Runner'
)
$ErrorActionPreference = 'Stop'

if ($Server -notmatch '^https?://[^\s"]+$') { throw 'Server muss mit http:// oder https:// beginnen.' }
$node = (Get-Command node.exe).Source
$dir = Join-Path $env:LOCALAPPDATA 'werkbank-runner'
New-Item -ItemType Directory -Force -Path $dir | Out-Null

# Nur der eigene Benutzer darf den Ordner lesen (Token).
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
icacls $dir /inheritance:r /grant:r "${user}:(OI)(CI)F" | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Rechte am Ordner konnten nicht gesetzt werden.' }

$copy = Join-Path $dir 'werkbank-runner.mjs'
Copy-Item -Force $Program $copy

$tokenFile = Join-Path $dir 'token'
$secure = Read-Host -AsSecureString 'API-Token (Recht "runner"; leer = vorhandenes behalten)'
$token = (New-Object System.Net.NetworkCredential('', $secure)).Password.Trim()
if ($token) { [System.IO.File]::WriteAllText($tokenFile, $token) }
if (-not (Test-Path $tokenFile)) { throw 'Kein Token.' }

$arguments = "`"$copy`" runner --server `"$Server`" --token-file `"$tokenFile`""
$action = New-ScheduledTaskAction -Execute $node -Argument $arguments -WorkingDirectory $dir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName
Write-Host "Aufgabe '$TaskName' eingerichtet. Entfernen: Unregister-ScheduledTask -TaskName $TaskName"
