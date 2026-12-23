# Native Solo runner under a separate local Windows account. Compatible with Windows PowerShell 5.1.
param(
    [Parameter(Mandatory = $true)][string]$Server,
    [Parameter(Mandatory = $true)][string]$Program,
    [Parameter(Mandatory = $true)][string]$PrivateDirectory,
    [string]$Node = (Get-Command node.exe).Source,
    [switch]$RePair,
    [ValidateSet('codex','claude')][string]$Login
)
$ErrorActionPreference = 'Stop'

function Quote-Argument([string]$Value) {
    if ($Value -match '["\r\n]') { throw 'Invalid character in installer argument.' }
    '"' + ($Value -replace '(\\+)$','$1$1') + '"'
}

$Program = (Resolve-Path -LiteralPath $Program).ProviderPath
$Node = (Resolve-Path -LiteralPath $Node).ProviderPath
$PrivateDirectory = (Resolve-Path -LiteralPath $PrivateDirectory).ProviderPath
if (-not (Test-Path -LiteralPath $PrivateDirectory -PathType Container)) {
    throw 'Set PrivateDirectory to the server data or another directory the runner must never read.'
}
$uri = [Uri]$Server
if (-not $uri.IsAbsoluteUri -or $uri.UserInfo -or $uri.Query -or $uri.Fragment -or $uri.AbsolutePath -ne '/' -or
    ($uri.Scheme -ne 'https' -and ($uri.Scheme -ne 'http' -or -not $uri.IsLoopback))) {
    throw 'The server must be an HTTPS or loopback origin.'
}
$Server = $uri.GetLeftPart([UriPartial]::Authority)

$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    $arguments = '-NoProfile -ExecutionPolicy Bypass -File ' + (Quote-Argument $PSCommandPath) +
        ' -Server ' + (Quote-Argument $Server) + ' -Program ' + (Quote-Argument $Program) +
        ' -Node ' + (Quote-Argument $Node) + ' -PrivateDirectory ' + (Quote-Argument $PrivateDirectory)
    if ($RePair) { $arguments += ' -RePair' }
    if ($Login) { $arguments += ' -Login ' + $Login }
    $elevated = Start-Process -FilePath "$PSHOME\powershell.exe" -ArgumentList $arguments -Verb RunAs -Wait -PassThru
    if ($elevated.ExitCode -ne 0) { throw 'Runner setup did not complete.' }
    exit 0
}

$name = 'RunlaneRunner'
$task = 'RunlaneIsolatedRunner'
$root = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'Runlane Runner'
$state = Join-Path $root 'state'
$adminState = Join-Path $root 'admin'
$logonFile = Join-Path $adminState 'logon.dat'
$projects = Join-Path $state 'projects'
$marker = Join-Path $root 'account.json'
$installedNode = Join-Path $root 'node.exe'
$installedProgram = Join-Path $root 'runlane-runner.mjs'
$credentialFile = Join-Path $state '.config\runlane-runner\credential'
# Same rule as the runner: keep the data folder from before the rename if only that one exists.
$runnerData = Join-Path $state '.runlane-runner'
$legacyData = Join-Path $state '.werkbank-runner'
if (-not (Test-Path -LiteralPath $runnerData) -and (Test-Path -LiteralPath $legacyData)) { $runnerData = $legacyData }

foreach ($path in @($root, $state, $projects, $marker, $installedNode, $installedProgram, $adminState, $logonFile)) {
    if ((Test-Path -LiteralPath $path) -and ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Unexpected link at $path."
    }
}
if ($PrivateDirectory.Equals($root, [StringComparison]::OrdinalIgnoreCase) -or
    $PrivateDirectory.StartsWith($root + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Server data must be outside the runner installation.'
}
New-Item -ItemType Directory -Force -Path $root | Out-Null

function Set-PrivateDirectory([string]$Path, $RunnerSid) {
    $acl = New-Object Security.AccessControl.DirectorySecurity
    $acl.SetAccessRuleProtection($true, $false)
    $admins = New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')
    $system = New-Object Security.Principal.SecurityIdentifier('S-1-5-18')
    $acl.SetOwner($admins)
    $identities = @($admins, $system)
    if ($RunnerSid) { $identities += $RunnerSid }
    foreach ($identity in $identities) {
        $rights = if ($identity -eq $RunnerSid) { 'Modify' } else { 'FullControl' }
        $rule = New-Object Security.AccessControl.FileSystemAccessRule($identity, $rights, 'ContainerInherit,ObjectInherit', 'None', 'Allow')
        $acl.AddAccessRule($rule)
    }
    Set-Acl -LiteralPath $Path -AclObject $acl
}

$previous = Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
$account = Get-LocalUser -Name $name -ErrorAction SilentlyContinue
$protectedPaths = @($PrivateDirectory)
if ($account) {
    $previousPolicy = if (Test-Path -LiteralPath $marker -PathType Leaf) {
        Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
    }
    if ($previousPolicy.sid -ne $account.SID.Value) {
        throw 'A local account already uses the Runlane runner name. Ask an administrator to check it.'
    }
    $protectedPaths = @($protectedPaths + $previousPolicy.protectedPaths | Select-Object -Unique)
}
if ($Login -and (-not $account -or -not (Test-Path -LiteralPath $logonFile -PathType Leaf))) {
    throw 'Set up the isolated runner first.'
}

# Keep the task account password stable so repeated setup preserves its Windows credential store.
# It is available for interactive login only through DPAPI and an administrator-only directory.
New-Item -ItemType Directory -Force -Path $adminState | Out-Null
Set-PrivateDirectory $adminState
Add-Type -AssemblyName System.Security
$scope = [Security.Cryptography.DataProtectionScope]::LocalMachine
$hasStoredPassword = Test-Path -LiteralPath $logonFile -PathType Leaf
if ($hasStoredPassword) {
    $bytes = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($logonFile), $null, $scope)
    try { $password = [Text.Encoding]::UTF8.GetString($bytes) } finally { [Array]::Clear($bytes, 0, $bytes.Length) }
} else {
    $bytes = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes); $password = 'Aa1!' + [Convert]::ToBase64String($bytes) }
    finally { $rng.Dispose(); [Array]::Clear($bytes, 0, $bytes.Length) }
}
$secret = ConvertTo-SecureString $password -AsPlainText -Force
if (-not $account) {
    $account = New-LocalUser -Name $name -Password $secret -PasswordNeverExpires -UserMayNotChangePassword -Description 'Runlane isolated project runner'
} elseif (-not $hasStoredPassword) {
    Set-LocalUser -InputObject $account -Password $secret
}

$user = "$env:COMPUTERNAME\$name"
$logon = New-Object Management.Automation.PSCredential($user, $secret)
if ($Login) {
    $command = if ($Login -eq 'codex') { 'codex login' } else { 'claude auth login' }
    Write-Host "Finish the $Login sign-in in the runner account's console and browser."
    $tool = Start-Process -FilePath (Join-Path ([Environment]::SystemDirectory) 'cmd.exe') `
        -ArgumentList ('/d /c ' + $command) -Credential $logon -LoadUserProfile `
        -WorkingDirectory $root -Wait -PassThru
    if ($tool.ExitCode -ne 0) { throw "The $Login sign-in failed. Check that the CLI is installed for the runner account." }
    exit 0
}

New-Item -ItemType Directory -Force -Path $projects | Out-Null
Set-PrivateDirectory $state $account.SID
$policy = @{ sid = $account.SID.Value; protectedPaths = $protectedPaths } | ConvertTo-Json -Compress
[IO.File]::WriteAllText($marker, $policy)
if (-not $hasStoredPassword) {
    $bytes = [Text.Encoding]::UTF8.GetBytes($password)
    $temporary = Join-Path $adminState ([Guid]::NewGuid().ToString() + '.tmp')
    try {
        [IO.File]::WriteAllBytes($temporary, [Security.Cryptography.ProtectedData]::Protect($bytes, $null, $scope))
        [IO.File]::Move($temporary, $logonFile)
    } finally {
        [Array]::Clear($bytes, 0, $bytes.Length)
        Remove-Item -LiteralPath $temporary -Force -ErrorAction SilentlyContinue
    }
}

try {
    if ($previous) { Stop-ScheduledTask -TaskName $task }
    Copy-Item -LiteralPath $Node -Destination $installedNode -Force
    Copy-Item -LiteralPath $Program -Destination $installedProgram -Force
    $enrollArguments = (Quote-Argument $installedProgram) + ' runner install --desktop-service --server ' + (Quote-Argument $Server)
    if ($RePair) { $enrollArguments += ' --re-pair' }
    $enrollment = Start-Process -FilePath $installedNode -ArgumentList $enrollArguments -Credential $logon -LoadUserProfile `
        -WorkingDirectory $root -Wait -PassThru
    if ($enrollment.ExitCode -ne 0) { throw 'The device pairing did not complete.' }

    $runArguments = (Quote-Argument $installedProgram) + ' runner --server ' + (Quote-Argument $Server) +
        ' --credential-file ' + (Quote-Argument $credentialFile) + ' --data ' + (Quote-Argument $runnerData)
    $action = New-ScheduledTaskAction -Execute $installedNode -Argument $runArguments -WorkingDirectory $root
    $trigger = New-ScheduledTaskTrigger -AtStartup
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew `
        -StartWhenAvailable -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) `
        -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Settings $settings `
        -User $user -Password $password -RunLevel Limited -Force | Out-Null
    Start-ScheduledTask -TaskName $task
    # Earlier per-user runner tasks would run with your own rights next to the isolated runner.
    foreach ($legacyTask in @('Werkbank-Runner', 'Runlane-Runner')) {
        if (Get-ScheduledTask -TaskName $legacyTask -ErrorAction SilentlyContinue) {
            Stop-ScheduledTask -TaskName $legacyTask -ErrorAction SilentlyContinue
            Unregister-ScheduledTask -TaskName $legacyTask -Confirm:$false
        }
    }
    Write-Host 'Runner task started. Check the connection on the Runners page.'
} catch {
    if ($previous) {
        Register-ScheduledTask -TaskName $task -InputObject $previous -User $user -Password $password -Force | Out-Null
        Start-ScheduledTask -TaskName $task
    }
    throw
}
