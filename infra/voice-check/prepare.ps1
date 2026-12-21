# Windows-only synthetic speech fixtures. Run from the repository root.
$ErrorActionPreference = 'Stop'
$dir = New-Item -ItemType Directory -Force -Path 'artifacts/rtc-check'
function Get-VoiceFixtureAsset([string]$Url, [string]$Name, [string]$Hash) {
    $path = Join-Path $dir.FullName $Name
    if (!(Test-Path -LiteralPath $path)) {
        curl.exe -fsSL --max-time 180 $Url -o $path
        if ($LASTEXITCODE -ne 0) { throw "Download failed for $Name" }
    }
    if ((Get-FileHash -Algorithm SHA256 -LiteralPath $path).Hash -ne $Hash) {
        throw "Unexpected SHA-256 for $Name"
    }
    if ($Name.EndsWith('.zip')) {
        tar.exe -xf $path -C $dir.FullName
        if ($LASTEXITCODE -ne 0) { throw "Extraction failed for $Name" }
    }
}
Get-VoiceFixtureAsset 'https://github.com/livekit/livekit/releases/download/v1.14.1/livekit_1.14.1_windows_amd64.zip' 'livekit.zip' 'e97e314cde8907ed0a99aebca43f569f9e1ddb0a04e995c37bd04c4acf202734'
Get-VoiceFixtureAsset 'https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip' 'whisper.zip' 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b'
Get-VoiceFixtureAsset 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin' 'ggml-base.en.bin' 'a03779c86df3323075f5e796cb2ce5029f00ec8869eee3fdfb897afe36c6d002'
Add-Type -AssemblyName System.Speech
$speech = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    $speech.SelectVoice('Microsoft Zira Desktop')
    $phrases = @{status='Fleet, check status.'; queue='Fleet, queue a job to fix the login form.'; steer='Fleet, tell task one, check the second case.'}
    $phrases.interrupt = 'Fleet, stop speaking.'
    $phrases.parallel = 'Fleet, queue a job to review the color scheme.'
    $phrases.named = 'Fleet, queue project atlas to review the color scheme.'
    $phrases.projectsteer = 'Fleet, tell project atlas to check the second case.'
    foreach ($name in @($phrases.Keys)) {
        $phrases["echo-$name"] = "Echo " + $phrases[$name]
    }
    foreach ($name in $phrases.Keys) {
        $wav = Join-Path $dir.FullName "$name.wav"
        $pcm = Join-Path $dir.FullName "$name.pcm"
        $speech.SetOutputToWaveFile($wav)
        $speech.Speak($phrases[$name])
        $speech.SetOutputToNull()
        ffmpeg -loglevel error -y -i $wav -ar 16000 -ac 1 -f s16le $pcm
        if ($LASTEXITCODE -ne 0) { throw "Audio conversion failed for $name" }
    }
} finally { $speech.Dispose() }
