import Foundation
import AppKit
import ApplicationServices
import CoreGraphics

/// Extracts a compact, noise-filtered macOS Accessibility (AXUIElement) semantic tree
/// for the frontmost application window. Serves as the L1 fast grounding layer.
public final class AXTreeExtractor: @unchecked Sendable {
    public let maxDepth: Int
    public let maxNodes: Int

    public init(maxDepth: Int = 8, maxNodes: Int = 250) {
        self.maxDepth = maxDepth
        self.maxNodes = maxNodes
    }

    public func extractFrontmostContext() -> DesktopContextDTO {
        let frontApp = NSWorkspace.shared.frontmostApplication
        return extractAppContext(
            pid: frontApp?.processIdentifier ?? 0,
            appName: frontApp?.localizedName ?? "Unknown",
            bundleId: frontApp?.bundleIdentifier ?? ""
        )
    }

    public func extractAppContext(pid: Int32, appName: String, bundleId: String) -> DesktopContextDTO {
        let start = CFAbsoluteTimeGetCurrent()
        let mainDisplayBounds = CGDisplayBounds(CGMainDisplayID())
        var windowTitle = ""
        var windowFrame: RectDTO? = nil
        var nodes: [AXNodeDTO] = []
        var counter = 0

        if pid > 0 && AXIsProcessTrusted() {
            let appElement = AXUIElementCreateApplication(pid)
            var targetWindow: AXUIElement? = nil

            var focusedWindowRef: CFTypeRef?
            if AXUIElementCopyAttributeValue(appElement, kAXFocusedWindowAttribute as CFString, &focusedWindowRef) == .success,
               let winObj = focusedWindowRef {
                targetWindow = (winObj as! AXUIElement)
            } else {
                var windowsRef: CFTypeRef?
                if AXUIElementCopyAttributeValue(appElement, kAXWindowsAttribute as CFString, &windowsRef) == .success,
                   let windows = windowsRef as? [AXUIElement],
                   let first = windows.first {
                    targetWindow = first
                }
            }

            if let windowElement = targetWindow {
                windowTitle = copyStringAttribute(windowElement, kAXTitleAttribute as CFString) ?? ""
                if let frame = copyRectAttribute(windowElement) {
                    windowFrame = RectDTO(frame)
                }
                if let root = buildNode(
                    element: windowElement,
                    depth: 0,
                    counter: &counter
                ) {
                    nodes = [root]
                }
            }
        }

        let elapsedMs = (CFAbsoluteTimeGetCurrent() - start) * 1000.0
        return DesktopContextDTO(
            appName: appName,
            bundleId: bundleId,
            pid: pid,
            windowTitle: windowTitle,
            windowFrame: windowFrame,
            displayWidth: Double(mainDisplayBounds.width),
            displayHeight: Double(mainDisplayBounds.height),
            axNodes: nodes,
            nodeCount: counter,
            extractDurationMs: elapsedMs
        )
    }

    private func buildNode(
        element: AXUIElement,
        depth: Int,
        counter: inout Int
    ) -> AXNodeDTO? {
        guard depth <= maxDepth, counter < maxNodes else { return nil }

        let role = copyStringAttribute(element, kAXRoleAttribute as CFString) ?? "AXUnknown"
        let subrole = copyStringAttribute(element, kAXSubroleAttribute as CFString) ?? ""
        let isSecureField = (role == "AXSecureTextField") || (subrole == "AXSecureTextField")
        let title = copyStringAttribute(element, kAXTitleAttribute as CFString)
            ?? copyStringAttribute(element, kAXDescriptionAttribute as CFString)
            ?? ""
        // Freefall-inspired SecureFieldMask: NEVER read values from password/secure text fields
        let value: String? = isSecureField ? nil : copyStringAttribute(element, kAXValueAttribute as CFString)
        let desc = copyStringAttribute(element, kAXHelpAttribute as CFString)
        let enabled = copyBoolAttribute(element, kAXEnabledAttribute as CFString) ?? true
        let focused = copyBoolAttribute(element, kAXFocusedAttribute as CFString) ?? false
        let rect = copyRectAttribute(element) ?? .zero

        // Skip zero-sized invisible containers unless they have children
        var childDTOs: [AXNodeDTO] = []
        if depth < maxDepth && counter < maxNodes {
            var childrenRef: CFTypeRef?
            let err = AXUIElementCopyAttributeValue(
                element,
                kAXChildrenAttribute as CFString,
                &childrenRef
            )
            if err == .success, let rawChildren = childrenRef as? [AXUIElement] {
                for child in rawChildren {
                    if counter >= maxNodes { break }
                    if let childDTO = buildNode(element: child, depth: depth + 1, counter: &counter) {
                        childDTOs.append(childDTO)
                    }
                }
            }
        }

        // Noise filter: prune completely empty non-interactive leaves
        let isInteractive = role.contains("Button")
            || role.contains("TextField")
            || role.contains("TextArea")
            || role.contains("MenuItem")
            || role.contains("Link")
            || role.contains("CheckBox")
            || role.contains("RadioButton")
            || role.contains("PopUpButton")
            || role.contains("ComboBox")
            || role.contains("Tab")
            || role.contains("Slider")

        let hasContent = !title.isEmpty || !(value ?? "").isEmpty || !childDTOs.isEmpty || isInteractive
        guard hasContent else { return nil }

        counter += 1
        let nodeId = "ax_\(counter)"
        return AXNodeDTO(
            id: nodeId,
            role: role,
            title: title,
            value: value,
            description: desc,
            enabled: enabled,
            focused: focused,
            frame: RectDTO(rect),
            children: childDTOs
        )
    }

    private func copyStringAttribute(_ element: AXUIElement, _ attribute: CFString) -> String? {
        var ref: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, attribute, &ref) == .success, let val = ref else {
            return nil
        }
        if let str = val as? String { return str.trimmingCharacters(in: .whitespacesAndNewlines) }
        return nil
    }

    private func copyBoolAttribute(_ element: AXUIElement, _ attribute: CFString) -> Bool? {
        var ref: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, attribute, &ref) == .success, let val = ref else {
            return nil
        }
        return val as? Bool
    }

    private func copyRectAttribute(_ element: AXUIElement) -> CGRect? {
        var posRef: CFTypeRef?
        var sizeRef: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXPositionAttribute as CFString, &posRef) == .success,
              AXUIElementCopyAttributeValue(element, kAXSizeAttribute as CFString, &sizeRef) == .success,
              let posVal = posRef,
              let sizeVal = sizeRef,
              CFGetTypeID(posVal) == AXValueGetTypeID(),
              CFGetTypeID(sizeVal) == AXValueGetTypeID()
        else { return nil }

        var point = CGPoint.zero
        var size = CGSize.zero
        let okPos = AXValueGetValue(posVal as! AXValue, .cgPoint, &point)
        let okSize = AXValueGetValue(sizeVal as! AXValue, .cgSize, &size)
        guard okPos && okSize else { return nil }
        return CGRect(origin: point, size: size)
    }
}
