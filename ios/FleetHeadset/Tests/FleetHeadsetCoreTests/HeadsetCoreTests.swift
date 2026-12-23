import XCTest
@testable import FleetHeadsetCore

private final class FakePermission: MicrophonePermission { var reply: ((Bool)->Void)?; func request(_ completion: @escaping (Bool)->Void) { reply = completion } }
private final class FakeOutput: HeadsetOutput { var plays=0; var stops=0; func play(_ completion: @escaping (String)->Void) { plays += 1; completion("done") }; func stop() { stops += 1 } }
private final class FakeMic: HeadsetMicrophone { var starts=0; var stops=0; func start(level: @escaping (Int)->Void, completion: @escaping (String)->Void) { starts += 1; level(42) }; func stop() { stops += 1 } }
final class HeadsetCoreTests: XCTestCase {
    func testBluetoothOnlyPolicy() {
        XCTAssertTrue(HeadsetRoutePolicy.allowsOutput(.bluetoothMedia))
        XCTAssertTrue(HeadsetRoutePolicy.allowsOutput(.bluetoothLE))
        XCTAssertTrue(HeadsetRoutePolicy.allowsOutput(.bluetoothHFP))
        XCTAssertFalse(HeadsetRoutePolicy.allowsOutput(.other))
        XCTAssertFalse(HeadsetRoutePolicy.allowsOutput(.unavailable))
        XCTAssertTrue(HeadsetRoutePolicy.allowsInput(.bluetoothHFP))
        XCTAssertFalse(HeadsetRoutePolicy.allowsInput(.other))
        XCTAssertFalse(HeadsetRoutePolicy.allowsInput(.bluetoothLE))
    }
    @MainActor func testExplicitPermissionAndCancellation() async {
        let permission=FakePermission(), output=FakeOutput(), mic=FakeMic()
        let coordinator=HeadsetCoordinator(permission: permission, output: output, microphone: mic)
        coordinator.checkMicrophone(); XCTAssertEqual(mic.starts,0)
        coordinator.cancel(); permission.reply?(true); await Task.yield(); XCTAssertEqual(mic.starts,0)
        coordinator.checkMicrophone(); permission.reply?(false); await Task.yield(); XCTAssertEqual(mic.starts,0)
        coordinator.checkMicrophone(); permission.reply?(true); await Task.yield(); XCTAssertEqual(mic.starts,1)
        coordinator.cancel(); XCTAssertGreaterThan(mic.stops,0)
    }
    @MainActor func testOutputIsExplicit() {
        let permission=FakePermission(), output=FakeOutput(), mic=FakeMic()
        let coordinator=HeadsetCoordinator(permission: permission, output: output, microphone: mic)
        XCTAssertEqual(output.plays,0); coordinator.checkOutput(); XCTAssertEqual(output.plays,1); XCTAssertEqual(mic.starts,0)
    }
}
