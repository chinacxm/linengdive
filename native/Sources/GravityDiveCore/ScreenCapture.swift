import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers
@preconcurrency import ScreenCaptureKit

public struct CaptureResult: Codable, Sendable {
    public let jpegBase64: String
    public let width: Int
    public let height: Int
    public let sourceRect: RectDTO
    public let byteSize: Int
    public let frameHash: String
    public let excludedBundleIds: [String]
}

/// Captures desktop or active window frames via ScreenCaptureKit with OS-level
/// application/window exclusion so sensitive apps never emit a single pixel.
public final class ScreenCaptureService: @unchecked Sendable {
    private var excludedBundleIds: Set<String> = [
        "com.1password.1password",
        "com.apple.keychainaccess",
        "com.bitwarden.desktop"
    ]

    public init() {}

    public func setExcludedBundleIds(_ bundleIds: [String]) {
        excludedBundleIds = Set(bundleIds)
    }

    public func getExcludedBundleIds() -> [String] {
        return Array(excludedBundleIds).sorted()
    }

    public func captureFrame(
        maxDimension: Int = 1280,
        jpegQuality: Double = 0.72,
        activeWindowOnly: Bool = false
    ) async throws -> CaptureResult {
        guard CGPreflightScreenCaptureAccess() else {
            throw NSError(
                domain: "GravityDive.ScreenCapture",
                code: 403,
                userInfo: [NSLocalizedDescriptionKey: "Screen Recording permission not granted"]
            )
        }

        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = content.displays.first else {
            throw NSError(
                domain: "GravityDive.ScreenCapture",
                code: 404,
                userInfo: [NSLocalizedDescriptionKey: "No active display found"]
            )
        }

        let excludedApps = content.applications.filter { app in
            excludedBundleIds.contains(app.bundleIdentifier)
        }
        let excludedWindows = content.windows.filter { win in
            guard let bid = win.owningApplication?.bundleIdentifier else { return false }
            return excludedBundleIds.contains(bid)
        }

        let filter: SCContentFilter
        let targetWidth: Int
        let targetHeight: Int
        let sourceRect: RectDTO

        if activeWindowOnly,
           let win = content.windows.first(where: {
               $0.isOnScreen && $0.frame.width > 100 && $0.frame.height > 100
                   && !excludedBundleIds.contains($0.owningApplication?.bundleIdentifier ?? "")
           }) {
            filter = SCContentFilter(desktopIndependentWindow: win)
            targetWidth = Int(win.frame.width)
            targetHeight = Int(win.frame.height)
            sourceRect = RectDTO(win.frame)
        } else {
            filter = SCContentFilter(
                display: display,
                excludingApplications: excludedApps,
                exceptingWindows: excludedWindows
            )
            targetWidth = display.width
            targetHeight = display.height
            sourceRect = RectDTO(x: 0, y: 0, width: Double(display.width), height: Double(display.height))
        }

        let scale = min(1.0, Double(maxDimension) / Double(max(targetWidth, targetHeight)))
        let outW = max(1, Int(Double(targetWidth) * scale))
        let outH = max(1, Int(Double(targetHeight) * scale))

        let config = SCStreamConfiguration()
        config.width = outW
        config.height = outH
        config.showsCursor = false
        config.capturesAudio = false

        let cgImage = try await SCScreenshotManager.captureImage(
            contentFilter: filter,
            configuration: config
        )

        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(
            data,
            UTType.jpeg.identifier as CFString,
            1,
            nil
        ) else {
            throw NSError(
                domain: "GravityDive.ScreenCapture",
                code: 500,
                userInfo: [NSLocalizedDescriptionKey: "Failed to create JPEG encoder"]
            )
        }
        let props = [kCGImageDestinationLossyCompressionQuality: jpegQuality] as CFDictionary
        CGImageDestinationAddImage(dest, cgImage, props)
        guard CGImageDestinationFinalize(dest) else {
            throw NSError(
                domain: "GravityDive.ScreenCapture",
                code: 500,
                userInfo: [NSLocalizedDescriptionKey: "Failed to finalize JPEG frame"]
            )
        }

        let jpegData = data as Data
        let hash = fastHash(jpegData)
        return CaptureResult(
            jpegBase64: jpegData.base64EncodedString(),
            width: outW,
            height: outH,
            sourceRect: sourceRect,
            byteSize: jpegData.count,
            frameHash: hash,
            excludedBundleIds: getExcludedBundleIds()
        )
    }

    /// Lightweight sampled FNV-1a hash for rapid idle/change detection without loading full image buffers.
    private func fastHash(_ data: Data) -> String {
        var hash: UInt64 = 14695981039346656037
        let stride = max(1, data.count / 1024)
        var i = 0
        data.withUnsafeBytes { raw in
            let bytes = raw.bindMemory(to: UInt8.self)
            while i < bytes.count {
                hash ^= UInt64(bytes[i])
                hash &*= 1099511628211
                i += stride
            }
        }
        return String(format: "%016llx", hash)
    }
}
