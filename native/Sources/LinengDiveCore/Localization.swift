import Foundation
import SwiftUI

public enum AppLanguage: String, Codable, Sendable, CaseIterable {
    case zh
    case en

    public var displayLabel: String {
        self == .zh ? "中文" : "English"
    }

    public var toggled: AppLanguage {
        self == .zh ? .en : .zh
    }
}

@MainActor
public final class LanguageStore: ObservableObject {
    public static let shared = LanguageStore()
    public static let storageKey = "linengdive.language"

    @Published public var current: AppLanguage {
        didSet {
            UserDefaults.standard.set(current.rawValue, forKey: Self.storageKey)
            onChanged?(current)
        }
    }

    public var onChanged: ((AppLanguage) -> Void)?

    private init() {
        if let saved = UserDefaults.standard.string(forKey: Self.storageKey),
           let parsed = AppLanguage(rawValue: saved) {
            self.current = parsed
        } else {
            let preferred = Locale.preferredLanguages.first ?? "zh"
            self.current = preferred.lowercased().hasPrefix("zh") ? .zh : .en
        }
    }

    public func set(_ lang: AppLanguage) {
        if current != lang {
            current = lang
        }
    }

    public func toggle() {
        current = current.toggled
    }

    public func t(_ zh: String, _ en: String) -> String {
        current == .zh ? zh : en
    }
}
