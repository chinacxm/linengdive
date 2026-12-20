import Foundation
import CoreGraphics
import AppKit

/// Synthesizes OS input events tagged with a Magic Tag and runs a passive CGEventTap
/// kill-switch that detects physical mouse movement (> threshold) or double-Esc within ~10ms.
public final class InputController: @unchecked Sendable {
    public static let magicTag: Int64 = 0x4752_4156_4449_5645 // "GRAVDIVE"

    private let lock = NSLock()
    private var eventTap: CFMachPort?
    private var runLoopSource: CFRunLoopSource?
    private var lastPhysicalPoint: CGPoint?
    private var lastEscTime: TimeInterval = 0
    private var aborted: Bool = false
    private let physicalMoveThreshold: CGFloat = 15.0

    public var onEmergencyStop: ((String) -> Void)?

    public init() {}

    public func isAborted() -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return aborted
    }

    public func resetAbort() {
        lock.lock()
        aborted = false
        lastPhysicalPoint = nil
        lock.unlock()
    }

    public func triggerEmergencyStop(reason: String) {
        lock.lock()
        let already = aborted
        aborted = true
        lock.unlock()
        if !already {
            onEmergencyStop?(reason)
        }
    }

    /// Starts the passive event tap listener for physical user override.
    @discardableResult
    public func startKillSwitchMonitor() -> Bool {
        guard AXIsProcessTrusted() else { return false }
        if eventTap != nil { return true }

        let mask: CGEventMask =
            (1 << CGEventType.mouseMoved.rawValue) |
            (1 << CGEventType.leftMouseDragged.rawValue) |
            (1 << CGEventType.keyDown.rawValue)

        let selfPtr = Unmanaged.passUnretained(self).toOpaque()
        guard let tap = CGEvent.tapCreate(
            tap: .cgSessionEventTap,
            place: .headInsertEventTap,
            options: .listenOnly,
            eventsOfInterest: mask,
            callback: { _, type, event, userInfo in
                guard let userInfo else { return Unmanaged.passUnretained(event) }
                let controller = Unmanaged<InputController>.fromOpaque(userInfo).takeUnretainedValue()
                controller.handleMonitorEvent(type: type, event: event)
                return Unmanaged.passUnretained(event)
            },
            userInfo: selfPtr
        ) else {
            return false
        }

        eventTap = tap
        let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
        runLoopSource = source
        CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
        CGEvent.tapEnable(tap: tap, enable: true)
        return true
    }

    public func stopKillSwitchMonitor() {
        if let tap = eventTap {
            CGEvent.tapEnable(tap: tap, enable: false)
        }
        if let source = runLoopSource {
            CFRunLoopRemoveSource(CFRunLoopGetMain(), source, .commonModes)
        }
        eventTap = nil
        runLoopSource = nil
    }

    private func handleMonitorEvent(type: CGEventType, event: CGEvent) {
        // Ignore our own synthetic events marked with the Magic Tag
        let tag = event.getIntegerValueField(.eventSourceUserData)
        if tag == Self.magicTag { return }

        if type == .mouseMoved || type == .leftMouseDragged {
            let pt = event.location
            lock.lock()
            let prev = lastPhysicalPoint
            lastPhysicalPoint = pt
            lock.unlock()

            if let prev {
                let dx = pt.x - prev.x
                let dy = pt.y - prev.y
                if hypot(dx, dy) >= physicalMoveThreshold {
                    triggerEmergencyStop(reason: "physical_mouse_override")
                }
            }
        } else if type == .keyDown {
            let keyCode = event.getIntegerValueField(.keyboardEventKeycode)
            if keyCode == 53 { // Escape
                let now = CFAbsoluteTimeGetCurrent()
                lock.lock()
                let delta = now - lastEscTime
                lastEscTime = now
                lock.unlock()
                if delta > 0 && delta < 0.45 {
                    triggerEmergencyStop(reason: "double_escape")
                }
            }
        }
    }

    public func click(x: Double, y: Double, button: String = "left", clickCount: Int = 1) throws {
        try ensureNotAborted()
        let point = CGPoint(x: x, y: y)
        let mouseButton: CGMouseButton = (button == "right") ? .right : .left
        let downType: CGEventType = (button == "right") ? .rightMouseDown : .leftMouseDown
        let upType: CGEventType = (button == "right") ? .rightMouseUp : .leftMouseUp

        for idx in 1...max(1, clickCount) {
            let down = CGEvent(mouseEventSource: nil, mouseType: downType, mouseCursorPosition: point, mouseButton: mouseButton)
            let up = CGEvent(mouseEventSource: nil, mouseType: upType, mouseCursorPosition: point, mouseButton: mouseButton)
            down?.setIntegerValueField(.eventSourceUserData, value: Self.magicTag)
            up?.setIntegerValueField(.eventSourceUserData, value: Self.magicTag)
            down?.setIntegerValueField(.mouseEventClickState, value: Int64(idx))
            up?.setIntegerValueField(.mouseEventClickState, value: Int64(idx))
            down?.post(tap: .cghidEventTap)
            usleep(25_000)
            up?.post(tap: .cghidEventTap)
            if idx < clickCount { usleep(35_000) }
        }
    }

    public func typeText(_ text: String) throws {
        try ensureNotAborted()
        // Use clipboard paste fallback for non-ASCII / CJK text to guarantee accurate IME-independent input
        if text.unicodeScalars.contains(where: { !$0.isASCII }) {
            let pasteboard = NSPasteboard.general
            let previous = pasteboard.string(forType: .string)
            pasteboard.clearContents()
            pasteboard.setString(text, forType: .string)
            try pressHotkey(keyCode: 9, flags: .maskCommand) // Cmd+V
            usleep(80_000)
            if let previous {
                pasteboard.clearContents()
                pasteboard.setString(previous, forType: .string)
            }
            return
        }

        let utf16 = Array(text.utf16)
        guard let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false) else {
            return
        }
        down.setIntegerValueField(.eventSourceUserData, value: Self.magicTag)
        up.setIntegerValueField(.eventSourceUserData, value: Self.magicTag)
        down.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: utf16)
        up.keyboardSetUnicodeString(stringLength: utf16.count, unicodeString: utf16)
        down.post(tap: .cghidEventTap)
        usleep(12_000)
        up.post(tap: .cghidEventTap)
    }

    public func scroll(deltaY: Int32, deltaX: Int32 = 0) throws {
        try ensureNotAborted()
        guard let event = CGEvent(
            scrollWheelEvent2Source: nil,
            units: .pixel,
            wheelCount: 2,
            wheel1: deltaY,
            wheel2: deltaX,
            wheel3: 0
        ) else { return }
        event.setIntegerValueField(.eventSourceUserData, value: Self.magicTag)
        event.post(tap: .cghidEventTap)
    }

    public func pressHotkey(keyCode: CGKeyCode, flags: CGEventFlags) throws {
        try ensureNotAborted()
        guard let down = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: true),
              let up = CGEvent(keyboardEventSource: nil, virtualKey: keyCode, keyDown: false) else {
            return
        }
        down.flags = flags
        up.flags = flags
        down.setIntegerValueField(.eventSourceUserData, value: Self.magicTag)
        up.setIntegerValueField(.eventSourceUserData, value: Self.magicTag)
        down.post(tap: .cghidEventTap)
        usleep(20_000)
        up.post(tap: .cghidEventTap)
    }

    private func ensureNotAborted() throws {
        if isAborted() {
            throw NSError(
                domain: "GravityDive.Input",
                code: 499,
                userInfo: [NSLocalizedDescriptionKey: "Emergency stop active"]
            )
        }
    }
}
