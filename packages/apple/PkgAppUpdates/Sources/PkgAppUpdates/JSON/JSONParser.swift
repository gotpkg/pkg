import Foundation

/// A strict RFC 8259 parser that also rejects duplicate member names, which `JSONSerialization` and `JSONDecoder`
/// silently resolve.
struct JSONParser {
    struct Failure: Error {}

    private static let maximumDepth = 32

    private let bytes: [UInt8]
    private var index = 0

    static func parse(_ data: Data) throws(Failure) -> JSONValue {
        var parser = JSONParser(bytes: Array(data))
        let value = try parser.parseValue(depth: 0)
        parser.skipWhitespace()
        guard parser.index == parser.bytes.count else { throw Failure() }
        return value
    }

    private init(bytes: [UInt8]) {
        self.bytes = bytes
    }

    private mutating func parseValue(depth: Int) throws(Failure) -> JSONValue {
        guard depth < Self.maximumDepth else { throw Failure() }
        skipWhitespace()
        switch peek() {
        case UInt8(ascii: "{"): return try parseObject(depth: depth)
        case UInt8(ascii: "["): return try parseArray(depth: depth)
        case UInt8(ascii: "\""): return .string(try parseString())
        case UInt8(ascii: "t"):
            try consumeLiteral("true")
            return .bool(true)
        case UInt8(ascii: "f"):
            try consumeLiteral("false")
            return .bool(false)
        case UInt8(ascii: "n"):
            try consumeLiteral("null")
            return .null
        default: return .number(try parseNumber())
        }
    }

    private mutating func parseObject(depth: Int) throws(Failure) -> JSONValue {
        index += 1
        var members: [String: JSONValue] = [:]
        skipWhitespace()
        if peek() == UInt8(ascii: "}") {
            index += 1
            return .object(members)
        }
        while true {
            skipWhitespace()
            guard peek() == UInt8(ascii: "\"") else { throw Failure() }
            let name = try parseString()
            skipWhitespace()
            try consume(UInt8(ascii: ":"))
            guard members.updateValue(try parseValue(depth: depth + 1), forKey: name) == nil else {
                throw Failure()
            }
            skipWhitespace()
            if peek() == UInt8(ascii: "}") {
                index += 1
                return .object(members)
            }
            try consume(UInt8(ascii: ","))
        }
    }

    private mutating func parseArray(depth: Int) throws(Failure) -> JSONValue {
        index += 1
        var elements: [JSONValue] = []
        skipWhitespace()
        if peek() == UInt8(ascii: "]") {
            index += 1
            return .array(elements)
        }
        while true {
            elements.append(try parseValue(depth: depth + 1))
            skipWhitespace()
            if peek() == UInt8(ascii: "]") {
                index += 1
                return .array(elements)
            }
            try consume(UInt8(ascii: ","))
        }
    }

    private mutating func parseString() throws(Failure) -> String {
        index += 1
        var utf8: [UInt8] = []
        while let byte = peek() {
            index += 1
            switch byte {
            case UInt8(ascii: "\""):
                guard let string = String(bytes: utf8, encoding: .utf8) else { throw Failure() }
                return string
            case UInt8(ascii: "\\"):
                utf8.append(contentsOf: try parseEscape())
            case 0x00..<0x20:
                throw Failure()
            default:
                utf8.append(byte)
            }
        }
        throw Failure()
    }

    private mutating func parseEscape() throws(Failure) -> [UInt8] {
        guard let byte = peek() else { throw Failure() }
        index += 1
        switch byte {
        case UInt8(ascii: "\""), UInt8(ascii: "\\"), UInt8(ascii: "/"): return [byte]
        case UInt8(ascii: "b"): return [0x08]
        case UInt8(ascii: "f"): return [0x0C]
        case UInt8(ascii: "n"): return [0x0A]
        case UInt8(ascii: "r"): return [0x0D]
        case UInt8(ascii: "t"): return [0x09]
        case UInt8(ascii: "u"): return Array(String(try parseUnicodeScalar()).utf8)
        default: throw Failure()
        }
    }

    private mutating func parseUnicodeScalar() throws(Failure) -> Character {
        let unit = try parseHexUnit()
        if (0xD800...0xDBFF).contains(unit) {
            try consume(UInt8(ascii: "\\"))
            try consume(UInt8(ascii: "u"))
            let low = try parseHexUnit()
            guard (0xDC00...0xDFFF).contains(low),
                let scalar = Unicode.Scalar(0x10000 + ((unit - 0xD800) << 10) + (low - 0xDC00))
            else {
                throw Failure()
            }
            return Character(scalar)
        }
        guard let scalar = Unicode.Scalar(unit) else { throw Failure() }
        return Character(scalar)
    }

    private mutating func parseHexUnit() throws(Failure) -> UInt32 {
        guard index + 4 <= bytes.count,
            let text = String(bytes: bytes[index..<index + 4], encoding: .ascii),
            text.allSatisfy(\.isHexDigit),
            let unit = UInt32(text, radix: 16)
        else {
            throw Failure()
        }
        index += 4
        return unit
    }

    private mutating func parseNumber() throws(Failure) -> String {
        let start = index
        if peek() == UInt8(ascii: "-") { index += 1 }
        if peek() == UInt8(ascii: "0") {
            index += 1
        } else {
            try consumeDigits()
        }
        if peek() == UInt8(ascii: ".") {
            index += 1
            try consumeDigits()
        }
        if peek() == UInt8(ascii: "e") || peek() == UInt8(ascii: "E") {
            index += 1
            if peek() == UInt8(ascii: "+") || peek() == UInt8(ascii: "-") { index += 1 }
            try consumeDigits()
        }
        guard let lexeme = String(bytes: bytes[start..<index], encoding: .ascii) else {
            throw Failure()
        }
        return lexeme
    }

    private mutating func consumeDigits() throws(Failure) {
        let start = index
        while let byte = peek(), (UInt8(ascii: "0")...UInt8(ascii: "9")).contains(byte) {
            index += 1
        }
        guard index > start else { throw Failure() }
    }

    private mutating func consumeLiteral(_ literal: String) throws(Failure) {
        for byte in literal.utf8 {
            try consume(byte)
        }
    }

    private mutating func consume(_ expected: UInt8) throws(Failure) {
        guard peek() == expected else { throw Failure() }
        index += 1
    }

    private mutating func skipWhitespace() {
        while let byte = peek(), byte == 0x20 || byte == 0x09 || byte == 0x0A || byte == 0x0D {
            index += 1
        }
    }

    private func peek() -> UInt8? {
        index < bytes.count ? bytes[index] : nil
    }
}
