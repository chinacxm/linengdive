import Foundation
import GravityDiveCore

/// Phase 0 PoC benchmark CLI:
/// Verifies macOS permissions, AXUIElement extraction latency, and frontmost window context.
let perms = Permissions.status()
let extractor = AXTreeExtractor()
let ctx = extractor.extractFrontmostContext()

let summary: [String: Any] = [
    "permissions": [
        "accessibility": perms.accessibility,
        "screenRecording": perms.screenRecording,
        "microphone": perms.microphone
    ],
    "frontmostApp": ctx.appName,
    "bundleId": ctx.bundleId,
    "windowTitle": ctx.windowTitle,
    "display": "\(Int(ctx.displayWidth))x\(Int(ctx.displayHeight))",
    "axNodeCount": ctx.nodeCount,
    "axExtractMs": String(format: "%.2f", ctx.extractDurationMs)
]

if let data = try? JSONSerialization.data(withJSONObject: summary, options: [.prettyPrinted, .sortedKeys]),
   let str = String(data: data, encoding: .utf8) {
    print(str)
}
