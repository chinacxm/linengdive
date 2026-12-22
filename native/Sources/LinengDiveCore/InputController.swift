import Foundation
import CoreGraphics
import AppKit

/// Synthesizes OS input events tagged with a Magic Tag and runs a passive CGEventTap
/// kill-switch with DeskDive-inspired 300ms Calm pre-click guard, physical origin tracking,
/// and held-input release on emergency stop.
public final class InputController: @unchecked Sendable {
    public static let magicTag: Int64 = 0x4C4E_4449_5645_0001 // "LNDIVE"

    private let lock = NSLock()
    private var eventTap: CFMachPort?
    private var runLoopSource: CFRunLoopSource?
    private var lastPhysicalPoint: CGPoint?
    private var lastPhysicalEventTime: TimeInterval = 0
    private var lastPhysicalClickTime: TimeInterval = 0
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

    public func recordPhysicalPointForTesting(_ pt: CGPoint) {
        lock.lock()
        lastPhysicalPoint = pt
        lastPhysicalEventTime = CFAbsoluteTimeGetCurrent()
        lock.unlock()
    }

    /// Returns true if a non-synthetic physical mouse click occurred within `windowSec`.
    /// When the passive event tap is not running (e.g. headless tests without AX), defaults safely.
    public func hadRecentPhysicalClick(windowSec: TimeInterval = 2.0) -> Bool {
        lock.lock()
        let tapRunning = (eventTap != nil)
        let delta = CFAbsoluteTimeGetCurrent() - lastPhysicalClickTime
        lock.unlock()
        if !tapRunning { return true }
        return delta >= 0 && delta <= windowSec
    }

    public func triggerEmergencyStop(reason: String) {
        lock.lock()
        let already = aborted
        aborted = true
        lock.unlock()
        releaseHeldInputs()
        if !already {
            onEmergencyStop?(reason)
        }
    }

    /// Releases potentially held mouse buttons & modifier keys so mid-drag or hotkey aborts never leave inputs stuck.
    public func releaseHeldInputs() {
        let loc = CGEvent(source: nil)?.location ?? .zero
        let upEvents: [(CGEventType, CGMouseButton)] = [(.leftMouseUp, .left), (.rightMouseUp, .right)]
        for (evType, btn) in upEvents {
            if let ev = CGEvent(mouseEventSource: nil, mouseType: evType, mouseCursorPosition: loc, mouseButton: btn) {
                ev.setIntegerValueField(.eventSourceUserData, value: Self.magicTag)
                ev.post(tap: .cghidEventTap)
            }
        }
        // Clear modifier key-up for Command (55), Shift (56), Option (58), Control (59)
        let modCodes: [CGKeyCode] = [55, 56, 58, 59]
        for code in modCodes {
            if let ev = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false) {
                ev.flags = []
                ev.setIntegerValueField(.eventSourceUserData, value: Self.magicTag)
                ev.post(tap: .cghidEventTap)
            }
        }
    }

    /// DeskDive-inspired Calm pre-click guard:
    /// Observes physical pointer drift for `durationMs` (default 300ms); allows <= 2px jitter
    /// and cancels cleanly if physical pointer moves >= `maxDriftPx` (default 3px).
    public func checkCalmGuard(durationMs: Int = 300, maxDriftPx: CGFloat = 3.0) throws {
        try ensureNotAborted()
        guard durationMs > 0 else { return }

        lock.lock()
        var startPoint = lastPhysicalPoint
        lock.unlock()

        let deadline = CFAbsoluteTimeGetCurrent() + Double(durationMs) / 1000.0
        while CFAbsoluteTimeGetCurrent() < deadline {
            try ensureNotAborted()
            lock.lock()
            let cur = lastPhysicalPoint
            lock.unlock()
            if startPoint == nil, let cp = cur {
                startPoint = cp
            }
            if let sp = startPoint, let cp = cur {
                if hypot(cp.x - sp.x, cp.y - sp.y) >= maxDriftPx {
                    triggerEmergencyStop(reason: "calm_guard_user_moved")
                    throw NSError(
                        domain: "LinengDive.Input",
                        code: 499,
                        userInfo: [NSLocalizedDescriptionKey: "Calm guard cancelled click: user moved pointer >= \(Int(maxDriftPx))px"]
                    )
                }
            }
            usleep(10_000)
        }
        try ensureNotAborted()
    }

    /// Starts the passive event tap listener for physical user override.
    @discardableResult
    public func startKillSwitchMonitor() -> Bool {
        guard AXIsProcessTrusted() else { return false }
        if eventTap != nil { return true }

        let mask: CGEventMask =
            (1 << CGEventType.mouseMoved.rawValue) |
            (1 << CGEventType.leftMouseDown.rawValue) |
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

        let now = CFAbsoluteTimeGetCurrent()
        if type == .leftMouseDown {
            lock.lock()
            lastPhysicalClickTime = now
            lastPhysicalEventTime = now
            lock.unlock()
            return
        }

        if type == .mouseMoved || type == .leftMouseDragged {
            let pt = event.location
            lock.lock()
            let prev = lastPhysicalPoint
            lastPhysicalPoint = pt
            lastPhysicalEventTime = now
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

    public func click(x: Double, y: Double, button: String = "left", clickCount: Int = 1, calmMs: Int = 300) throws {
        try checkCalmGuard(durationMs: calmMs)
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

    public func pressNamedHotkey(keys: [String]) throws -> Bool {
        guard !keys.isEmpty else { return false }
        var flags: CGEventFlags = []
        var mainKey = ""
        for raw in keys {
            let k = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            switch k {
            case "cmd", "command", "meta", "super":
                flags.insert(.maskCommand)
            case "ctrl", "control":
                flags.insert(.maskControl)
            case "shift":
                flags.insert(.maskShift)
            case "alt", "opt", "option":
                flags.insert(.maskAlternate)
            default:
                mainKey = k
            }
        }
        let keyCodeMap: [String: CGKeyCode] = [
            "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9,
            "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "o": 31, "u": 32,
            "[": 33, "i": 34, "p": 35, "return": 36, "enter": 36, "l": 37, "j": 38, "]": 30,
            "k": 40, "n": 45, "m": 46, "tab": 48, "space": 49, "escape": 53, "esc": 53,
            "left": 123, "right": 124, "down": 125, "up": 126
        ]
        guard let code = keyCodeMap[mainKey] else { return false }
        try pressHotkey(keyCode: code, flags: flags)
        return true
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
                domain: "LinengDive.Input",
                code: 499,
                userInfo: [NSLocalizedDescriptionKey: "Emergency stop active"]
            )
        }
    }
}
