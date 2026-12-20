// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "GravityDiveNative",
    platforms: [
        .macOS(.v14)
    ],
    products: [
        .library(name: "GravityDiveCore", targets: ["GravityDiveCore"]),
        .executable(name: "GravityDiveApp", targets: ["GravityDiveApp"]),
        .executable(name: "GravityDivePoC", targets: ["GravityDivePoC"])
    ],
    targets: [
        .target(
            name: "GravityDiveCore",
            linkerSettings: [
                .linkedFramework("AppKit"),
                .linkedFramework("SwiftUI"),
                .linkedFramework("ApplicationServices"),
                .linkedFramework("CoreGraphics"),
                .linkedFramework("ScreenCaptureKit"),
                .linkedFramework("AVFoundation"),
                .linkedFramework("Carbon")
            ]
        ),
        .executableTarget(
            name: "GravityDiveApp",
            dependencies: ["GravityDiveCore"]
        ),
        .executableTarget(
            name: "GravityDivePoC",
            dependencies: ["GravityDiveCore"]
        ),
        .testTarget(
            name: "GravityDiveCoreTests",
            dependencies: ["GravityDiveCore"]
        )
    ]
)
