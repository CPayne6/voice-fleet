# Windows PowerShell. All external boundaries are replaced before invoking the launcher.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'fleet-usb.ps1')
$script:UsbProject = Join-Path ([IO.Path]::GetTempPath()) ('fleet usb ' + [guid]::NewGuid())
$apk = Join-Path $script:UsbProject 'app\build\outputs\apk\debug\app-debug.apk'
$wrapper = Join-Path $script:UsbProject 'gradlew.bat'
$null = New-Item -ItemType Directory -Path (Split-Path -Parent $apk) -Force
[IO.File]::WriteAllText($apk, 'disposable fixture')
[IO.File]::WriteAllText($wrapper, 'exit /b 1')

function Find-UsbTool([string] $Name) { return $Name }
function Get-UsbListenerAddresses { if ($script:listener) { return $script:listener } }
function Get-UsbFixtureJson([string] $Path) {
    switch ($Path) {
        '/api/local-fixture/info' { return @{mode='simulation'; protocol=$script:protocol} }
        '/health' { return @{status='ok'; simulation=$script:simulation} }
        default { throw "Unexpected HTTP path $Path" }
    }
}
function Start-UsbSimulation {
    $script:starts++
    $script:listener = '127.0.0.1'
    return @{HasExited=$false}
}
function Start-Sleep {}
function Invoke-UsbNative([string] $File, [string[]] $Arguments) {
    $line = $Arguments -join ' '
    $script:calls += $line
    $code = 0
    $output = ''
    switch -Exact ($line) {
        'devices -l' {
            $output = 'List of devices attached' + [Environment]::NewLine + $script:devices
            if ($script:changePhone) { $script:devices = $script:devices.Replace('id:7','id:8') }
        }
        '-d get-serialno' {
            $output = $script:serial
            if ($script:swapSerial) {
                $script:devices = 'REPLACEMENT device transport_id:7'
                $script:serial = 'REPLACEMENT'
            }
        }
        '-t 7 shell getprop ro.kernel.qemu' { $output = $script:qemu }
        '-t 8 shell getprop ro.kernel.qemu' { $output = '' }
        '-t 7 reverse --list' { $output = $script:mapping }
        '-t 7 reverse --no-rebind tcp:3215 tcp:3215' {
            if ($script:race) { $code = 1 } else { $script:mapping = 'UsbFfs tcp:3215 tcp:3215' }
        }
        ':app:assembleDebug' {
            if ($File -ne $wrapper -or $pwd.Path -ne $script:UsbProject) { throw 'Wrong Gradle project' }
        }
        "dump badging $apk" { $output = $script:badging }
        "-t 7 install -r $apk" { $output = $script:install; if ($script:lostMapping) { $script:mapping = '' } }
        '-t 7 shell am start -W -n com.voicefleet.app.usb/.UsbActivity' {
            $output = $script:launch
        }
        default { throw "Unexpected command $line" }
    }
    return @{Code=$code; Text=$output}
}

function Reset-UsbFixture {
    $script:calls = @()
    $script:devices = 'PHONE device product:demo transport_id:7'
    $script:serial = 'PHONE'
    $script:listener = '127.0.0.1'
    $script:protocol = 'fleet-usb-fixture-v1'
    $script:simulation = $true
    $script:starts = 0
    $script:changePhone = $false
    $script:swapSerial = $false
    $script:race = $false
    $script:lostMapping = $false
    $script:install = 'Success'
    $script:launch = 'Status: ok' + [Environment]::NewLine + 'Activity: com.voicefleet.app.usb/.UsbActivity'
    $script:qemu = ''
    $script:mapping = 'UsbFfs tcp:4000 tcp:4000'
    $script:badging = @("package: name='com.voicefleet.app.usb' versionCode='1'", 'application-debuggable',
        "launchable-activity: name='com.voicefleet.app.usb.UsbActivity' label='Demo'") -join [Environment]::NewLine
}

function Assert-UsbRefusal([string] $Expected, [string] $Forbidden = 'reverse --no-rebind|install -r|am start') {
    $reason = ''
    try { Invoke-FleetUsb $apk } catch { $reason = $_.Exception.Message }
    if ($reason -notmatch $Expected -or ($script:calls -match $Forbidden)) {
        throw "Expected $Expected, got '$reason'. Calls: $script:calls"
    }
    $script:checks++
}

$script:checks = 0
try {
    Reset-UsbFixture
    $script:listener = $null
    Invoke-FleetUsb ''
    if ($script:starts -ne 1 -or ':app:assembleDebug' -notin $script:calls -or
        '-t 7 reverse --no-rebind tcp:3215 tcp:3215' -notin $script:calls -or
        $script:calls[-1] -notmatch 'am start') { throw 'Default launch sequence failed' }
    $script:checks++

    Reset-UsbFixture
    $script:mapping = 'UsbFfs tcp:3215 tcp:3215'
    $script:launch = $script:launch.Replace('/.UsbActivity', '/com.voicefleet.app.usb.UsbActivity')
    Invoke-FleetUsb $apk
    if ($script:starts -or $script:calls -match 'reverse --no-rebind|assembleDebug' -or
        $script:calls[-1] -notmatch 'am start') { throw 'Existing simulation and APK reuse failed' }
    $script:checks++

    foreach ($bad in @('', 'PHONE unauthorized transport_id:7', 'PHONE offline transport_id:7',
        'emulator-5554 device transport_id:7', '192.0.2.1:5555 device transport_id:7',
        ('PHONE device transport_id:7' + [Environment]::NewLine + 'SECOND device transport_id:8'))) {
        Reset-UsbFixture
        $script:devices = $bad
        Assert-UsbRefusal 'one authorized'
    }
    Reset-UsbFixture
    $script:serial = 'DIFFERENT'
    Assert-UsbRefusal 'one authorized'
    Reset-UsbFixture
    $script:qemu = '1'
    Assert-UsbRefusal 'one authorized'
    Reset-UsbFixture
    $script:changePhone = $true
    Assert-UsbRefusal 'transport changed'
    Reset-UsbFixture
    $script:swapSerial = $true
    Assert-UsbRefusal 'transport changed'
    Reset-UsbFixture
    $script:mapping = 'UsbFfs tcp:3215 tcp:3210'
    Assert-UsbRefusal 'conflicting'
    Reset-UsbFixture
    $script:protocol = 'other'
    Assert-UsbRefusal 'not the Fleet'
    if ($script:starts) { throw 'Replaced unrelated service' }
    Reset-UsbFixture
    $script:listener = '0.0.0.0'
    Assert-UsbRefusal 'loopback'
    foreach ($flag in @('true', $false)) {
        Reset-UsbFixture
        $script:simulation = $flag
        Assert-UsbRefusal 'confirm simulation'
    }
    Reset-UsbFixture
    $script:badging = $script:badging.Replace('app.usb','app')
    Assert-UsbRefusal 'microphone-free'
    Reset-UsbFixture
    $script:badging += ' android.permission.RECORD_AUDIO'
    Assert-UsbRefusal 'microphone-free'
    Reset-UsbFixture
    $script:race = $true
    Assert-UsbRefusal 'Cannot reserve' 'install -r|am start'
    Reset-UsbFixture
    $script:install = 'Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE]'
    Assert-UsbRefusal 'signing key' 'uninstall|clear|am start'
    Reset-UsbFixture
    $script:lostMapping = $true
    Assert-UsbRefusal 'mapping changed' 'am start'
    Reset-UsbFixture
    $script:launch = 'Error: activity not started'
    Assert-UsbRefusal 'did not confirm' 'uninstall|clear'
    foreach ($activity in @('', 'com.voicefleet.app/.UsbActivity', 'com.voicefleet.app.usb/.OtherActivity')) {
        Reset-UsbFixture
        $script:launch = 'Status: ok' + [Environment]::NewLine + 'Activity: ' + $activity
        Assert-UsbRefusal 'did not confirm' 'uninstall|clear'
    }
    Write-Host "$script:checks offline USB launcher checks passed."
} finally {
    Remove-Item -LiteralPath $apk, $wrapper
    $directory = Split-Path -Parent $apk
    while ($directory.StartsWith($script:UsbProject + '\')) {
        [IO.Directory]::Delete($directory)
        $directory = Split-Path -Parent $directory
    }
    [IO.Directory]::Delete($script:UsbProject)
}
