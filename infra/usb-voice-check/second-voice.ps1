# Opt-in Windows-only synthetic voice check. Audio is held only in memory.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$synth = [System.Speech.Synthesis.SpeechSynthesizer]::new()
$memory = [System.IO.MemoryStream]::new()
$process = $null
try {
    $synth.SelectVoice('Microsoft David Desktop')
    $format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
    $synth.SetOutputToAudioStream($memory, $format)
    $synth.Speak('Fleet. Fleet, check status.')
    $synth.SetOutputToNull()
    $bytes = $memory.ToArray()
    if ($bytes.Length -eq 0 -or $bytes.Length -gt 480000) { throw 'Invalid synthetic fixture' }
    $info = [System.Diagnostics.ProcessStartInfo]::new()
    $info.FileName = (Get-Command node.exe).Source
    $scriptPath = Join-Path $PSScriptRoot 'second-voice.cjs'
    if ($scriptPath.Contains('"')) { throw 'Invalid script path' }
    $info.Arguments = '"' + $scriptPath + '"'
    $info.WorkingDirectory = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $process = [System.Diagnostics.Process]::Start($info)
    $process.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
    $process.StandardInput.Close()
    if (-not $process.WaitForExit(45000)) { $process.Kill(); throw 'Synthetic check timed out' }
    $output = $process.StandardOutput.ReadToEnd()
    $null = $process.StandardError.ReadToEnd()
    if ($process.ExitCode -ne 0) { throw 'Synthetic check failed' }
    Write-Output $output.Trim()
} finally {
    if ($process) { $process.Dispose() }
    $synth.Dispose()
    $memory.Dispose()
}
