import Foundation
import AppKit
import SwiftUI

@MainActor
public final class ConfirmCardModel: ObservableObject {
    @Published public var intent: String = ""
    @Published public var reason: String = ""
    @Published public var remainingSec: Int = 30

    public var onResolve: ((Bool) -> Void)?

    public init() {}
}

private struct ConfirmCardView: View {
    @ObservedObject var model: ConfirmCardModel
    @ObservedObject var lang = LanguageStore.shared

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                Image(systemName: "shield.lefthalf.filled.badge.checkmark")
                    .font(.title3)
                    .foregroundStyle(.orange)
                Text(lang.t("高危桌面操作确认", "Confirm Risky Desktop Action"))
                    .font(.headline)
                Spacer()
                Text("\(model.remainingSec)s")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
            }

            Text(model.intent)
                .font(.subheadline.weight(.semibold))
                .lineLimit(3)

            if !model.reason.isEmpty {
                Text(model.reason)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(3)
            }

            Text(lang.t(
                "仅支持本机物理点击确认；外部 MCP 与合成事件无法自动批准。",
                "Requires local physical click. External MCP callers & synthetic inputs cannot approve."
            ))
            .font(.caption2)
            .foregroundStyle(.secondary)

            HStack {
                Spacer()
                Button(lang.t("取消 (Cancel)", "Cancel")) {
                    model.onResolve?(false)
                }
                .keyboardShortcut(.escape, modifiers: [])

                Button(lang.t("确认执行 (Confirm)", "Confirm")) {
                    model.onResolve?(true)
                }
                .buttonStyle(.borderedProminent)
                .tint(.orange)
            }
        }
        .padding(16)
        .frame(width: 400)
        .background(.ultraThinMaterial)
        .clipShape(RoundedRectangle(cornerRadius: 14))
        .overlay(
            RoundedRectangle(cornerRadius: 14)
                .stroke(Color.orange.opacity(0.6), lineWidth: 1.5)
        )
        .shadow(color: .black.opacity(0.28), radius: 14, y: 6)
    }
}

/// DeskDive-inspired local physical Confirm card:
/// High-risk actions pause until the user physically clicks Confirm on the desktop card.
@MainActor
public final class ConfirmCardController {
    private let model = ConfirmCardModel()
    private var panel: NSPanel?
    private var pendingContinuation: CheckedContinuation<Bool, Never>?
    private var countdownTask: Task<Void, Never>?

    public var verifyPhysicalOrigin: (() -> Bool)?

    public init() {}

    public func requestConfirmation(intent: String, reason: String, timeoutSec: Int = 30) async -> Bool {
        // Reject any prior dangling confirmation as false (fail-closed)
        resolve(approved: false)

        model.intent = intent
        model.reason = reason
        model.remainingSec = max(5, timeoutSec)

        return await withCheckedContinuation { cont in
            self.pendingContinuation = cont
            self.model.onResolve = { [weak self] approved in
                guard let self else { return }
                if approved, let verify = self.verifyPhysicalOrigin, !verify() {
                    // Fail-closed: synthetic or unverified event cannot approve
                    return
                }
                self.resolve(approved: approved)
            }
            self.showPanel()
            self.startCountdown(seconds: max(5, timeoutSec))
        }
    }

    public func cancelPending() {
        resolve(approved: false)
    }

    private func showPanel() {
        let width: CGFloat = 400
        let height: CGFloat = 195
        let screen = NSScreen.main
        let vf = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let originX = vf.midX - width / 2
        let originY = vf.midY - height / 2 + 80

        if let panel {
            panel.setFrame(NSRect(x: originX, y: originY, width: width, height: height), display: true)
            panel.orderFrontRegardless()
            return
        }

        let p = NSPanel(
            contentRect: NSRect(x: originX, y: originY, width: width, height: height),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = false
        p.level = .screenSaver
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        p.contentView = NSHostingView(rootView: ConfirmCardView(model: model))
        p.orderFrontRegardless()
        self.panel = p
    }

    private func startCountdown(seconds: Int) {
        countdownTask?.cancel()
        countdownTask = Task { @MainActor [weak self] in
            guard let self else { return }
            var left = seconds
            while left > 0 && !Task.isCancelled {
                self.model.remainingSec = left
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                left -= 1
            }
            if !Task.isCancelled {
                self.resolve(approved: false)
            }
        }
    }

    private func resolve(approved: Bool) {
        countdownTask?.cancel()
        countdownTask = nil
        panel?.orderOut(nil)
        if let cont = pendingContinuation {
            pendingContinuation = nil
            cont.resume(returning: approved)
        }
    }
}
