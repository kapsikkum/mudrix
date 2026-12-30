import XCTest
import MudrixCore
@testable import Mudrix

final class VerificationComparisonTests: XCTestCase {
    private let emoji = VerificationEmoji(symbol: "🐶", description: "Dog")

    func testEmojisAreUsedWhenPresent() {
        if case .emojis(let emojis) = verificationComparison(emojis: [emoji], decimals: [1000, 2000, 3000]) {
            XCTAssertEqual(emojis, [emoji])
        } else {
            XCTFail("expected emojis")
        }
        XCTAssertTrue(canConfirmVerification(emojis: [emoji], decimals: [1, 2, 3]))
    }

    func testNumbersNeedThreeValuesInRange() {
        if case .numbers(let numbers) = verificationComparison(emojis: [], decimals: [1234, 5678, 9012]) {
            XCTAssertEqual(numbers, [1234, 5678, 9012])
        } else {
            XCTFail("expected numbers")
        }
        XCTAssertTrue(canConfirmVerification(emojis: [], decimals: [1234, 5678, 9012]))
        XCTAssertFalse(canConfirmVerification(emojis: [], decimals: [1, 2, 3]))
        XCTAssertFalse(canConfirmVerification(emojis: [], decimals: [1234, 5678]))
        XCTAssertFalse(canConfirmVerification(emojis: [], decimals: [999, 1234, 5678]))
        XCTAssertFalse(canConfirmVerification(emojis: [], decimals: [1234, 5678, 9192]))
    }

    func testNothingToCompareCannotBeConfirmed() {
        if case .none = verificationComparison(emojis: [], decimals: []) {
            // Expected
        } else {
            XCTFail("expected nothing to compare")
        }
        XCTAssertFalse(canConfirmVerification(emojis: [], decimals: []))
    }
}
