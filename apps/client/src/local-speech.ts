// On-device Web Speech recognition is experimental and browser-dependent. It is
// used only when the browser exposes processLocally and reports en-US installed;
// this wrapper never requests a language-pack download or falls back to a server.
type RecognitionResult = { transcript: string }
type RecognitionEvent = { resultIndex: number; results: ArrayLike<{ isFinal: boolean; 0: RecognitionResult }> }
type RecognitionError = { error: string }
type Recognition = {
  lang: string
  continuous: boolean
  interimResults: boolean
  processLocally: boolean
  onresult: ((event: RecognitionEvent) => void) | null
  onerror: ((event: RecognitionError) => void) | null
  onend: (() => void) | null
  start(): void
  abort(): void
}
type RecognitionConstructor = {
  new(): Recognition
  available?: (options: { langs: string[]; processLocally: boolean }) => Promise<string>
}

export async function listenLocal(onText: (text: string) => void, onEnd: () => void, onError: (message: string) => void, signal?: AbortSignal): Promise<() => void> {
  const noop = () => {}
  if (signal?.aborted) return noop
  const browser = window as unknown as { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor }
  const Constructor = browser.SpeechRecognition ?? browser.webkitSpeechRecognition
  if (!Constructor || typeof Constructor.available !== 'function') {
    onError('On-device speech recognition is not available in this browser.')
    return noop
  }
  let recognition: Recognition
  try {
    recognition = new Constructor()
    if (!('processLocally' in recognition)) {
      if (!signal?.aborted) onError('On-device English speech recognition is not supported.')
      return noop
    }
    const availability = await Constructor.available({ langs: ['en-US'], processLocally: true })
    if (signal?.aborted) return noop
    if (availability !== 'available') {
      onError('On-device English speech recognition is not installed.')
      return noop
    }
  } catch {
    if (!signal?.aborted) onError('Unable to check on-device speech recognition.')
    return noop
  }
  let finished = false
  let delivered = false
  const finish = () => {
    if (finished) return
    finished = true
    recognition.onresult = null; recognition.onerror = null; recognition.onend = null
    signal?.removeEventListener('abort', abort)
    onEnd()
  }
  const abort = () => {
    if (finished) return
    finish()
    try { recognition.abort() } catch { /* Already stopped. */ }
  }
  signal?.addEventListener('abort', abort, { once: true })
  if (signal?.aborted) { abort(); return noop }
  recognition.lang = 'en-US'
  recognition.continuous = false
  recognition.interimResults = false
  recognition.processLocally = true
  recognition.onresult = event => {
    if (finished || delivered) return
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i]
      if (result.isFinal) { delivered = true; onText(result[0].transcript); break }
    }
  }
  recognition.onerror = event => {
    if (finished) return
    if (event.error === 'no-speech') { finish(); return }
    onError(event.error === 'not-allowed' || event.error === 'service-not-allowed' ? 'Microphone permission was denied.' : `Speech recognition failed: ${event.error}`)
    finish()
  }
  recognition.onend = finish
  try { recognition.start() } catch { onError('Unable to start on-device speech recognition.'); finish() }
  return abort
}

