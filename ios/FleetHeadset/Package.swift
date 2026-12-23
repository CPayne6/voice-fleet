// swift-tools-version: 5.9
import PackageDescription
let package = Package(name: "FleetHeadsetCore", platforms: [.iOS(.v15), .macOS(.v10_15)], products: [.library(name: "FleetHeadsetCore", targets: ["FleetHeadsetCore"])], targets: [.target(name: "FleetHeadsetCore"), .testTarget(name: "FleetHeadsetCoreTests", dependencies: ["FleetHeadsetCore"])])
