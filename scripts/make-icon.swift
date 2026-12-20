import Foundation
import AppKit

/// Generates a clean macOS squircle AppIcon.iconset PNG set for linengdive.
let outDir = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "/tmp/AppIcon.iconset"
try? FileManager.default.createDirectory(atPath: outDir, withIntermediateDirectories: true)

let specs: [(String, Int)] = [
    ("icon_16x16.png", 16),
    ("icon_16x16@2x.png", 32),
    ("icon_32x32.png", 32),
    ("icon_32x32@2x.png", 64),
    ("icon_128x128.png", 128),
    ("icon_128x128@2x.png", 256),
    ("icon_256x256.png", 256),
    ("icon_256x256@2x.png", 512),
    ("icon_512x512.png", 512),
    ("icon_512x512@2x.png", 1024),
]

for (name, px) in specs {
    let size = NSSize(width: px, height: px)
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: px,
        pixelsHigh: px,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    )!
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)

    let rect = NSRect(origin: .zero, size: size)
    let inset = CGFloat(px) * 0.06
    let bgRect = rect.insetBy(dx: inset, dy: inset)
    let radius = CGFloat(px) * 0.22
    let path = NSBezierPath(roundedRect: bgRect, xRadius: radius, yRadius: radius)

    let grad = NSGradient(
        starting: NSColor(calibratedRed: 0.08, green: 0.22, blue: 0.62, alpha: 1.0),
        ending: NSColor(calibratedRed: 0.06, green: 0.56, blue: 0.78, alpha: 1.0)
    )!
    grad.draw(in: path, angle: -45)

    // Subtle inner highlight border
    NSColor.white.withAlphaComponent(0.22).setStroke()
    path.lineWidth = max(1, CGFloat(px) * 0.015)
    path.stroke()

    // Crisp "LD" monogram
    let fontSize = CGFloat(px) * 0.42
    let attrs: [NSAttributedString.Key: Any] = [
        .font: NSFont.systemFont(ofSize: fontSize, weight: .heavy),
        .foregroundColor: NSColor.white,
    ]
    let text = NSAttributedString(string: "LD", attributes: attrs)
    let textSize = text.size()
    let textOrigin = NSPoint(
        x: (CGFloat(px) - textSize.width) / 2.0,
        y: (CGFloat(px) - textSize.height) / 2.0
    )
    text.draw(at: textOrigin)

    NSGraphicsContext.restoreGraphicsState()
    if let png = rep.representation(using: .png, properties: [:]) {
        try png.write(to: URL(fileURLWithPath: "\(outDir)/\(name)"))
    }
}
