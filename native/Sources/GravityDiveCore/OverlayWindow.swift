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

    public init() {}

    public func apply(_ annotation: OverlayAnnotationDTO) {
        if annotation.kind == "clear" {
            annotations.removeAll()
            virtualCursor = nil
            cursorLabel = nil
            return
        }
        if annotation.kind == "cursor", let x = annotation.toX, let y = annotation.toY {
            virtualCursor = CGPoint(x: x, y: y)
            cursorLabel = annotation.label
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
        }
        .ignoresSafeArea()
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
        HStack(spacing: 6) {
            Image(systemName: "cursorarrow.rays")
                .font(.system(size: 18, weight: .bold))
                .foregroundStyle(.white)
                .shadow(color: .black.opacity(0.5), radius: 3)
            if let label, !label.isEmpty {
                Text(label)
                    .font(.caption2.weight(.semibold))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(Color.blue.opacity(0.92))
                    .foregroundStyle(.white)
                    .clipShape(Capsule())
            }
        }
        .position(x: pt.x + 12, y: pt.y + 8)
        .animation(.easeOut(duration: 0.14), value: pt)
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
        model.apply(OverlayAnnotationDTO(
            kind: "clear", rect: nil, fromX: nil, fromY: nil, toX: nil, toY: nil,
            label: nil, stepNumber: nil, colorHex: nil, durationMs: nil
        ))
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
