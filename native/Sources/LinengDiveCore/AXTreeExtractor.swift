import Foundation
import AppKit
import ApplicationServices
import CoreGraphics

/// Extracts a compact, noise-filtered macOS Accessibility (AXUIElement) semantic tree
/// for the frontmost application window. Serves as the L1 fast grounding layer.
public final class AXTreeExtractor: @unchecked Sendable {
    public let maxDepth: Int
    public let maxNodes: Int
    private let cacheLock = NSLock()
    private var elementCache: [String: AXUIElement] = [:]
    private var metaCache: [String: (role: String, title: String)] = [:]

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
        var localElements: [String: AXUIElement] = [:]
        var localMeta: [String: (role: String, title: String)] = [:]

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
                    counter: &counter,
                    elements: &localElements,
                    meta: &localMeta
                ) {
                    nodes = [root]
                }
            }
        }

        cacheLock.lock()
        elementCache = localElements
        metaCache = localMeta
        cacheLock.unlock()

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

    /// Background Mode: Performs an AX action (`AXPress` / value assignment) directly on the
    /// target element without moving the user's physical mouse cursor or stealing focus.
    public func performBackgroundAction(
        nodeId: String?,
        role: String?,
        title: String?,
        actionKind: String,
        text: String?
    ) -> Bool {
        guard AXIsProcessTrusted() else { return false }

        func resolveCached() -> AXUIElement? {
            cacheLock.lock()
            defer { cacheLock.unlock() }
            if let nid = nodeId, !nid.isEmpty, let el = elementCache[nid] {
                return el
            }
            if let t = title?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty {
                let lowerT = t.lowercased()
                let lowerR = role?.lowercased()
                for (id, info) in metaCache {
                    let roleOk = (lowerR == nil || lowerR!.isEmpty || info.role.lowercased() == lowerR!)
                    if roleOk && info.title.lowercased() == lowerT, let el = elementCache[id] {
                        return el
                    }
                }
                for (id, info) in metaCache {
                    if info.title.lowercased().contains(lowerT), let el = elementCache[id] {
                        return el
                    }
                }
            }
            return nil
        }

        var target = resolveCached()
        if target == nil {
            _ = extractFrontmostContext()
            target = resolveCached()
        }
        guard let element = target else { return false }

        if actionKind == "type" {
            let roleName = copyStringAttribute(element, kAXRoleAttribute as CFString) ?? ""
            if roleName == "AXSecureTextField" { return false }
            _ = AXUIElementSetAttributeValue(element, kAXFocusedAttribute as CFString, kCFBooleanTrue)
            let val = (text ?? "") as CFString
            return AXUIElementSetAttributeValue(element, kAXValueAttribute as CFString, val) == .success
        }

        // Default: click / press via AXPress -> AXConfirm -> AXPick
        if AXUIElementPerformAction(element, kAXPressAction as CFString) == .success {
            return true
        }
        if AXUIElementPerformAction(element, kAXConfirmAction as CFString) == .success {
            return true
        }
        if AXUIElementPerformAction(element, kAXPickAction as CFString) == .success {
            return true
        }
        return false
    }

    private func buildNode(
        element: AXUIElement,
        depth: Int,
        counter: inout Int,
        elements: inout [String: AXUIElement],
        meta: inout [String: (role: String, title: String)]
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
                    if let childDTO = buildNode(
                        element: child,
                        depth: depth + 1,
                        counter: &counter,
                        elements: &elements,
                        meta: &meta
                    ) {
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
        elements[nodeId] = element
        meta[nodeId] = (role: role, title: title)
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
