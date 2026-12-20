import Foundation
import Testing
@testable import GravityDiveCore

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
