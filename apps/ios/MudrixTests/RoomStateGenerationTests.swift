import XCTest
@testable import Mudrix

final class RoomStateGenerationTests: XCTestCase {
    /// A fetch launched against the old session's client must not land in the new one:
    /// its late result writes no state slot and must not touch the new session's counters
    func testFetchFromBeforeStopStartIsStale() {
        var generation = FetchGeneration()
        let deferred = generation.value
        XCTAssertTrue(generation.isCurrent(deferred))

        generation.advance() // stop(), then start() for the next account
        XCTAssertFalse(generation.isCurrent(deferred))

        let fresh = generation.value
        XCTAssertTrue(generation.isCurrent(fresh))
        generation.advance()
        XCTAssertFalse(generation.isCurrent(fresh))
    }
}
