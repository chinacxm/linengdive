import Foundation
import AppKit
import SwiftUI

/// Fullscreen transparent, click-through overlay window that renders
/// highlight boxes, step badges, arrows, labels, and the agent virtual cursor
/// across all desktop spaces without stealing focus or blocking clicks.
@MainActor
public final class OverlayModel: ObservableObject {
    @Published public var annotations: [OverlayAnnotationDTO] = []
    @Published public var virtualCursor: CGPoint? = nil
    @Published public var cursorLabel: String? = nil
    @Published public var captionText: String? = nil
    @Published public var captionSubtext: String? = nil
    private var captionGeneration: Int = 0

    public init() {}

    public func apply(_ annotation: OverlayAnnotationDTO) {
        if annotation.kind == "clear" {
            annotations.removeAll()
            virtualCursor = nil
            cursorLabel = nil
            captionText = nil
            captionSubtext = nil
            captionGeneration += 1
            return
        }
        if annotation.kind == "cursor", let x = annotation.toX, let y = annotation.toY {
            virtualCursor = CGPoint(x: x, y: y)
            cursorLabel = annotation.label
            return
        }
        if annotation.kind == "caption" {
            let text = (annotation.captionText ?? annotation.label ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            captionGeneration += 1
            if text.isEmpty {
                captionText = nil
                captionSubtext = nil
                return
            }
            captionText = text
            captionSubtext = annotation.captionSubtext
            let currentGen = captionGeneration
            let durationMs = annotation.durationMs ?? 5500
            if durationMs > 0 {
                Task { @MainActor in
                    try? await Task.sleep(nanoseconds: UInt64(durationMs * 1_000_000))
                    if self.captionGeneration == currentGen {
                        self.captionText = nil
                        self.captionSubtext = nil
                    }
                }
            }
            return
        }
        annotations.append(annotation)
        if let duration = annotation.durationMs, duration > 0 {
            let count = annotations.count
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: UInt64(duration * 1_000_000))
                if self.annotations.count >= count {
                    self.annotations.removeFirst(min(1, self.annotations.count))
                }
            }
        }
    }
}

private struct OverlayCanvasView: View {
    @ObservedObject var model: OverlayModel

    var body: some View {
        ZStack(alignment: .topLeading) {
            Color.clear
            ForEach(Array(model.annotations.enumerated()), id: \.offset) { _, item in
                annotationView(item)
            }
            if let pt = model.virtualCursor {
                virtualCursorView(at: pt, label: model.cursorLabel)
            }
            if let caption = model.captionText, !caption.isEmpty {
                VStack {
                    Spacer()
                    captionBarView(text: caption, subtext: model.captionSubtext)
                        .padding(.horizontal, 36)
                        .padding(.bottom, 52)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
        }
        .ignoresSafeArea()
        .animation(.easeOut(duration: 0.18), value: model.captionText)
    }

    @ViewBuilder
    private func annotationView(_ item: OverlayAnnotationDTO) -> some View {
        let color = Color(hex: item.colorHex ?? "#3B82F6")
        if item.kind == "highlight", let r = item.rect {
            ZStack(alignment: .topLeading) {
                RoundedRectangle(cornerRadius: 8)
                    .stroke(color, lineWidth: 3)
                    .background(color.opacity(0.10).cornerRadius(8))
                    .frame(width: r.width, height: r.height)
                    .position(x: r.x + r.width / 2, y: r.y + r.height / 2)

                if let label = item.label, !label.isEmpty {
                    HStack(spacing: 4) {
                        if let step = item.stepNumber {
                            Text("\(step)")
                                .font(.caption2.bold())
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1)
                                .background(Color.white)
                                .foregroundStyle(color)
                                .clipShape(Circle())
                        }
                        Text(label)
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.white)
                    }
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(color)
                    .clipShape(Capsule())
                    .shadow(radius: 4)
                    .position(x: r.x + r.width / 2, y: max(18, r.y - 16))
                }
            }
        } else if item.kind == "arrow",
                  let fx = item.fromX, let fy = item.fromY,
                  let tx = item.toX, let ty = item.toY {
            Path { path in
                path.move(to: CGPoint(x: fx, y: fy))
                path.addLine(to: CGPoint(x: tx, y: ty))
            }
            .stroke(color, style: StrokeStyle(lineWidth: 3, lineCap: .round))
        }
    }

    private func virtualCursorView(at pt: CGPoint, label: String?) -> some View {
        HStack(spacing: 5) {
            Image(systemName: "cursorarrow")
                .font(.system(size: 16, weight: .bold))
                .foregroundStyle(.white)
                .shadow(color: .black.opacity(0.65), radius: 2)
            HStack(spacing: 4) {
                Text("AI")
                    .font(.system(size: 10, weight: .heavy, design: .rounded))
                    .padding(.horizontal, 4)
                    .padding(.vertical, 1)
                    .background(Color.white.opacity(0.22))
                    .clipShape(Capsule())
                if let label, !label.isEmpty {
                    Text(label)
                        .font(.caption2.weight(.semibold))
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background(Color(hex: "#0EA5E9").opacity(0.94))
            .foregroundStyle(.white)
            .clipShape(Capsule())
            .shadow(color: .black.opacity(0.32), radius: 5, y: 2)
        }
        .frame(maxWidth: 260, alignment: .leading)
        .position(x: pt.x + 28, y: pt.y + 12)
        .animation(.easeOut(duration: 0.22), value: pt)
    }

    private func captionBarView(text: String, subtext: String?) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            if let subtext, !subtext.isEmpty {
                Text(subtext)
                    .font(.system(size: 11, weight: .semibold, design: .monospaced))
                    .foregroundStyle(Color.white.opacity(0.72))
                    .lineLimit(1)
            }
            Text(text)
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(.white)
                .lineLimit(3)
                .multilineTextAlignment(.leading)
        }
        .padding(.horizontal, 18)
        .padding(.vertical, 11)
        .frame(maxWidth: 760, alignment: .leading)
        .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .background(Color.black.opacity(0.58), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 14, style: .continuous)
                .strokeBorder(Color.white.opacity(0.18), lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.38), radius: 14, y: 6)
    }
}

@MainActor
public final class OverlayWindowController {
    public let model = OverlayModel()
    private var window: NSWindow?

    public init() {}

    public func ensureShown() {
        if window != nil { return }
        guard let screen = NSScreen.main else { return }
        let panel = NSPanel(
            contentRect: screen.frame,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.ignoresMouseEvents = true
        panel.sharingType = .none
        panel.level = .screenSaver
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        panel.contentView = NSHostingView(rootView: OverlayCanvasView(model: model))
        panel.orderFrontRegardless()
        self.window = panel
    }

    public func apply(_ annotation: OverlayAnnotationDTO) {
        ensureShown()
        model.apply(annotation)
    }

    public func clear() {
        model.apply(OverlayAnnotationDTO(kind: "clear"))
    }
}

extension Color {
    init(hex: String) {
        let cleaned = hex.trimmingCharacters(in: CharacterSet.alphanumerics.inverted)
        var int: UInt64 = 0
        Scanner(string: cleaned).scanHexInt64(&int)
        let r, g, b: Double
        if cleaned.count == 6 {
            r = Double((int >> 16) & 0xFF) / 255.0
            g = Double((int >> 8) & 0xFF) / 255.0
            b = Double(int & 0xFF) / 255.0
        } else {
            r = 0.23; g = 0.51; b = 0.96
        }
        self.init(red: r, green: g, blue: b)
    }
}
