// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "LinengDiveNative",
    platforms: [
        .macOS(.v14)
    ],
    products: [
        .library(name: "LinengDiveCore", targets: ["LinengDiveCore"]),
        .executable(name: "LinengDiveApp", targets: ["LinengDiveApp"]),
        .executable(name: "LinengDiveBench", targets: ["LinengDiveBench"])
    ],
    targets: [
        .target(
            name: "LinengDiveCore",
            linkerSettings: [
                .linkedFramework("AppKit"),
                .linkedFramework("SwiftUI"),
                .linkedFramework("ApplicationServices"),
                .linkedFramework("CoreGraphics"),
                .linkedFramework("ScreenCaptureKit"),
                .linkedFramework("AVFoundation"),
                .linkedFramework("Speech"),
                .linkedFramework("Carbon")
            ]
        ),
        .executableTarget(
            name: "LinengDiveApp",
            dependencies: ["LinengDiveCore"]
        ),
        .executableTarget(
            name: "LinengDiveBench",
            dependencies: ["LinengDiveCore"]
        ),
        .testTarget(
            name: "LinengDiveCoreTests",
            dependencies: ["LinengDiveCore"]
        )
    ]
)
