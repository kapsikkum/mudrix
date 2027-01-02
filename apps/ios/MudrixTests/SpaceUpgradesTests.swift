import MudrixCore
import XCTest
@testable import Mudrix

final class SpaceUpgradesTests: XCTestCase {
    private typealias Line = SpaceUpgrades.Line

    private func version(permanentOwner: Bool = false) -> SpaceVersion {
        SpaceVersion(version: "11", recommended: true, permanentOwner: permanentOwner)
    }

    private func info(members: Int = 0, outOfReach: [String] = []) -> SpaceUpgradeInfo {
        SpaceUpgradeInfo(version: "10", versions: [version()], outOfReach: outOfReach, members: members, toInvite: 0)
    }

    private func space(_ id: String, replaces: [String] = []) -> SpaceSummary {
        SpaceSummary(id: id, name: id, childrenCount: 0, memberCount: 1, replaces: replaces)
    }

    func testWarningOnlyNamesConsequencesThatApply() {
        XCTAssertEqual(SpaceUpgrades.warning(info(), version: version()), [Line("space.upgrade.confirm")])
        XCTAssertEqual(SpaceUpgrades.warning(info(members: 3, outOfReach: ["A", "B"]), version: version(permanentOwner: true)), [
            Line("space.upgrade.confirm"),
            Line("space.upgrade.confirmMembers"),
            Line("space.upgrade.confirmOwner"),
            Line("space.upgrade.confirmOutOfReach", "A, B"),
        ])
    }

    func testCompleteUpgradeHasNothingToTell() {
        let complete = SpaceUpgrade(roomId: "!new", outOfReach: [], notMoved: [], finished: true, toInvite: 2)
        XCTAssertEqual(SpaceUpgrades.missing(complete), [])
        let partial = SpaceUpgrade(roomId: "!new", outOfReach: ["Top"], notMoved: ["#a:x"], finished: false, toInvite: 0)
        XCTAssertEqual(SpaceUpgrades.missing(partial), [
            Line("space.upgrade.notMoved", "#a:x"),
            Line("space.upgrade.outOfReach", "Top"),
            Line("space.upgrade.finishing"),
        ])
    }

    func testSomeoneElsesUpgradeIsNotShownAsAFailureOfThisOne() {
        XCTAssertEqual(SpaceUpgrades.failure(WizardError(code: "spaceUpgradeRunning", message: "x")), Line("space.upgrade.errorRunning"))
        XCTAssertEqual(SpaceUpgrades.failure(WizardError(code: "spaceAlreadyUpgraded", message: "x")), Line("space.upgrade.errorUpgraded"))
        XCTAssertEqual(SpaceUpgrades.failure(WizardError(code: "sdk", message: "offline")), Line("space.upgrade.stopped", "offline"))
    }

    func testWhatIsKeptPerSpaceFollowsItToTheNewOne() {
        let replaced = SpaceUpgrades.replaced([space("!new", replaces: ["!older", "!old"]), space("!other")])
        XCTAssertEqual(replaced, ["!older": "!new", "!old": "!new"])
        XCTAssertEqual(SpaceUpgrades.followKeys(["!old::rooms", "!other::rooms", "home::rooms"], replaced),
                       ["!new::rooms", "!other::rooms", "home::rooms"])
    }
}
