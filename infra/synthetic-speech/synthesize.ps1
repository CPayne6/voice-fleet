param([Parameter(Mandatory=$true)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$speech = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    $speech.SelectVoice('Microsoft Zira Desktop')
    $format = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
    $phrases = @(
        'Tell session notes on paired to remember the login form.',
        'Check session notes on paired.',
        'Stop speaking.',
        'What finished.',
        'Tell session other on paired to remember the login form.'
    )
    for ($i = 0; $i -lt $phrases.Count; $i++) {
        $speech.SetOutputToWaveFile((Join-Path $OutputDirectory "$i.wav"), $format)
        $speech.Speak($phrases[$i])
        $speech.SetOutputToNull()
    }
} finally { $speech.Dispose() }
