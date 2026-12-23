import Foundation

public enum HeadsetRoute: Equatable { case bluetoothMedia, bluetoothLE, bluetoothHFP, other, unavailable }
public enum HeadsetRoutePolicy {
    public static func allowsOutput(_ route: HeadsetRoute) -> Bool { [.bluetoothMedia, .bluetoothLE, .bluetoothHFP].contains(route) }
    public static func allowsInput(_ route: HeadsetRoute) -> Bool { route == .bluetoothHFP }
}
public protocol HeadsetRouting { var output: HeadsetRoute { get }; var input: HeadsetRoute { get } }
public protocol MicrophonePermission { func request(_ completion: @escaping (Bool) -> Void) }
public protocol HeadsetOutput { func play(_ completion: @escaping (String) -> Void); func stop() }
public protocol HeadsetMicrophone { func start(level: @escaping (Int) -> Void, completion: @escaping (String) -> Void); func stop() }

@MainActor public final class HeadsetCoordinator {
    private let permission: MicrophonePermission
    private let output: HeadsetOutput
    private let microphone: HeadsetMicrophone
    private var generation = 0
    public var onStatus: ((String) -> Void)?
    public init(permission: MicrophonePermission, output: HeadsetOutput, microphone: HeadsetMicrophone) {
        self.permission = permission; self.output = output; self.microphone = microphone
    }
    public func checkOutput() {
        cancel(); let ticket = generation
        onStatus?("Checking Bluetooth output…")
        output.play { [weak self] message in Task { @MainActor in guard let self, self.generation == ticket else { return }; self.onStatus?(message) } }
    }
    public func checkMicrophone() {
        cancel(); let ticket = generation
        onStatus?("Requesting microphone access…")
        permission.request { [weak self] allowed in Task { @MainActor in
            guard let self, self.generation == ticket else { return }
            guard allowed else { self.onStatus?("Microphone permission denied."); return }
            self.onStatus?("Checking Bluetooth microphone…")
            self.microphone.start(level: { [weak self] peak in Task { @MainActor in
                guard let self, self.generation == ticket else { return }; self.onStatus?("Bluetooth microphone · peak \(max(0, min(100, peak)))%")
            } }, completion: { [weak self] message in Task { @MainActor in
                guard let self, self.generation == ticket else { return }; self.onStatus?(message)
            } })
        } }
    }
    public func cancel() { generation += 1; output.stop(); microphone.stop() }
}
