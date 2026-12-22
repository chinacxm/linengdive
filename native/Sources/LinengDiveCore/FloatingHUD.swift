import Foundation
import AppKit
import SwiftUI

@MainActor
public final class HUDModel: ObservableObject {
    @Published public var state: HUDState = .idle
    @Published public var statusText: String = "linengdive 就绪 (Ctrl+Space)"
    @Published public var expanded: Bool = false
    @Published public var inputText: String = ""
    @Published public var mode: String = "dry-run" // "dry-run" | "guide" | "background" | "act" | "antigravity"
    @Published public var voiceActive: Bool = false
    @Published public var dictating: Bool = false
    @Published public var estimatedCostUsd: Double = 0.0

    public var onSubmitGoal: ((String, String) -> Void)?
    public var onStop: (() -> Void)?
    public var onOpenAdmin: (() -> Void)?
    public var onToggleVoice: ((Bool) -> Void)?
    public var onDictateOnce: (() -> Void)?

    public init() {}
}

private struct FloatingHUDView: View {
    @ObservedObject var model: HUDModel
    @ObservedObject var lang = LanguageStore.shared

    var statusColor: Color {
        switch model.state {
        case .idle: return .gray
        case .listening: return .green
        case .thinking: return .orange
        case .acting: return .blue
        case .guiding: return .purple
        case .confirming: return .yellow
        case .completed: return .green
        case .error: return .red
        case .stopped: return .red
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                Circle()
                    .fill(statusColor)
                    .frame(width: 10, height: 10)
                Text(model.statusText)
                    .font(.system(size: 13, weight: .medium))
                    .lineLimit(1)
                Spacer()
                if model.estimatedCostUsd > 0 {
                    Text(String(format: "$%.4f", model.estimatedCostUsd))
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
                Button(action: { model.onDictateOnce?() }) {
                    Image(systemName: model.dictating ? "waveform.circle.fill" : "waveform.circle")
                        .font(.caption)
                        .foregroundStyle(model.dictating ? .orange : .secondary)
                }
                .buttonStyle(.borderless)
                .help(lang.t("本地离线语音口述（免 API Key，音频不出网）", "On-Device Offline Dictation (Zero API Key)"))
                Button(action: {
                    model.voiceActive.toggle()
                    model.onToggleVoice?(model.voiceActive)
                }) {
                    Image(systemName: model.voiceActive ? "mic.fill" : "mic.slash")
                        .font(.caption)
                        .foregroundStyle(model.voiceActive ? .green : .secondary)
                }
                .buttonStyle(.borderless)
                .help(lang.t("开启/关闭 Live 实时语音", "Toggle Live Voice"))
                Button(action: { model.onOpenAdmin?() }) {
                    Image(systemName: "gearshape")
                        .font(.caption)
                }
                .buttonStyle(.borderless)
                .help(lang.t("打开后台配置页面 (http://127.0.0.1:38420)", "Open Admin Console (http://127.0.0.1:38420)"))
                Button(action: { model.expanded.toggle() }) {
                    Image(systemName: model.expanded ? "chevron.up" : "chevron.down")
                        .font(.caption)
                }
                .buttonStyle(.borderless)
                Button(action: { model.onStop?() }) {
                    Text("Stop")
                        .font(.caption.bold())
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Color.red.opacity(0.88))
                        .foregroundStyle(.white)
                        .clipShape(Capsule())
                }
                .buttonStyle(.borderless)
            }

            if model.expanded {
                Divider()
                HStack(spacing: 8) {
                    Picker("", selection: $model.mode) {
                        Text(lang.t("演练", "Dry")).tag("dry-run")
                        Text(lang.t("指导", "Guide")).tag("guide")
                        Text(lang.t("后台", "Bg")).tag("background")
                        Text(lang.t("执行", "Act")).tag("act")
                        Text("AGY").tag("antigravity")
                    }
                    .pickerStyle(.segmented)
                    .frame(width: 295)

                    TextField(lang.t("输入指令或提问…", "Type a goal or question…"), text: $model.inputText)
                        .textFieldStyle(.roundedBorder)
                        .onSubmit { submit() }

                    Button(lang.t("发送", "Send"), action: submit)
                        .buttonStyle(.borderedProminent)
                        .controlSize(.small)
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .background(.ultraThinMaterial)
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay(
            RoundedRectangle(cornerRadius: 16)
                .stroke(Color.primary.opacity(0.14), lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.22), radius: 12, y: 4)
        .padding(8)
    }

    private func submit() {
        let text = model.inputText.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        model.inputText = ""
        model.onSubmitGoal?(text, model.mode)
    }
}

/// Non-activating top-center capsule HUD modeled after ChatGPT Skydive's lightweight panel.
@MainActor
public final class FloatingHUDController {
    public let model = HUDModel()
    private var panel: NSPanel?

    public init() {}

    public func show() {
        if let panel {
            panel.orderFrontRegardless()
            return
        }
        let width: CGFloat = 610
        let height: CGFloat = 112
        let screen = NSScreen.main
        let screenFrame = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        // Clear MacBook Pro/Air camera notch via NSScreen.safeAreaInsets
        let notchInset = screen?.safeAreaInsets.top ?? 0
        let originX = screenFrame.midX - width / 2
        let originY = screenFrame.maxY - height - max(12, notchInset + 8)

        let p = NSPanel(
            contentRect: NSRect(x: originX, y: originY, width: width, height: height),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = false
        p.level = .floating
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        p.isMovableByWindowBackground = true
        p.contentView = NSHostingView(rootView: FloatingHUDView(model: model))
        p.orderFrontRegardless()
        self.panel = p
    }

    public func toggle() {
        guard let panel else {
            show()
            return
        }
        if panel.isVisible {
            panel.orderOut(nil)
        } else {
            panel.orderFrontRegardless()
        }
    }

    public func updateStatus(state: HUDState, text: String, costUsd: Double? = nil) {
        model.state = state
        model.statusText = text
        if let costUsd { model.estimatedCostUsd = costUsd }
    }
}
