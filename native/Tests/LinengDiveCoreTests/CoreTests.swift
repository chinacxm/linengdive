import Foundation
import Testing
@testable import LinengDiveCore

@Test func hudStateCodableParity() throws {
    let states: [HUDState] = [.idle, .listening, .thinking, .acting, .guiding, .confirming, .completed, .error, .stopped]
    for state in states {
        let encoded = try JSONEncoder().encode(state)
        let decoded = try JSONDecoder().decode(HUDState.self, from: encoded)
        #expect(decoded == state)
    }
}

@Test func rectDTOCenterAndJSONRoundTrip() throws {
    let rect = RectDTO(x: 100, y: 200, width: 80, height: 40)
    #expect(rect.center.x == 140)
    #expect(rect.center.y == 220)
    let data = try JSONEncoder().encode(rect)
    let decoded = try JSONDecoder().decode(RectDTO.self, from: data)
    #expect(decoded == rect)
}

@Test func inputControllerEmergencyStopAndReset() {
    let controller = InputController()
    var stopReason: String?
    controller.onEmergencyStop = { reason in stopReason = reason }
    #expect(!controller.isAborted())
    controller.triggerEmergencyStop(reason: "double_escape")
    #expect(controller.isAborted())
    #expect(stopReason == "double_escape")
    controller.resetAbort()
    #expect(!controller.isAborted())
}

@MainActor
@Test func languageStoreToggleAndTranslation() {
    let store = LanguageStore.shared
    store.set(.zh)
    #expect(store.t("演练", "Dry-Run") == "演练")
    store.toggle()
    #expect(store.current == .en)
    #expect(store.t("演练", "Dry-Run") == "Dry-Run")
    store.set(.zh)
}

@Test func desktopClaimSingleWriterLock() {
    let lockPath = "/tmp/linengdive-test-\(UUID().uuidString).lock"
    let first = DesktopClaim(lockPath: lockPath)
    let second = DesktopClaim(lockPath: lockPath)
    #expect(first.acquire() == true)
    #expect(second.acquire() == false)
    first.release()
    #expect(second.acquire() == true)
    second.release()
    try? FileManager.default.removeItem(atPath: lockPath)
}

@Test func calmGuardCancelsOnPointerDrift() {
    let controller = InputController()
    controller.recordPhysicalPointForTesting(CGPoint(x: 100, y: 100))

    // 1. Sub-threshold jitter (<= 2px) should pass without cancelling
    controller.recordPhysicalPointForTesting(CGPoint(x: 102, y: 100))
    var smallJitterCancelled = false
    do {
        try controller.checkCalmGuard(durationMs: 30, maxDriftPx: 3.0)
    } catch {
        smallJitterCancelled = true
    }
    #expect(smallJitterCancelled == false)
    #expect(controller.isAborted() == false)

    // 2. User moving mouse >= 3px while Calm guard runs must cancel deterministically
    controller.recordPhysicalPointForTesting(CGPoint(x: 100, y: 100))
    Thread.detachNewThread {
        usleep(25_000)
        controller.recordPhysicalPointForTesting(CGPoint(x: 104, y: 100))
    }
    var cancelled = false
    do {
        try controller.checkCalmGuard(durationMs: 500, maxDriftPx: 3.0)
    } catch {
        cancelled = true
    }
    #expect(cancelled == true)
    #expect(controller.isAborted() == true)
}

@MainActor
@Test func localSpeechOutcomeCodableAndHUDBackgroundMode() throws {
    let outcome = LocalSpeechOutcome(ok: true, transcript: "打开暗黑模式", onDevice: true, detail: "Completed (final)")
    let encoded = try JSONEncoder().encode(outcome)
    let decoded = try JSONDecoder().decode(LocalSpeechOutcome.self, from: encoded)
    #expect(decoded.ok == true)
    #expect(decoded.transcript == "打开暗黑模式")
    #expect(decoded.onDevice == true)

    let model = HUDModel()
    model.mode = "background"
    model.dictating = true
    #expect(model.mode == "background")
    #expect(model.dictating == true)
}

@MainActor
@Test func overlayModelVirtualCursorAndCaptionBar() throws {
    let model = OverlayModel()
    let cursorDTO = OverlayAnnotationDTO(kind: "cursor", toX: 320, toY: 240, label: "Save")
    let cursorData = try JSONEncoder().encode(cursorDTO)
    let decodedCursor = try JSONDecoder().decode(OverlayAnnotationDTO.self, from: cursorData)
    model.apply(decodedCursor)
    #expect(model.virtualCursor == CGPoint(x: 320, y: 240))
    #expect(model.cursorLabel == "Save")

    let captionDTO = OverlayAnnotationDTO(
        kind: "caption",
        captionText: "已为你定位保存按钮",
        captionSubtext: "LIVE · OPENAI REALTIME",
        durationMs: 0
    )
    let captionData = try JSONEncoder().encode(captionDTO)
    let decodedCaption = try JSONDecoder().decode(OverlayAnnotationDTO.self, from: captionData)
    model.apply(decodedCaption)
    #expect(model.captionText == "已为你定位保存按钮")
    #expect(model.captionSubtext == "LIVE · OPENAI REALTIME")

    model.apply(OverlayAnnotationDTO(kind: "clear"))
    #expect(model.virtualCursor == nil)
    #expect(model.captionText == nil)
}
