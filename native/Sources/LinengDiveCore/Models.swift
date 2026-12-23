import Foundation
import CoreGraphics

// MARK: - Protocol Models (Unix Socket JSON-RPC 2.0)

public struct RPCRequest: Codable, Sendable {
    public let jsonrpc: String
    public let id: String?
    public let method: String
    public let params: JSONValue?

    public init(jsonrpc: String = "2.0", id: String? = nil, method: String, params: JSONValue? = nil) {
        self.jsonrpc = jsonrpc
        self.id = id
        self.method = method
        self.params = params
    }
}

public struct RPCResponse: Codable, Sendable {
    public let jsonrpc: String
    public let id: String?
    public let result: JSONValue?
    public let error: RPCError?

    public init(id: String?, result: JSONValue? = nil, error: RPCError? = nil) {
        self.jsonrpc = "2.0"
        self.id = id
        self.result = result
        self.error = error
    }
}

public struct RPCError: Codable, Sendable {
    public let code: Int
    public let message: String

    public init(code: Int, message: String) {
        self.code = code
        self.message = message
    }
}

public struct RPCEvent: Codable, Sendable {
    public let jsonrpc: String
    public let method: String
    public let params: JSONValue

    public init(method: String, params: JSONValue) {
        self.jsonrpc = "2.0"
        self.method = method
        self.params = params
    }
}

// MARK: - Dynamic JSON Value

public enum JSONValue: Codable, Sendable, Equatable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case object([String: JSONValue])
    case array([JSONValue])
    case null

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let b = try? container.decode(Bool.self) {
            self = .bool(b)
        } else if let n = try? container.decode(Double.self) {
            self = .number(n)
        } else if let s = try? container.decode(String.self) {
            self = .string(s)
        } else if let a = try? container.decode([JSONValue].self) {
            self = .array(a)
        } else if let o = try? container.decode([String: JSONValue].self) {
            self = .object(o)
        } else {
            throw DecodingError.typeMismatch(
                JSONValue.self,
                DecodingError.Context(codingPath: decoder.codingPath, debugDescription: "Unsupported JSON value")
            )
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let s): try container.encode(s)
        case .number(let n): try container.encode(n)
        case .bool(let b): try container.encode(b)
        case .object(let o): try container.encode(o)
        case .array(let a): try container.encode(a)
        case .null: try container.encodeNil()
        }
    }

    public var stringValue: String? {
        if case .string(let s) = self { return s }
        return nil
    }

    public var doubleValue: Double? {
        if case .number(let n) = self { return n }
        return nil
    }

    public var intValue: Int? {
        if case .number(let n) = self { return Int(n) }
        return nil
    }

    public var boolValue: Bool? {
        if case .bool(let b) = self { return b }
        return nil
    }

    public var objectValue: [String: JSONValue]? {
        if case .object(let o) = self { return o }
        return nil
    }

    public var arrayValue: [JSONValue]? {
        if case .array(let a) = self { return a }
        return nil
    }

    public subscript(key: String) -> JSONValue? {
        if case .object(let o) = self { return o[key] }
        return nil
    }
}

// MARK: - Domain Models

public struct RectDTO: Codable, Sendable, Equatable {
    public let x: Double
    public let y: Double
    public let width: Double
    public let height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }

    public init(_ rect: CGRect) {
        self.x = Double(rect.origin.x)
        self.y = Double(rect.origin.y)
        self.width = Double(rect.size.width)
        self.height = Double(rect.size.height)
    }

    public var center: CGPoint {
        CGPoint(x: x + width / 2.0, y: y + height / 2.0)
    }
}

public struct AXNodeDTO: Codable, Sendable, Equatable {
    public let id: String
    public let role: String
    public let title: String
    public let value: String?
    public let description: String?
    public let enabled: Bool
    public let focused: Bool
    public let frame: RectDTO
    public let children: [AXNodeDTO]

    public init(
        id: String,
        role: String,
        title: String,
        value: String? = nil,
        description: String? = nil,
        enabled: Bool = true,
        focused: Bool = false,
        frame: RectDTO,
        children: [AXNodeDTO] = []
    ) {
        self.id = id
        self.role = role
        self.title = title
        self.value = value
        self.description = description
        self.enabled = enabled
        self.focused = focused
        self.frame = frame
        self.children = children
    }
}

public struct DesktopContextDTO: Codable, Sendable {
    public let appName: String
    public let bundleId: String
    public let pid: Int32
    public let windowTitle: String
    public let windowFrame: RectDTO?
    public let displayWidth: Double
    public let displayHeight: Double
    public let axNodes: [AXNodeDTO]
    public let nodeCount: Int
    public let extractDurationMs: Double
}

public struct PermissionStatusDTO: Codable, Sendable {
    public let accessibility: Bool
    public let screenRecording: Bool
    public let microphone: Bool
}

public struct OverlayAnnotationDTO: Codable, Sendable {
    public let kind: String // "highlight" | "arrow" | "badge" | "cursor" | "caption" | "clear"
    public let rect: RectDTO?
    public let fromX: Double?
    public let fromY: Double?
    public let toX: Double?
    public let toY: Double?
    public let label: String?
    public let captionText: String?
    public let captionSubtext: String?
    public let stepNumber: Int?
    public let colorHex: String?
    public let durationMs: Double?

    public init(
        kind: String,
        rect: RectDTO? = nil,
        fromX: Double? = nil,
        fromY: Double? = nil,
        toX: Double? = nil,
        toY: Double? = nil,
        label: String? = nil,
        captionText: String? = nil,
        captionSubtext: String? = nil,
        stepNumber: Int? = nil,
        colorHex: String? = nil,
        durationMs: Double? = nil
    ) {
        self.kind = kind
        self.rect = rect
        self.fromX = fromX
        self.fromY = fromY
        self.toX = toX
        self.toY = toY
        self.label = label
        self.captionText = captionText
        self.captionSubtext = captionSubtext
        self.stepNumber = stepNumber
        self.colorHex = colorHex
        self.durationMs = durationMs
    }
}

public enum HUDState: String, Codable, Sendable {
    case idle
    case listening
    case thinking
    case acting
    case guiding
    case confirming
    case completed
    case error
    case stopped
}
