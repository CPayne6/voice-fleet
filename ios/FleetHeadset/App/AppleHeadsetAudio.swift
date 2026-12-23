import AVFoundation
import FleetHeadsetCore

final class AppleHeadsetRouting: HeadsetRouting {
    private let session: AVAudioSession
    init(session: AVAudioSession = .sharedInstance()) { self.session = session }
    private func kind(_ port: AVAudioSession.Port?) -> HeadsetRoute {
        switch port {
        case .bluetoothA2DP: return .bluetoothMedia
        case .bluetoothLE: return .bluetoothLE
        case .bluetoothHFP: return .bluetoothHFP
        case nil: return .unavailable
        default: return .other
        }
    }
    var input: HeadsetRoute { kind(session.currentRoute.inputs.first?.portType) }
    var output: HeadsetRoute { kind(session.currentRoute.outputs.first?.portType) }
}
final class AppleMicrophonePermission: MicrophonePermission {
    func request(_ completion: @escaping (Bool) -> Void) { AVAudioSession.sharedInstance().requestRecordPermission(completion) }
}

/// Both checks inspect the actual route and stop on route changes and interruptions.
final class AppleHeadsetAudio: HeadsetOutput, HeadsetMicrophone {
    private let session: AVAudioSession
    private let routes: HeadsetRouting
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var observers: [NSObjectProtocol] = []
    private var active = false
    private var microphoneActive = false
    private var tapInstalled = false
    private var generation = 0
    private let captureLock = NSLock()
    private var captureTicket: Int?
    private var completion: ((String) -> Void)?
    private func setCaptureTicket(_ value: Int?) { captureLock.lock(); captureTicket = value; captureLock.unlock() }
    private func captureIsCurrent(_ value: Int) -> Bool { captureLock.lock(); defer { captureLock.unlock() }; return captureTicket == value }
    init(session: AVAudioSession = .sharedInstance(), routes: HeadsetRouting) { self.session = session; self.routes = routes }
    private func isBluetoothOutput(_ expected: String? = nil) -> Bool {
        let outputs = session.currentRoute.outputs
        guard outputs.count == 1, let output = outputs.first, HeadsetRoutePolicy.allowsOutput(routes.output) else { return false }
        return expected == nil || output.uid == expected
    }
    private func observe(_ valid: @escaping () -> Bool) {
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification, object: session, queue: .main) { [weak self] notification in
            let removed = (notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? NSNumber)?.uintValue == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue
            guard let self, self.active, removed || !valid() else { return }
            self.finish("Bluetooth route changed; check stopped.")
        })
        observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification, object: session, queue: .main) { [weak self] _ in
            guard let self, self.active else { return }; self.finish("Audio interrupted; check stopped.")
        })
    }
    func play(_ completion: @escaping (String) -> Void) {
        stop(); generation += 1; let ticket = generation; self.completion = completion
        do {
            try session.setCategory(.playback, mode: .default, options: [])
            try session.setActive(true); active = true
            guard isBluetoothOutput() else { finish("Select a Bluetooth audio output and retry."); return }
            let expected = session.currentRoute.outputs[0].uid
            observe { [weak self] in self?.isBluetoothOutput(expected) == true }
            let engine = AVAudioEngine(), player = AVAudioPlayerNode(); self.engine = engine; self.player = player
            engine.attach(player)
            let format = engine.mainMixerNode.outputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0,
                  let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(format.sampleRate * 0.3)),
                  let channels = buffer.floatChannelData else { finish("Audio output unavailable."); return }
            buffer.frameLength = buffer.frameCapacity
            for channel in 0..<Int(format.channelCount) { for frame in 0..<Int(buffer.frameLength) {
                channels[channel][frame] = Float(sin(2 * Double.pi * 880 * Double(frame) / format.sampleRate) * 0.12)
            } }
            engine.connect(player, to: engine.mainMixerNode, format: format)
            try engine.start()
            guard isBluetoothOutput(expected) else { finish("Bluetooth output changed; check stopped."); return }
            player.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in DispatchQueue.main.async {
                guard let self, self.active, self.generation == ticket else { return }
                self.finish(self.isBluetoothOutput(expected) ? "Bluetooth cue played. Did you hear it?" : "Bluetooth output changed; check stopped.")
            } }
            player.play()
        } catch { finish("Bluetooth output unavailable.") }
    }
    func start(level: @escaping (Int) -> Void, completion: @escaping (String) -> Void) {
        stop(); generation += 1; let ticket = generation; self.completion = completion
        do {
            try session.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetooth])
            try session.setActive(true); active = true; microphoneActive = true
            guard let input = session.availableInputs?.first(where: { $0.portType == .bluetoothHFP }) else {
                finish("No Bluetooth call microphone. Enable headset call audio and retry."); return
            }
            try session.setPreferredInput(input)
            let expected = input.uid
            waitForInput(expected, ticket: ticket, remaining: 30, stable: 0, level: level)
        } catch { finish("Bluetooth microphone unavailable.") }
    }
    private func actualInput(_ expected: String) -> Bool {
        let input = session.currentRoute.inputs.first
        return session.currentRoute.inputs.count == 1 && HeadsetRoutePolicy.allowsInput(routes.input) && input?.portType == .bluetoothHFP && input?.uid == expected
    }
    private func waitForInput(_ expected: String, ticket: Int, remaining: Int, stable: Int, level: @escaping (Int) -> Void) {
        guard active, generation == ticket else { return }
        guard remaining > 0 else { finish("Bluetooth microphone route did not settle."); return }
        let count = actualInput(expected) ? stable + 1 : 0
        guard count >= 3 else {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in self?.waitForInput(expected, ticket: ticket, remaining: remaining - 1, stable: count, level: level) }; return
        }
        observe { [weak self] in self?.actualInput(expected) == true }
        do {
            let engine = AVAudioEngine(); self.engine = engine
            let input = engine.inputNode, format = input.inputFormat(forBus: 0)
            guard format.sampleRate > 0, format.channelCount > 0 else { finish("Microphone format unavailable."); return }
            setCaptureTicket(ticket)
            input.installTap(onBus: 0, bufferSize: 1024, format: format) { [weak self] buffer, _ in
                guard let self, self.captureIsCurrent(ticket), self.actualInput(expected), let data = buffer.floatChannelData else { return }
                var peak: Float = 0
                for frame in 0..<Int(buffer.frameLength) { let sample = data[0][frame]; if sample.isFinite { peak = max(peak, abs(sample)) } }
                let percent = Int(min(1, peak) * 100)
                DispatchQueue.main.async { [weak self] in guard let self, self.active, self.generation == ticket, self.actualInput(expected) else { return }; level(percent) }
            }
            tapInstalled = true
            try engine.start()
            guard actualInput(expected) else { finish("Bluetooth microphone route changed; check stopped."); return }
            DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
                guard let self, self.active, self.generation == ticket else { return }; self.finish("Bluetooth microphone check complete. No audio saved.")
            }
        } catch { finish("Bluetooth microphone could not start.") }
    }
    private func finish(_ message: String) { let callback = completion; stop(); callback?(message) }
    func stop() {
        generation += 1
        setCaptureTicket(nil)
        let owned = active; active = false
        player?.stop(); player = nil
        if microphoneActive, tapInstalled { engine?.inputNode.removeTap(onBus: 0) }
        tapInstalled = false; microphoneActive = false
        engine?.stop(); engine = nil
        observers.forEach { NotificationCenter.default.removeObserver($0) }; observers.removeAll()
        completion = nil
        if owned { try? session.setActive(false, options: .notifyOthersOnDeactivation) }
    }
}
