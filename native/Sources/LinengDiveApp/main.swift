import Foundation
import AppKit
import LinengDiveCore

@MainActor
final class LinengDiveDelegate: NSObject, NSApplicationDelegate {
    private let axExtractor = AXTreeExtractor()
    private let screenCapture = ScreenCaptureService()
    private let inputController = InputController()
    private let audioPipeline = AudioPipeline()
    private let localSpeech = LocalSpeechRecognizer()
    private let overlay = OverlayWindowController()
    private let hud = FloatingHUDController()
    private let confirmCard = ConfirmCardController()
    private let onboarding = OnboardingWindowController()
    private let desktopClaim = DesktopClaim()
    private let ipc = IPCServer(
        socketPath: ProcessInfo.processInfo.environment["LINENGDIVE_SOCKET"] ?? "/tmp/linengdive.sock"
    )
    private var statusItem: NSStatusItem?
    private var hotKeyManager: GlobalHotKeyManager?
    private var brainProcess: Process?
    private let adminPort = ProcessInfo.processInfo.environment["LINENGDIVE_ADMIN_PORT"] ?? "38420"
    private var adminUrl: URL { URL(string: "http://127.0.0.1:\(adminPort)")! }
    private var helpUrl: URL { URL(string: "http://127.0.0.1:\(adminPort)/help")! }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)
        setupMenuBar()
        hud.show()

        hud.model.onOpenAdmin = { [weak self] in
            self?.openAdminConsole()
        }
        hud.model.onToggleVoice = { [weak self] enabled in
            self?.ipc.broadcastEvent(RPCEvent(
                method: "hud.voice_toggled",
                params: .object(["enabled": .bool(enabled)])
            ))
        }
        hud.model.onDictateOnce = { [weak self] in
            self?.startOfflineDictation()
        }

        audioPipeline.onSpeechChunk = { [weak self] pcmData, rms in
            self?.ipc.broadcastEvent(RPCEvent(
                method: "audio.speech_chunk",
                params: .object([
                    "pcm16kBase64": .string(pcmData.base64EncodedString()),
                    "rms": .number(Double(rms))
                ])
            ))
        }
        audioPipeline.onSpeechStateChanged = { [weak self] speaking in
            self?.ipc.broadcastEvent(RPCEvent(
                method: "audio.speech_state",
                params: .object(["speaking": .bool(speaking)])
            ))
        }

        onboarding.model.onOpenAdmin = { [weak self] in self?.openAdminConsole() }
        onboarding.model.onOpenHelp = { [weak self] in self?.openHelpManual() }
        onboarding.model.onOpenAccessibilityPrefs = { [weak self] in self?.openAccessibilityPrefs() }
        onboarding.model.onOpenScreenRecordingPrefs = { [weak self] in self?.openScreenRecordingPrefs() }
        onboarding.model.onRequestMicrophone = { [weak self] in
            Task {
                _ = await Permissions.requestMicrophone()
                await MainActor.run { self?.onboarding.model.refreshPermissions() }
            }
        }
        onboarding.model.onFinish = { [weak self] in
            self?.onboarding.close()
        }
        confirmCard.verifyPhysicalOrigin = { [weak self] in
            self?.inputController.hadRecentPhysicalClick(windowSec: 2.0) ?? false
        }

        LanguageStore.shared.onChanged = { [weak self] newLang in
            self?.rebuildMenuBar()
            let readyText = newLang == .zh
                ? "linengdive 就绪 (Ctrl+Space) · 点击齿轮打开后台"
                : "linengdive Ready (Ctrl+Space) · Click gear for Admin"
            self?.hud.updateStatus(state: .idle, text: readyText)
        }

        let hk = GlobalHotKeyManager { [weak self] in
            Task { @MainActor in
                self?.hud.toggle()
                self?.ipc.broadcastEvent(RPCEvent(
                    method: "hud.hotkey_toggled",
                    params: .object(["shortcut": .string("Control+Space")])
                ))
            }
        }
        let hotkeyOk = hk.registerControlSpace()
        hotKeyManager = hk

        hud.model.onStop = { [weak self] in
            self?.inputController.triggerEmergencyStop(reason: "hud_stop_button")
        }
        hud.model.onSubmitGoal = { [weak self] text, mode in
            self?.hud.updateStatus(state: .thinking, text: "已提交: \(text)")
            self?.ipc.broadcastEvent(RPCEvent(
                method: "hud.goal_submitted",
                params: .object([
                    "goal": .string(text),
                    "mode": .string(mode)
                ])
            ))
        }

        inputController.onEmergencyStop = { [weak self] reason in
            Task { @MainActor in
                self?.confirmCard.cancelPending()
                self?.overlay.clear()
                self?.hud.updateStatus(state: .stopped, text: "已急停 (\(reason))")
                self?.ipc.broadcastEvent(RPCEvent(
                    method: "safety.emergency_stop",
                    params: .object(["reason": .string(reason)])
                ))
            }
        }
        _ = inputController.startKillSwitchMonitor()

        ipc.requestHandler = { [weak self] req in
            guard let self else {
                return RPCResponse(id: req.id, error: RPCError(code: -32000, message: "Server shutting down"))
            }
            return await self.handleRPC(req)
        }

        do {
            _ = desktopClaim.acquire()
            try ipc.start()
            launchBundledBrainIfNeeded()
            let hkHint = hotkeyOk ? "Ctrl+Space" : "菜单栏"
            hud.updateStatus(state: .idle, text: "linengdive 就绪 (\(hkHint)) · 点击齿轮打开后台")
            if onboarding.shouldShowOnLaunch() {
                onboarding.show()
            }
        } catch {
            hud.updateStatus(state: .stopped, text: "IPC 启动失败: \(error.localizedDescription)")
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        hotKeyManager?.unregister()
        inputController.stopKillSwitchMonitor()
        ipc.stop()
        desktopClaim.release()
        if let proc = brainProcess, proc.isRunning {
            proc.terminate()
        }
    }

    private func setupMenuBar() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        item.button?.title = "LD"
        statusItem = item
        rebuildMenuBar()
    }

    private func rebuildMenuBar() {
        let lang = LanguageStore.shared
        let menu = NSMenu()
        menu.addItem(withTitle: lang.t("打开后台配置页面…", "Open Admin Console…"), action: #selector(openAdminConsole), keyEquivalent: ",")
        menu.addItem(withTitle: lang.t("使用帮助手册…", "Help Manual…"), action: #selector(openHelpManual), keyEquivalent: "?")
        menu.addItem(withTitle: lang.t("启动引导向导…", "Welcome Guide…"), action: #selector(openOnboarding), keyEquivalent: "")
        menu.addItem(withTitle: lang.t("语言 / Language: 切换为 English", "Language / 语言: Switch to 中文"), action: #selector(toggleLanguage), keyEquivalent: "")
        menu.addItem(.separator())
        menu.addItem(withTitle: lang.t("显示/隐藏 HUD (Ctrl+Space)", "Show/Hide HUD (Ctrl+Space)"), action: #selector(toggleHUD), keyEquivalent: "")
        menu.addItem(withTitle: lang.t("本地离线语音口述 (免 Key)…", "On-Device Offline Dictation…"), action: #selector(triggerOfflineDictationMenu), keyEquivalent: "")
        menu.addItem(withTitle: lang.t("打开辅助功能权限设置…", "Open Accessibility Settings…"), action: #selector(openAccessibilityPrefs), keyEquivalent: "")
        menu.addItem(withTitle: lang.t("打开屏幕录制权限设置…", "Open Screen Recording Settings…"), action: #selector(openScreenRecordingPrefs), keyEquivalent: "")
        menu.addItem(withTitle: lang.t("急停并清空标注", "Emergency Stop & Clear"), action: #selector(emergencyStop), keyEquivalent: "")
        menu.addItem(.separator())
        menu.addItem(withTitle: lang.t("退出 linengdive", "Quit linengdive"), action: #selector(quitApp), keyEquivalent: "q")
        menu.items.forEach { $0.target = self }
        statusItem?.menu = menu
    }

    @objc private func toggleLanguage() {
        LanguageStore.shared.toggle()
        ipc.broadcastEvent(RPCEvent(
            method: "app.language_changed",
            params: .object(["language": .string(LanguageStore.shared.current.rawValue)])
        ))
    }

    private func findNodeBinary() -> String? {
        let home = FileManager.default.homeDirectoryForCurrentUser.path(percentEncoded: false)
        let candidates = [
            "\(home)/.local/bin/node",
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "\(home)/.volta/bin/node",
            "\(home)/.nvm/current/bin/node",
            "/usr/bin/node"
        ]
        return candidates.first(where: { FileManager.default.isExecutableFile(atPath: $0) })
    }

    private func launchBundledBrainIfNeeded() {
        if let proc = brainProcess, proc.isRunning { return }
        let fm = FileManager.default
        let bundleDir = Bundle.main.bundleURL.deletingLastPathComponent()
        let resourceBrain: String? = Bundle.main.resourceURL?.appendingPathComponent("brain/src/daemon.ts").path(percentEncoded: false)
        let rawCandidates: [String?] = [
            resourceBrain,
            bundleDir.appendingPathComponent("brain/src/daemon.ts").path(percentEncoded: false),
            URL(fileURLWithPath: fm.currentDirectoryPath).appendingPathComponent("brain/src/daemon.ts").path(percentEncoded: false)
        ]
        let candidates = rawCandidates.compactMap { $0 }
        guard let daemonScript = candidates.first(where: { fm.fileExists(atPath: $0) }) else {
            hud.updateStatus(state: .stopped, text: "未找到 brain/src/daemon.ts")
            return
        }
        guard let nodeBin = findNodeBinary() else {
            hud.updateStatus(state: .stopped, text: "未找到 node 可执行文件")
            return
        }
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: nodeBin)
        proc.arguments = ["--experimental-strip-types", daemonScript]
        let home = fm.homeDirectoryForCurrentUser.path(percentEncoded: false)
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = "\(home)/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:" + (env["PATH"] ?? "")
        proc.environment = env

        let logPath = "/tmp/linengdive-daemon.log"
        fm.createFile(atPath: logPath, contents: nil)
        if let fh = FileHandle(forWritingAtPath: logPath) {
            fh.seekToEndOfFile()
            proc.standardOutput = fh
            proc.standardError = fh
        }
        do {
            try proc.run()
            brainProcess = proc
        } catch {
            hud.updateStatus(state: .stopped, text: "快脑启动失败: \(error.localizedDescription)")
        }
    }

    @objc private func openAdminConsole() {
        launchBundledBrainIfNeeded()
        NSWorkspace.shared.open(adminUrl)
    }

    @objc private func openHelpManual() {
        launchBundledBrainIfNeeded()
        NSWorkspace.shared.open(helpUrl)
    }

    @objc private func openOnboarding() {
        onboarding.show(resetStep: true)
    }

    @objc private func openAccessibilityPrefs() {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
            NSWorkspace.shared.open(url)
        }
    }

    @objc private func openScreenRecordingPrefs() {
        if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
            NSWorkspace.shared.open(url)
        }
    }

    @objc private func toggleHUD() { hud.toggle() }
    @objc private func triggerOfflineDictationMenu() { startOfflineDictation() }

    private func startOfflineDictation() {
        guard !hud.model.dictating else {
            localSpeech.stop()
            hud.model.dictating = false
            return
        }
        hud.model.dictating = true
        let lang = LanguageStore.shared.current
        hud.updateStatus(
            state: .listening,
            text: lang == .zh ? "离线听写中（请直接说出指令）…" : "Listening offline (speak your goal)…"
        )
        Task { @MainActor in
            let res = await localSpeech.listenOnce(timeoutSec: 8, language: lang)
            hud.model.dictating = false
            if res.ok && !res.transcript.isEmpty {
                hud.updateStatus(state: .thinking, text: "离线识别: \(res.transcript)")
                ipc.broadcastEvent(RPCEvent(
                    method: "hud.goal_submitted",
                    params: .object([
                        "goal": .string(res.transcript),
                        "mode": .string(hud.model.mode)
                    ])
                ))
            } else {
                hud.updateStatus(state: .idle, text: lang == .zh ? "离线听写未捕获内容: \(res.detail)" : "Dictation ended: \(res.detail)")
            }
        }
    }

    private func openApplicationByName(_ appName: String) -> Bool {
        let trimmed = appName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, !trimmed.hasPrefix("-") else { return false }
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: "/usr/bin/open")
        proc.arguments = ["-a", trimmed]
        do {
            try proc.run()
            proc.waitUntilExit()
            return proc.terminationStatus == 0
        } catch {
            return false
        }
    }
    @objc private func emergencyStop() { inputController.triggerEmergencyStop(reason: "menu_stop") }
    @objc private func quitApp() { NSApp.terminate(nil) }

    private func encodeToJSONValue<T: Encodable>(_ value: T) -> JSONValue {
        guard let data = try? JSONEncoder().encode(value),
              let decoded = try? JSONDecoder().decode(JSONValue.self, from: data) else {
            return .null
        }
        return decoded
    }

    private func handleRPC(_ req: RPCRequest) async -> RPCResponse {
        do {
            switch req.method {
            case "ping":
                return RPCResponse(id: req.id, result: .object(["ok": .bool(true)]))

            case "permissions.status":
                return RPCResponse(id: req.id, result: encodeToJSONValue(Permissions.status()))

            case "context.get":
                let ctx = axExtractor.extractFrontmostContext()
                return RPCResponse(id: req.id, result: encodeToJSONValue(ctx))

            case "screen.capture":
                let maxDim = req.params?["maxDimension"]?.intValue ?? 1280
                let quality = req.params?["jpegQuality"]?.doubleValue ?? 0.72
                let activeOnly = req.params?["activeWindowOnly"]?.boolValue ?? false
                let frame = try await screenCapture.captureFrame(
                    maxDimension: maxDim,
                    jpegQuality: quality,
                    activeWindowOnly: activeOnly
                )
                return RPCResponse(id: req.id, result: encodeToJSONValue(frame))

            case "privacy.set_blacklist":
                let ids = req.params?["bundleIds"]?.arrayValue?.compactMap { $0.stringValue } ?? []
                screenCapture.setExcludedBundleIds(ids)
                return RPCResponse(id: req.id, result: .object(["ok": .bool(true)]))

            case "input.reset_abort":
                inputController.resetAbort()
                await MainActor.run { hud.updateStatus(state: .idle, text: "linengdive 就绪") }
                return RPCResponse(id: req.id, result: .object(["ok": .bool(true)]))

            case "input.click":
                let x = req.params?["x"]?.doubleValue ?? 0
                let y = req.params?["y"]?.doubleValue ?? 0
                let btn = req.params?["button"]?.stringValue ?? "left"
                let count = req.params?["clickCount"]?.intValue ?? 1
                let calmMs = req.params?["calmMs"]?.intValue ?? 300
                try inputController.click(x: x, y: y, button: btn, clickCount: count, calmMs: calmMs)
                return RPCResponse(id: req.id, result: .object(["ok": .bool(true)]))

            case "confirm.request":
                let intent = req.params?["intent"]?.stringValue ?? "Confirm desktop action"
                let reason = req.params?["reason"]?.stringValue ?? ""
                let timeoutSec = req.params?["timeoutSec"]?.intValue ?? 30
                let approved = await confirmCard.requestConfirmation(intent: intent, reason: reason, timeoutSec: timeoutSec)
                return RPCResponse(id: req.id, result: .object(["approved": .bool(approved)]))

            case "input.type":
                let text = req.params?["text"]?.stringValue ?? ""
                try inputController.typeText(text)
                return RPCResponse(id: req.id, result: .object(["ok": .bool(true)]))

            case "input.scroll":
                let dy = Int32(req.params?["deltaY"]?.intValue ?? 0)
                let dx = Int32(req.params?["deltaX"]?.intValue ?? 0)
                try inputController.scroll(deltaY: dy, deltaX: dx)
                return RPCResponse(id: req.id, result: .object(["ok": .bool(true)]))

            case "input.hotkey":
                let keys = req.params?["keys"]?.arrayValue?.compactMap { $0.stringValue } ?? []
                let ok = try inputController.pressNamedHotkey(keys: keys)
                return RPCResponse(id: req.id, result: .object(["ok": .bool(ok)]))

            case "app.open":
                let appName = req.params?["appName"]?.stringValue ?? ""
                let ok = openApplicationByName(appName)
                return RPCResponse(id: req.id, result: .object(["ok": .bool(ok)]))

            case "ax.perform_action":
                let nodeId = req.params?["targetNodeId"]?.stringValue
                let role = req.params?["targetRole"]?.stringValue
                let title = req.params?["targetLabel"]?.stringValue
                let actionKind = req.params?["actionType"]?.stringValue ?? "click"
                let text = req.params?["text"]?.stringValue
                let ok = axExtractor.performBackgroundAction(
                    nodeId: nodeId,
                    role: role,
                    title: title,
                    actionKind: actionKind,
                    text: text
                )
                return RPCResponse(id: req.id, result: .object(["ok": .bool(ok)]))

            case "speech.listen_once":
                let timeoutSec = req.params?["timeoutSec"]?.intValue ?? 7
                let langStr = req.params?["language"]?.stringValue ?? LanguageStore.shared.current.rawValue
                let lang = AppLanguage(rawValue: langStr) ?? .zh
                let outcome = await localSpeech.listenOnce(timeoutSec: timeoutSec, language: lang)
                return RPCResponse(id: req.id, result: encodeToJSONValue(outcome))

            case "overlay.draw":
                if let p = req.params,
                   let data = try? JSONEncoder().encode(p),
                   let annotation = try? JSONDecoder().decode(OverlayAnnotationDTO.self, from: data) {
                    await MainActor.run { overlay.apply(annotation) }
                }
                return RPCResponse(id: req.id, result: .object(["ok": .bool(true)]))

            case "hud.update":
                let stateStr = req.params?["state"]?.stringValue ?? "idle"
                let text = req.params?["text"]?.stringValue ?? ""
                let cost = req.params?["costUsd"]?.doubleValue
                let st = HUDState(rawValue: stateStr) ?? .idle
                await MainActor.run { hud.updateStatus(state: st, text: text, costUsd: cost) }
                return RPCResponse(id: req.id, result: .object(["ok": .bool(true)]))

            case "app.set_language":
                let raw = req.params?["language"]?.stringValue ?? "zh"
                let next = AppLanguage(rawValue: raw) ?? .zh
                await MainActor.run { LanguageStore.shared.set(next) }
                return RPCResponse(id: req.id, result: .object(["ok": .bool(true), "language": .string(next.rawValue)]))

            case "audio.start":
                try audioPipeline.start()
                await MainActor.run { hud.model.voiceActive = true }
                return RPCResponse(id: req.id, result: .object(["ok": .bool(true)]))

            case "audio.stop":
                audioPipeline.stop()
                await MainActor.run { hud.model.voiceActive = false }
                return RPCResponse(id: req.id, result: .object(["ok": .bool(true)]))

            case "audio.play_pcm24k":
                if let b64 = req.params?["pcm24kBase64"]?.stringValue,
                   let data = Data(base64Encoded: b64) {
                    audioPipeline.playPCM24k(data)
                }
                return RPCResponse(id: req.id, result: .object(["ok": .bool(true)]))

            case "audio.interrupt":
                audioPipeline.interruptPlayback()
                return RPCResponse(id: req.id, result: .object(["ok": .bool(true)]))

            default:
                return RPCResponse(id: req.id, error: RPCError(code: -32601, message: "Unknown method: \(req.method)"))
            }
        } catch {
            return RPCResponse(id: req.id, error: RPCError(code: -32001, message: error.localizedDescription))
        }
    }
}

let app = NSApplication.shared
let delegate = LinengDiveDelegate()
app.delegate = delegate
app.run()
