import XCTest
@testable import Mudrix

/// Row timestamps in the unread colours stay readable on every built-in theme's row background
final class ThemeContrastTests: XCTestCase {
    func testReadableStateColoursReachTextContrastOnEveryBuiltInTheme() {
        for id in WZ.Theme.allCases {
            let theme = MudrixTheme(id)
            for (name, tint) in [("mention", theme.mentionTimeColor), ("unread", theme.unreadTimeColor)] {
                XCTAssertGreaterThanOrEqual(
                    ThemeDerive.contrastRatio(tint, theme.bgPrimary),
                    4.5 - 0.001,
                    "\(id.name) \(name): \(ThemeDerive.hexOf(tint)) on \(ThemeDerive.hexOf(theme.bgPrimary))"
                )
            }
        }
    }

    func testReadableStateColoursKeepTintsThatAlreadyContrast() {
        let theme = MudrixTheme(.dracula)
        XCTAssertEqual(
            ThemeDerive.hexOf(theme.unreadTimeColor),
            ThemeDerive.hexOf(theme.accent)
        )
    }

    func testReadableStateColoursAdjustTintsThatDoNotContrast() {
        let daybreak = MudrixTheme(.daybreak)
        XCTAssertNotEqual(
            ThemeDerive.hexOf(daybreak.unreadTimeColor),
            ThemeDerive.hexOf(daybreak.accent)
        )
        let nord = MudrixTheme(.nord)
        XCTAssertNotEqual(
            ThemeDerive.hexOf(nord.mentionTimeColor),
            ThemeDerive.hexOf(nord.danger)
        )
    }

    func testCustomThemeTimeColoursFollowItsPalette() {
        let spec = ThemeSpec(
            bgPrimary: "#fbf7f0", bgSecondary: "#f1ebe0", bgTertiary: "#e6dfd1",
            accent: "#d9730d", textPrimary: "#3a3226", textMuted: "#6f6657",
            border: "#d8cfbe", msgMineBg: "#f0dcc0", msgOtherBg: "#f1ebe0"
        )
        let custom = MudrixTheme(colors: ThemeDerive.build(spec), isLight: true)
        XCTAssertGreaterThanOrEqual(ThemeDerive.contrastRatio(custom.mentionTimeColor, custom.bgPrimary), 4.5 - 0.001)
        XCTAssertGreaterThanOrEqual(ThemeDerive.contrastRatio(custom.unreadTimeColor, custom.bgPrimary), 4.5 - 0.001)
        XCTAssertNotEqual(ThemeDerive.hexOf(custom.unreadTimeColor), ThemeDerive.hexOf(custom.accent))
    }
}
