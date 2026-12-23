import Foundation

/// What a good password has; `util/password.ts` in Swift
enum PasswordRules {
    static let minLength = 8

    enum Rule: String, CaseIterable {
        case length, uppercase, lowercase, number, special

        func isMet(by password: String) -> Bool {
            let characters = password.unicodeScalars
            switch self {
            case .length: return password.count >= minLength
            case .uppercase: return characters.contains { ("A"..."Z").contains($0) }
            case .lowercase: return characters.contains { ("a"..."z").contains($0) }
            case .number: return characters.contains { ("0"..."9").contains($0) }
            case .special:
                return characters.contains {
                    !("A"..."Z").contains($0) && !("a"..."z").contains($0) && !("0"..."9").contains($0)
                }
            }
        }
    }

    enum Strength: Int {
        case weak = 1, okay, strong
    }

    static func strength(of password: String) -> Strength {
        let variety = Rule.allCases.filter { $0 != .length && $0.isMet(by: password) }.count
        let length = password.count
        if length < minLength || variety < 2 { return .weak }
        if length >= 14 || (length >= 10 && variety >= 3) || variety == 4 { return .strong }
        return .okay
    }

    static func isValid(_ password: String) -> Bool {
        Rule.allCases.allSatisfy { $0.isMet(by: password) }
    }
}
