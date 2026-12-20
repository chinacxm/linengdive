import Foundation
import AppKit
import LinengDiveCore

struct AppBenchStats: Codable {
    let appName: String
    let bundleId: String
    let iterations: Int
    let avgNodeCount: Double
    let minMs: Double
    let p50Ms: Double
    let p95Ms: Double
    let maxMs: Double
}

struct CrossAppBenchReport: Codable {
    let permissions: PermissionStatusDTO
    let totalAppsTested: Int
    let totalExtractions: Int
    let overallP50Ms: Double
    let overallP95Ms: Double
    let overallMaxMs: Double
    let killSwitchLatencyUs: Double
    let perApp: [AppBenchStats]
}

func percentile(_ sorted: [Double], _ p: Double) -> Double {
    guard !sorted.isEmpty else { return 0 }
    let idx = min(sorted.count - 1, max(0, Int(Double(sorted.count - 1) * p)))
    return sorted[idx]
}

func round2(_ v: Double) -> Double {
    (v * 100).rounded() / 100
}

let args = CommandLine.arguments
let extractor = AXTreeExtractor()
let perms = Permissions.status()

if args.contains("--ipc-server") {
    let sock = args.dropFirst().first(where: { $0.hasPrefix("/") }) ?? "/tmp/linengdive-bench.sock"
    let ipc = IPCServer(socketPath: sock)
    ipc.requestHandler = { req in
        switch req.method {
        case "ping":
            return RPCResponse(id: req.id, result: .object(["ok": .bool(true)]))
        case "permissions.status":
            let p = Permissions.status()
            return RPCResponse(id: req.id, result: .object([
                "accessibility": .bool(p.accessibility),
                "screenRecording": .bool(p.screenRecording),
                "microphone": .bool(p.microphone)
            ]))
        case "context.get":
            let c = extractor.extractFrontmostContext()
            return RPCResponse(id: req.id, result: .object([
                "appName": .string(c.appName),
                "nodeCount": .number(Double(c.nodeCount)),
                "extractDurationMs": .number(c.extractDurationMs)
            ]))
        default:
            return RPCResponse(id: req.id, result: .object(["ok": .bool(true)]))
        }
    }
    try ipc.start()
    print("IPC_READY \(sock)")
    fflush(stdout)
    RunLoop.main.run()
} else if args.contains("--cross-app") {
    var iterations = 40
    if let i = args.firstIndex(of: "--iterations"), i + 1 < args.count, let n = Int(args[i + 1]) {
        iterations = max(1, min(500, n))
    }

    let blacklist: Set<String> = [
        "com.1password.1password",
        "com.apple.keychainaccess",
        "com.bitwarden.desktop"
    ]

    let regularApps = NSWorkspace.shared.runningApplications.filter { app in
        app.activationPolicy == .regular
            && !app.isTerminated
            && !(app.bundleIdentifier.map { blacklist.contains($0) } ?? false)
    }

    var allSamples: [Double] = []
    var perApp: [AppBenchStats] = []

    for app in regularApps.prefix(8) {
        let name = app.localizedName ?? "Unknown"
        let bid = app.bundleIdentifier ?? "unknown"
        var samples: [Double] = []
        var totalNodes = 0
        for _ in 0..<iterations {
            let ctx = extractor.extractAppContext(pid: app.processIdentifier, appName: name, bundleId: bid)
            samples.append(ctx.extractDurationMs)
            totalNodes += ctx.nodeCount
        }
        let sorted = samples.sorted()
        allSamples.append(contentsOf: samples)
        perApp.append(AppBenchStats(
            appName: name,
            bundleId: bid,
            iterations: iterations,
            avgNodeCount: round2(Double(totalNodes) / Double(iterations)),
            minMs: round2(sorted.first ?? 0),
            p50Ms: round2(percentile(sorted, 0.50)),
            p95Ms: round2(percentile(sorted, 0.95)),
            maxMs: round2(sorted.last ?? 0)
        ))
    }

    // Measure local kill-switch software latch latency across 10,000 triggers
    let inputCtrl = InputController()
    let ksStart = CFAbsoluteTimeGetCurrent()
    for _ in 0..<10_000 {
        inputCtrl.resetAbort()
        inputCtrl.triggerEmergencyStop(reason: "bench")
    }
    let ksUs = ((CFAbsoluteTimeGetCurrent() - ksStart) * 1_000_000.0) / 10_000.0

    let sortedAll = allSamples.sorted()
    let report = CrossAppBenchReport(
        permissions: perms,
        totalAppsTested: perApp.count,
        totalExtractions: allSamples.count,
        overallP50Ms: round2(percentile(sortedAll, 0.50)),
        overallP95Ms: round2(percentile(sortedAll, 0.95)),
        overallMaxMs: round2(sortedAll.last ?? 0),
        killSwitchLatencyUs: round2(ksUs),
        perApp: perApp
    )
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    if let data = try? encoder.encode(report), let str = String(data: data, encoding: .utf8) {
        print(str)
    }
} else {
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
}
