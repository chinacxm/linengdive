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
    public let hudExcluded: Bool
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
                domain: "linengdive.ScreenCapture",
                code: 403,
                userInfo: [NSLocalizedDescriptionKey: "Screen Recording permission not granted"]
            )
        }

        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let display = content.displays.first else {
            throw NSError(
                domain: "linengdive.ScreenCapture",
                code: 404,
                userInfo: [NSLocalizedDescriptionKey: "No active display found"]
            )
        }

        let ownPid = ProcessInfo.processInfo.processIdentifier
        let ownBundleId = Bundle.main.bundleIdentifier ?? "com.linengdive.app"
        let effectiveBlacklist = excludedBundleIds.union([ownBundleId])

        let excludedApps = content.applications.filter { app in
            effectiveBlacklist.contains(app.bundleIdentifier) || app.processID == ownPid
        }
        let ownWindows = content.windows.filter { win in
            win.owningApplication?.processID == ownPid
        }
        let excludedWindows = content.windows.filter { win in
            let pid = win.owningApplication?.processID ?? -1
            let bid = win.owningApplication?.bundleIdentifier ?? ""
            return pid == ownPid || effectiveBlacklist.contains(bid)
        }

        // Fail-closed own-HUD verification: if our HUD/Overlay windows are on screen, they MUST be in excludedWindows
        let ownWindowIds = Set(ownWindows.map(\.windowID))
        let excludedWindowIds = Set(excludedWindows.map(\.windowID))
        guard ownWindowIds.isSubset(of: excludedWindowIds) else {
            throw NSError(
                domain: "LinengDive.ScreenCapture",
                code: 500,
                userInfo: [NSLocalizedDescriptionKey: "Fail-closed capture error: could not verify own HUD exclusion"]
            )
        }

        let filter: SCContentFilter
        let targetWidth: Int
        let targetHeight: Int
        let sourceRect: RectDTO

        if activeWindowOnly {
            guard let frontApp = NSWorkspace.shared.frontmostApplication else {
                throw NSError(
                    domain: "LinengDive.ScreenCapture",
                    code: 404,
                    userInfo: [NSLocalizedDescriptionKey: "Fail-closed single-window capture: no frontmost application found"]
                )
            }
            let frontPid = frontApp.processIdentifier
            let frontBid = frontApp.bundleIdentifier ?? ""
            guard frontPid != ownPid, !effectiveBlacklist.contains(frontBid) else {
                throw NSError(
                    domain: "LinengDive.ScreenCapture",
                    code: 403,
                    userInfo: [NSLocalizedDescriptionKey: "Fail-closed single-window capture: frontmost app is excluded or self"]
                )
            }
            let matchingWindows = content.windows.filter { win in
                win.owningApplication?.processID == frontPid
                    && win.isOnScreen
                    && win.frame.width > 100
                    && win.frame.height > 100
            }
            guard let win = matchingWindows.max(by: { ($0.frame.width * $0.frame.height) < ($1.frame.width * $1.frame.height) }) else {
                throw NSError(
                    domain: "LinengDive.ScreenCapture",
                    code: 404,
                    userInfo: [NSLocalizedDescriptionKey: "Fail-closed single-window capture: no visible window for frontmost app (refusing full-display fallback)"]
                )
            }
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
                domain: "linengdive.ScreenCapture",
                code: 500,
                userInfo: [NSLocalizedDescriptionKey: "Failed to create JPEG encoder"]
            )
        }
        let props = [kCGImageDestinationLossyCompressionQuality: jpegQuality] as CFDictionary
        CGImageDestinationAddImage(dest, cgImage, props)
        guard CGImageDestinationFinalize(dest) else {
            throw NSError(
                domain: "linengdive.ScreenCapture",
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
            hudExcluded: true,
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
