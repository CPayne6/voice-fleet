import SwiftUI
import FleetHeadsetCore

@MainActor final class CheckModel: ObservableObject {
    @Published var status = "Connect Bluetooth headphones, then choose a check."
    private let coordinator: HeadsetCoordinator
    init() {
        let routes = AppleHeadsetRouting()
        let audio = AppleHeadsetAudio(routes: routes)
        coordinator = HeadsetCoordinator(permission: AppleMicrophonePermission(), output: audio, microphone: audio)
        coordinator.onStatus = { [weak self] in self?.status = $0 }
    }
    func output() { coordinator.checkOutput() }
    func microphone() { coordinator.checkMicrophone() }
    func stop() { coordinator.cancel(); status = "Check stopped." }
}

@main struct FleetHeadsetApp: App {
    @StateObject private var model = CheckModel()
    @Environment(\.scenePhase) private var phase
    var body: some Scene {
        WindowGroup {
            VStack(alignment: .leading, spacing: 20) {
                Text("Fleet Headset Test").font(.largeTitle.bold())
                Text("Offline Bluetooth output and microphone checks. No server or sign-in is needed.").foregroundStyle(.secondary)
                Button("Check headset") { model.output() }.buttonStyle(.borderedProminent)
                Button("Check microphone") { model.microphone() }.buttonStyle(.bordered)
                Button("Stop") { model.stop() }.buttonStyle(.bordered)
                Text(model.status).accessibilityLabel("Status: \(model.status)").frame(maxWidth: .infinity, alignment: .leading)
                Text("The microphone check lasts up to five seconds. Audio is not saved or replayed.").font(.footnote).foregroundStyle(.secondary)
                Spacer()
            }.padding().onChange(of: phase) { value in if value == .background { model.stop() } }
        }
    }
}
