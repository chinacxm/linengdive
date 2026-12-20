import Foundation
import ApplicationServices
import CoreGraphics
import AVFoundation

public enum Permissions {
    public static func status() -> PermissionStatusDTO {
        let ax = AXIsProcessTrusted()
        let screen = CGPreflightScreenCaptureAccess()
        let micStatus = AVCaptureDevice.authorizationStatus(for: .audio)
        let mic = (micStatus == .authorized)
        return PermissionStatusDTO(
            accessibility: ax,
            screenRecording: screen,
            microphone: mic
        )
    }

    @discardableResult
    public static func requestAccessibility(prompt: Bool = true) -> Bool {
        let key = "AXTrustedCheckOptionPrompt" as CFString
        let options = [key: prompt] as CFDictionary
        return AXIsProcessTrustedWithOptions(options)
    }

    @discardableResult
    public static func requestScreenRecording() -> Bool {
        return CGRequestScreenCaptureAccess()
    }

    public static func requestMicrophone() async -> Bool {
        return await withCheckedContinuation { continuation in
            AVCaptureDevice.requestAccess(for: .audio) { granted in
                continuation.resume(returning: granted)
            }
        }
    }
}
