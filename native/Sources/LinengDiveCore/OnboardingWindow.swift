import Foundation
import AppKit
import SwiftUI

@MainActor
public final class OnboardingModel: ObservableObject {
    @Published public var step: Int = 0
    @Published public var perms: PermissionStatusDTO = Permissions.status()
    @Published public var dontShowAgain: Bool = UserDefaults.standard.bool(forKey: OnboardingWindowController.dismissedKey)

    public var onOpenAdmin: (() -> Void)?
    public var onOpenHelp: (() -> Void)?
    public var onOpenAccessibilityPrefs: (() -> Void)?
    public var onOpenScreenRecordingPrefs: (() -> Void)?
    public var onRequestMicrophone: (() -> Void)?
    public var onFinish: (() -> Void)?

    public init() {}

    public func refreshPermissions() {
        perms = Permissions.status()
    }
}

private struct OnboardingView: View {
    @ObservedObject var model: OnboardingModel
    @ObservedObject var lang = LanguageStore.shared

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text(lang.t("欢迎使用 linengdive", "Welcome to linengdive"))
                        .font(.title2.bold())
                    Text(lang.t(
                        "Antigravity 双脑实时桌面操控 · 演练 / 指导 / 执行 / 会员直连",
                        "Dual-Brain Real-Time Desktop Agent · Dry-Run / Guide / Act / Subscription CLI"
                    ))
                    .font(.caption)
                    .foregroundStyle(.secondary)
                }
                Spacer()
                Button(lang.current == .zh ? "EN" : "中文") {
                    lang.toggle()
                }
                .controlSize(.small)
                Text(lang.t("步骤 \(model.step + 1) / 4", "Step \(model.step + 1) / 4"))
                    .font(.caption.monospacedDigit().weight(.semibold))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 4)
                    .background(Color.accentColor.opacity(0.14))
                    .foregroundStyle(Color.accentColor)
                    .clipShape(Capsule())
            }

            Divider()

            Group {
                if model.step == 0 {
                    stepWelcome
                } else if model.step == 1 {
                    stepPermissions
                } else if model.step == 2 {
                    stepProvider
                } else {
                    stepReady
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)

            Divider()

            HStack {
                Toggle(lang.t("下次启动不再自动弹出", "Don't show again on launch"), isOn: $model.dontShowAgain)
                    .toggleStyle(.checkbox)
                    .font(.caption)
                    .onChange(of: model.dontShowAgain) { _, newVal in
                        UserDefaults.standard.set(newVal, forKey: OnboardingWindowController.dismissedKey)
                    }

                Spacer()

                if model.step > 0 {
                    Button(lang.t("上一步", "Back")) { model.step -= 1 }
                }
                if model.step < 3 {
                    Button(lang.t("下一步", "Next")) {
                        model.step += 1
                        if model.step == 1 { model.refreshPermissions() }
                    }
                    .buttonStyle(.borderedProminent)
                } else {
                    Button(lang.t("开始使用", "Get Started")) {
                        model.onFinish?()
                    }
                    .buttonStyle(.borderedProminent)
                }
            }
        }
        .padding(20)
        .frame(width: 580, height: 400)
    }

    private var stepWelcome: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(lang.t("4 种核心工作模式，随时切换：", "4 Core Modes — Switch Anytime:"))
                .font(.headline)
            bullet(
                lang.t("演练 (Dry-Run)", "Dry-Run"),
                lang.t("默认模式。完整规划并在屏幕上高亮预演，绝不真实点击，零风险上手。",
                       "Default mode. Plans and highlights targets on screen with zero physical clicks.")
            )
            bullet(
                lang.t("指导 (Guide)", "Guide"),
                lang.t("透明画布画框与步骤标签，像副驾驶一样教你点哪里。",
                       "Draws click-through highlights and step badges to coach you through unfamiliar apps.")
            )
            bullet(
                lang.t("执行 (Act)", "Act"),
                lang.t("AX 语义树优先 + L2 视觉自愈；高危操作（删除/发送/支付/密码）强制确认。",
                       "AX semantic tree first + L2 visual self-healing; gates delete/send/pay/password actions.")
            )
            bullet(
                lang.t("AGY 协同", "AGY Handoff"),
                lang.t("遇到代码、终端、多文件任务自动转交 Antigravity 原生工具处理。",
                       "Routes coding, shell, and multi-file engineering work straight to Antigravity.")
            )
            Text(lang.t(
                "安全急停：任意时刻晃动物理鼠标、连按两次 Esc，或点顶部 Stop 按钮即可立即中止。",
                "Emergency Stop: Move your physical mouse, press Esc twice, or click Stop anytime."
            ))
            .font(.caption)
            .foregroundStyle(.secondary)
            .padding(.top, 4)
        }
    }

    private var stepPermissions: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text(lang.t("检查 macOS 系统权限", "Check macOS Permissions"))
                    .font(.headline)
                Spacer()
                Button(lang.t("刷新状态", "Refresh")) { model.refreshPermissions() }
                    .controlSize(.small)
            }
            Text(lang.t(
                "linengdive 需要以下系统权限（1Password / 钥匙串默认在系统层物理屏蔽）：",
                "linengdive needs these macOS permissions (1Password & Keychain are excluded at OS level):"
            ))
            .font(.caption)
            .foregroundStyle(.secondary)

            permRow(
                title: lang.t("辅助功能 (Accessibility)", "Accessibility"),
                desc: lang.t("读取窗口控件树、键鼠操作与物理急停监听", "Read UI tree, synthesize input, and physical kill-switch"),
                granted: model.perms.accessibility,
                actionTitle: lang.t("去授权", "Open Settings"),
                action: { model.onOpenAccessibilityPrefs?() }
            )
            permRow(
                title: lang.t("屏幕录制 (Screen Recording)", "Screen Recording"),
                desc: lang.t("自绘应用 L2 视觉定位与隐私窗口黑名单过滤", "On-demand L2 visual grounding with privacy window exclusion"),
                granted: model.perms.screenRecording,
                actionTitle: lang.t("去授权", "Open Settings"),
                action: { model.onOpenScreenRecordingPrefs?() }
            )
            permRow(
                title: lang.t("麦克风 (Microphone)", "Microphone"),
                desc: lang.t("Live 实时语音对话（静默时不推流）", "Live voice control (VAD-gated, zero idle streaming)"),
                granted: model.perms.microphone,
                actionTitle: lang.t("申请权限", "Request"),
                action: { model.onRequestMicrophone?() }
            )
        }
    }

    private var stepProvider: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(lang.t("选择会员模式或 API Key（免填 Key 也能用）", "Choose Subscription CLI or API Key"))
                .font(.headline)
            bullet(
                lang.t("会员订阅直连", "Subscription CLI Modes"),
                lang.t("自动复用本机已登录的 Codex (ChatGPT)、Gemini、Antigravity 或 Claude 官方 CLI，免额外 API 费。",
                       "Uses your logged-in Codex (ChatGPT), Gemini, Antigravity, or Claude CLI — no API key needed.")
            )
            bullet(
                lang.t("API Key / 本地模型", "API Key / Local Models"),
                lang.t("支持原生 Anthropic Claude API、Google Gemini API、OpenAI 兼容接口（OpenRouter / DeepSeek / 本地 Ollama），密钥存入 macOS Keychain。",
                       "Supports native Anthropic Claude API, Google Gemini API, and OpenAI-compatible endpoints (OpenRouter / DeepSeek / Ollama) with macOS Keychain storage.")
            )
            bullet(
                lang.t("Demo 离线演练", "Offline Demo Mode"),
                lang.t("无需 Key、无需联网，直接体验悬浮 HUD 与屏幕高亮。",
                       "Zero key, zero network — test HUD and screen highlights right away.")
            )

            HStack(spacing: 10) {
                Button(lang.t("打开后台配置页面 (127.0.0.1:38420)", "Open Admin Console (127.0.0.1:38420)")) {
                    model.onOpenAdmin?()
                }
                .buttonStyle(.borderedProminent)
            }
            .padding(.top, 8)
        }
    }

    private var stepReady: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(lang.t("一切就绪！", "All Set!"))
                .font(.headline)
            bullet(
                lang.t("全局快捷键", "Global Shortcut"),
                lang.t("任意界面按下 Control + Space 显示或隐藏顶部悬浮胶囊 HUD。",
                       "Press Control + Space anywhere to toggle the floating HUD capsule.")
            )
            bullet(
                lang.t("顶部菜单栏 (LD)", "Menu Bar (LD)"),
                lang.t("随时点击菜单栏切换中英文、打开后台配置、查看帮助手册或重开本向导。",
                       "Switch 中文/English, open Admin Console, Help Manual, or reopen this wizard anytime.")
            )
            bullet(
                lang.t("双语帮助手册", "Bilingual Help Manual"),
                lang.t("随时查看中英文完整说明、快捷键清单与排障指南。",
                       "Browse the full bilingual manual, shortcuts, and troubleshooting tips.")
            )

            HStack(spacing: 10) {
                Button(lang.t("打开使用帮助手册", "Open Help Manual")) { model.onOpenHelp?() }
                    .buttonStyle(.borderedProminent)
                Button(lang.t("打开后台配置页面", "Open Admin Console")) { model.onOpenAdmin?() }
            }
            .padding(.top, 8)
        }
    }

    private func bullet(_ title: String, _ desc: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Text("•").bold().foregroundStyle(Color.accentColor)
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.subheadline.weight(.semibold))
                Text(desc).font(.caption).foregroundStyle(.secondary)
            }
        }
    }

    private func permRow(
        title: String,
        desc: String,
        granted: Bool,
        actionTitle: String,
        action: @escaping () -> Void
    ) -> some View {
        HStack {
            Image(systemName: granted ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                .foregroundStyle(granted ? .green : .orange)
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.subheadline.weight(.semibold))
                Text(desc).font(.caption2).foregroundStyle(.secondary)
            }
            Spacer()
            if granted {
                Text(lang.t("已授权", "Granted"))
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.green)
            } else {
                Button(actionTitle, action: action)
                    .controlSize(.small)
            }
        }
        .padding(8)
        .background(Color.primary.opacity(0.04))
        .clipShape(RoundedRectangle(cornerRadius: 8))
    }
}

@MainActor
public final class OnboardingWindowController {
    public static let dismissedKey = "linengdive.onboarding.dismissed"
    public let model = OnboardingModel()
    private var window: NSWindow?

    public init() {}

    public func shouldShowOnLaunch() -> Bool {
        return !UserDefaults.standard.bool(forKey: Self.dismissedKey)
    }

    public func show(resetStep: Bool = false) {
        if resetStep { model.step = 0 }
        model.refreshPermissions()
        let title = LanguageStore.shared.t("linengdive 帮助引导", "linengdive Welcome Guide")
        if let window {
            window.title = title
            window.makeKeyAndOrderFront(nil)
            NSApp.activate(ignoringOtherApps: true)
            return
        }
        let win = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 580, height: 400),
            styleMask: [.titled, .closable, .miniaturizable],
            backing: .buffered,
            defer: false
        )
        win.title = title
        win.center()
        win.isReleasedWhenClosed = false
        win.contentView = NSHostingView(rootView: OnboardingView(model: model))
        win.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        self.window = win
    }

    public func close() {
        window?.orderOut(nil)
    }
}
