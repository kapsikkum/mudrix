import XCTest
@testable import Mudrix

/// Row timestamps in the unread colours stay readable on every built-in theme's row background
final class ThemeContrastTests: XCTestCase {
    func testReadableStateColoursReachTextContrastOnEveryBuiltInTheme() {
        for id in WZ.Theme.allCases {
            let theme = MudrixTheme(id)
            for tint in [theme.accent, theme.danger] {
                let readable = ThemeDerive.readableOn(tint, background: theme.bgPrimary)
                XCTAssertGreaterThanOrEqual(
                    ThemeDerive.contrastRatio(readable, theme.bgPrimary),
                    4.5 - 0.001,
                    "\(id.name): \(ThemeDerive.hexOf(readable)) on \(ThemeDerive.hexOf(theme.bgPrimary))"
                )
            }
        }
    }

    func testReadableStateColoursKeepTintsThatAlreadyContrast() {
        let theme = MudrixTheme(.dracula)
        XCTAssertEqual(
            ThemeDerive.hexOf(ThemeDerive.readableOn(theme.accent, background: theme.bgPrimary)),
            ThemeDerive.hexOf(theme.accent)
        )
    }

    func testReadableStateColoursAdjustTintsThatDoNotContrast() {
        let daybreak = MudrixTheme(.daybreak)
        XCTAssertNotEqual(
            ThemeDerive.hexOf(ThemeDerive.readableOn(daybreak.accent, background: daybreak.bgPrimary)),
            ThemeDerive.hexOf(daybreak.accent)
        )
        let nord = MudrixTheme(.nord)
        XCTAssertNotEqual(
            ThemeDerive.hexOf(ThemeDerive.readableOn(nord.danger, background: nord.bgPrimary)),
            ThemeDerive.hexOf(nord.danger)
        )
    }
}
