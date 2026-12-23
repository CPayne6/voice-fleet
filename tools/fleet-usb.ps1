# Windows PowerShell 5.1+. Run from a trusted local checkout with one USB phone.
# Supply -ApkPath only for a trusted Fleet USB debug build.
[CmdletBinding()]
param([string] $ApkPath)

$script:UsbRepo = Split-Path -Parent $PSScriptRoot
$script:UsbProject = Join-Path $script:UsbRepo 'infra\android\usb'
$script:UsbPackage = 'com.voicefleet.app.usb'

function Find-UsbTool([string] $Name) {
    foreach ($sdk in @($env:ANDROID_HOME, $env:ANDROID_SDK_ROOT, "$env:LOCALAPPDATA\Android\Sdk")) {
        if (!$sdk) { continue }
        if ($Name -eq 'adb.exe') {
            $file = Join-Path $sdk "platform-tools\$Name"
            if (Test-Path -LiteralPath $file -PathType Leaf) { return $file }
        }
        if ($Name -eq 'aapt2.exe') {
            $versions = Get-ChildItem -LiteralPath (Join-Path $sdk 'build-tools') -Directory -ErrorAction SilentlyContinue |
                Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' } | Sort-Object { [version]$_.Name } -Descending
            foreach ($version in $versions) {
                $file = Join-Path $version.FullName $Name
                if (Test-Path -LiteralPath $file -PathType Leaf) { return $file }
            }
        }
    }
    $command = Get-Command $Name -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (!$command) { throw "Missing $Name. Check PATH and Android SDK platform-tools and build-tools." }
    return $command.Source
}

function Invoke-UsbNative([string] $File, [string[]] $Arguments) {
    # Native tools may write progress to stderr even on success in Windows PowerShell.
    $ErrorActionPreference = 'Continue'
    $output = & $File @Arguments 2>&1
    [pscustomobject]@{ Code = $LASTEXITCODE; Text = ($output -join [Environment]::NewLine).Trim() }
}

function Invoke-UsbTool([string] $File, [string[]] $Arguments, [string] $Failure) {
    $result = Invoke-UsbNative $File $Arguments
    if ($result.Code -ne 0) { throw $Failure }
    return $result.Text
}

function Get-UsbApk([string] $Path) {
    if (!$Path) {
        $wrapper = Join-Path $script:UsbProject 'gradlew.bat'
        if (!(Test-Path -LiteralPath $wrapper -PathType Leaf)) { throw 'Missing USB Gradle wrapper. Supply -ApkPath or check the checkout.' }
        Write-Host 'Building the USB debug APK...'
        Push-Location -LiteralPath $script:UsbProject
        try {
            $null = Invoke-UsbTool $wrapper @(':app:assembleDebug') 'USB build failed. Check the JDK and Android SDK or supply -ApkPath.'
        } finally { Pop-Location }
        $Path = Join-Path $script:UsbProject 'app\build\outputs\apk\debug\app-debug.apk'
    }
    $apk = Get-Item -LiteralPath $Path -ErrorAction Stop
    if ($apk.PSIsContainer -or $apk.Extension -ine '.apk') { throw 'Expected an APK file.' }
    $aapt = Find-UsbTool 'aapt2.exe'
    $info = Invoke-UsbTool $aapt @('dump', 'badging', $apk.FullName) 'Cannot inspect the USB APK.'
    if ($info -cnotmatch "(?m)^package: name='com\.voicefleet\.app\.usb'" -or
        $info -cnotmatch "(?m)^launchable-activity: name='com\.voicefleet\.app\.usb\.UsbActivity'" -or
        $info -cnotmatch '(?m)^application-debuggable\s*$' -or
        $info -match 'android\.permission\.(RECORD_AUDIO|FOREGROUND_SERVICE_MICROPHONE)') {
        throw 'Expected a microphone-free com.voicefleet.app.usb debug APK. Nothing installed.'
    }
    return $apk.FullName
}

function Get-UsbTransport([string] $Adb) {
    $failure = 'Connect exactly one authorized physical USB phone, unlock it and accept USB debugging. Disconnect wireless devices and emulators.'
    $list = Invoke-UsbTool $Adb @('devices', '-l') $failure
    $lines = @($list -split '\r?\n' | Where-Object { $_.Trim() -and $_ -notmatch '^(\* daemon |List of devices attached)' })
    if ($lines.Count -ne 1 -or $lines[0] -cnotmatch '^(\S+)\s+device\s+.*\btransport_id:(\d+)\s*$') { throw $failure }
    $serial = $Matches[1]
    $transport = $Matches[2]
    # Windows adb does not always print a usb: field. -d selects only a USB transport.
    if ($serial -match '^emulator-|:|_adb-tls-connect' -or
        (Invoke-UsbTool $Adb @('-d', 'get-serialno') $failure) -cne $serial -or
        (Invoke-UsbTool $Adb @('-t', $transport, 'shell', 'getprop', 'ro.kernel.qemu') $failure) -notin @('', '0')) {
        throw $failure
    }
    return [pscustomobject]@{ Id = $transport; Serial = $serial }
}

function Confirm-UsbTransport([string] $Adb, $Expected) {
    $current = Get-UsbTransport $Adb
    if ($current.Id -cne $Expected.Id -or $current.Serial -cne $Expected.Serial) {
        throw 'USB transport changed. Run again with one authorized phone.'
    }
}

function Get-UsbFixtureJson([string] $Path) {
    # Literal loopback only. Do not follow redirects, send credentials or consult proxies.
    $request = [Net.HttpWebRequest]::Create("http://127.0.0.1:3215$Path")
    $request.Proxy = $null
    $request.AllowAutoRedirect = $false
    $request.Timeout = 2000
    $request.ReadWriteTimeout = 2000
    try { $response = $request.GetResponse() }
    catch [Net.WebException] {
        $cause = $_.Exception.GetBaseException()
        if ($cause -is [Net.Sockets.SocketException] -and $cause.SocketErrorCode -eq 'ConnectionRefused') { return $null }
        throw 'Unable to verify the local USB simulation on port 3215.'
    }
    try {
        if ([int]$response.StatusCode -ne 200 -or $response.ContentType -notmatch '^application/json(;|$)') {
            throw 'Unexpected service on port 3215.'
        }
        $reader = [IO.StreamReader]::new($response.GetResponseStream())
        $buffer = [char[]]::new(4097)
        $count = $reader.ReadBlock($buffer, 0, $buffer.Length)
        if ($count -lt 2 -or $count -gt 4096) { throw 'Invalid USB fixture response.' }
        $body = [string]::new($buffer, 0, $count)
        if (!$body.TrimStart().StartsWith('{')) { throw 'Expected a JSON object from the USB fixture.' }
        return ConvertFrom-Json -InputObject $body -ErrorAction Stop
    } finally { $response.Dispose() }
}

function Get-UsbListenerAddresses {
    [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
        Where-Object Port -eq 3215 | ForEach-Object { $_.Address.ToString() }
}

function Test-UsbSimulation {
    $addresses = @(Get-UsbListenerAddresses)
    if ($addresses.Count -eq 0) { return $false }
    if ($addresses.Count -ne 1 -or $addresses[0] -ne '127.0.0.1') { throw 'Expected only a loopback listener on port 3215.' }
    $info = Get-UsbFixtureJson '/api/local-fixture/info'
    if ($null -eq $info) { return $false }
    if ($info.mode -isnot [string] -or $info.protocol -isnot [string] -or $info.mode -cne 'simulation' -or $info.protocol -cne 'fleet-usb-fixture-v1') {
        throw 'Port 3215 is not the Fleet USB simulation.'
    }
    $health = Get-UsbFixtureJson '/health'
    if ($health.status -isnot [string] -or $health.status -cne 'ok' -or $health.simulation -isnot [bool] -or !$health.simulation) {
        throw 'Fleet did not confirm simulation mode.'
    }
    return $true
}

function Start-UsbSimulation {
    $pnpm = Find-UsbTool 'pnpm.cmd'
    $process = Start-Process -FilePath $pnpm -ArgumentList 'demo:usb' -WorkingDirectory $script:UsbRepo -WindowStyle Hidden -PassThru
    Write-Host "Started the typed fixture. To stop this process tree later, run taskkill /PID $($process.Id) /T while it is running."
    return $process
}

function Confirm-UsbSimulation {
    if (Test-UsbSimulation) { return }
    $process = Start-UsbSimulation
    for ($i = 0; $i -lt 90; $i++) {
        Start-Sleep -Milliseconds 500
        if (Test-UsbSimulation) { return }
        if ($process.HasExited) { break }
    }
    throw 'The USB simulation did not start. Check dependencies and run pnpm demo:usb from the repository for diagnostics.'
}

function Invoke-FleetUsb([string] $Path) {
    $ErrorActionPreference = 'Stop'
    if ($env:ADB_SERVER_SOCKET -or $env:ANDROID_ADB_SERVER_ADDRESS -or $env:ANDROID_ADB_SERVER_PORT -or $env:ANDROID_SERIAL) {
        throw 'Unset custom ADB server and device selectors before using the USB launcher.'
    }
    $adb = Find-UsbTool 'adb.exe'
    $transport = Get-UsbTransport $adb
    $selected = @('-t', $transport.Id)
    $list = Invoke-UsbTool $adb ($selected + @('reverse', '--list')) 'Cannot inspect adb reverse mappings.'
    $existing = @($list -split '\r?\n' | Where-Object { $_ -match '^\S+\s+tcp:3215\s+' })
    if ($existing.Count -gt 1 -or ($existing.Count -eq 1 -and $existing[0] -cnotmatch '^\S+\s+tcp:3215\s+tcp:3215\s*$')) {
        throw 'A conflicting reverse mapping already owns phone port 3215. Nothing changed.'
    }
    $apk = Get-UsbApk $Path
    Confirm-UsbSimulation
    Confirm-UsbTransport $adb $transport
    if (!$existing.Count) {
        $null = Invoke-UsbTool $adb ($selected + @('reverse', '--no-rebind', 'tcp:3215', 'tcp:3215')) 'Cannot reserve phone port 3215 without replacing a mapping.'
    }
    $failure = 'USB APK install failed. Keep the original debug signing key. No uninstall or data reset was attempted.'
    $install = Invoke-UsbTool $adb ($selected + @('install', '-r', $apk)) $failure
    if ($install -cnotmatch '(?m)^Success\s*$') { throw $failure }
    if (!(Test-UsbSimulation)) { throw 'The USB simulation stopped before launch.' }
    Confirm-UsbTransport $adb $transport
    $current = Invoke-UsbTool $adb ($selected + @('reverse', '--list')) 'Cannot verify the phone mapping.'
    if ($current -cnotmatch '(?m)^\S+\s+tcp:3215\s+tcp:3215\s*$') { throw 'USB reverse mapping changed before launch.' }
    $intent = $selected + @('shell', 'am', 'start', '-W', '-n', "$script:UsbPackage/.UsbActivity")
    $result = Invoke-UsbTool $adb $intent 'USB app launch failed.'
    if ($result -cnotmatch '(?m)^Status:\s+ok\s*$' -or
        $result -cnotmatch '(?m)^Activity:\s+com\.voicefleet\.app\.usb/(?:com\.voicefleet\.app\.usb)?\.UsbActivity\s*$') {
        throw 'Android did not confirm the USB app launch.'
    }
    Write-Host 'Fleet USB simulation opened. Keep the cable connected. No microphone access is needed.'
}

if ($MyInvocation.InvocationName -ne '.') { Invoke-FleetUsb $ApkPath }
