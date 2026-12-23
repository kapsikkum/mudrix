import XCTest

/// Signs in to the test homeserver (tools/test-server/synapse.mjs and seed.mjs) and walks through the
/// app, leaving a screenshot of every stop. Run by .github/workflows/ios-preview.yml, which also films
/// it: it is there to look at, so a stop that can't be reached is noted and the tour goes on.
@MainActor
final class PreviewTour: XCTestCase {
    private let app = XCUIApplication()
    private var shots = 0

    private var environment: [String: String] { ProcessInfo.processInfo.environment }

    override func setUp() {
        continueAfterFailure = true
    }

    func testTour() throws {
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_GB",
                               "-followSystemTheme", "NO", "-navigationStyle", "rail"]
        app.launch()
        shot("login")
        try signIn()
        shot("home")

        // Every open and close at normal speed, for the video
        openRoom("general")
        shot("room")
        swipeBack()
        shot("home-after-swipe")

        openRoom("s1 chat")
        shot("room-replies-reactions")
        let message = app.staticTexts.matching(NSPredicate(format: "label CONTAINS[c] 'repl'")).firstMatch
        if message.waitForExistence(timeout: 3) {
            message.press(forDuration: 0.8)
            pause(1)
            shot("message-menu")
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.95, dy: 0.08)).tap()
            pause(1)
        }
        type("Hello from the preview")
        shot("composer-keyboard")
        tap("Send message")
        pause(1.5)
        shot("message-sent")
        dismissKeyboard()
        // Let go halfway: the room has to come back, not close
        drag(from: 0.02, to: 0.3, velocity: .slow)
        shot("half-swipe-returns")
        tap("Back")
        pause(1)

        openRoom("s3 media")
        shot("room-media")
        app.swipeDown()
        pause(1)
        shot("room-media-scrolled")
        swipeBack()

        openRoom("s2 thread")
        shot("room-thread")
        swipeBack()

        tap("Mud Club")
        pause(1.5)
        shot("space")
        tap("Parity Space")
        pause(1.5)
        shot("space-large")
        app.swipeUp()
        pause(1)
        shot("space-large-scrolled")

        tap("Settings")
        pause(1.5)
        shot("settings")
        tap("Appearance")
        pause(1)
        shot("settings-appearance")
        app.swipeUp()
        pause(1)
        shot("settings-appearance-scrolled")
    }

    // MARK: Steps

    private func signIn() throws {
        let change = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Change'")).firstMatch
        XCTAssertTrue(change.waitForExistence(timeout: 30), "no server button")
        change.tap()
        let picker = app.buttons.matching(NSPredicate(format: "label CONTAINS 'matrix.org' OR label CONTAINS 'Custom server' OR value CONTAINS 'matrix.org'")).firstMatch
        XCTAssertTrue(picker.waitForExistence(timeout: 5), "no server picker")
        picker.tap()
        pause(1)
        shot("login-server-menu")
        let custom = app.buttons["Custom server..."].firstMatch
        XCTAssertTrue(custom.waitForExistence(timeout: 5), "no custom server entry")
        custom.tap()
        let address = app.textFields.firstMatch
        XCTAssertTrue(address.waitForExistence(timeout: 5), "no address field")
        address.tap()
        address.typeText(environment["PREVIEW_SERVER"] ?? "http://127.0.0.1:6167")
        tap("Done")

        let password = app.secureTextFields.firstMatch
        XCTAssertTrue(password.waitForExistence(timeout: 30), "the server offered no password sign-in")
        shot("login-form")
        let username = app.textFields.firstMatch
        username.tap()
        username.typeText("ash")
        password.tap()
        password.typeText("mudrix-test-password\n")

        let settings = app.buttons["Settings"].firstMatch
        for _ in 0..<20 where !settings.exists || !settings.isHittable {
            pause(2)
            passInterruption()
        }
        guard settings.exists else {
            shot("stuck-after-login")
            throw XCTSkip("never reached the room list")
        }
        pause(5)
    }

    /// Encryption setup, What's new and system prompts, whichever is in front
    private func passInterruption() {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        for label in ["Allow", "Not Now", "Don’t Allow"] where springboard.buttons[label].exists {
            springboard.buttons[label].tap()
            return
        }
        for label in environment["PREVIEW_DISMISS"]?.split(separator: "|").map(String.init) ?? [] {
            let button = app.buttons[label].firstMatch
            guard button.exists, button.isHittable else { continue }
            shot("prompt")
            button.tap()
            return
        }
    }

    private func openRoom(_ name: String) {
        let row = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH %@ AND (elementType == %d OR elementType == %d)", name,
                                  XCUIElement.ElementType.button.rawValue, XCUIElement.ElementType.staticText.rawValue))
            .firstMatch
        for _ in 0..<6 where !(row.exists && row.isHittable) {
            app.swipeUp()
            pause(0.5)
        }
        guard row.exists, row.isHittable else { return missing("room \(name)") }
        row.tap()
        pause(2.5)
    }

    private func type(_ text: String) {
        let box = app.textViews.firstMatch
        guard box.waitForExistence(timeout: 3) else { return missing("composer") }
        box.tap()
        pause(1)
        box.typeText(text)
    }

    private func dismissKeyboard() {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.9)))
        pause(1)
    }

    private func swipeBack() {
        drag(from: 0.02, to: 0.9, velocity: .default)
    }

    private func drag(from start: CGFloat, to end: CGFloat, velocity: XCUIGestureVelocity) {
        app.coordinate(withNormalizedOffset: CGVector(dx: start, dy: 0.5))
            .press(forDuration: 0.02, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: end, dy: 0.5)),
                   withVelocity: velocity, thenHoldForDuration: 0)
        pause(1.5)
    }

    private func tap(_ label: String) {
        let button = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", label)).firstMatch
        guard button.waitForExistence(timeout: 4), button.isHittable else { return missing(label) }
        button.tap()
        pause(0.3)
    }

    private func missing(_ what: String) {
        print("PREVIEW missing: \(what)")
        shot("missing-\(what)")
    }

    private func pause(_ seconds: TimeInterval) {
        RunLoop.current.run(until: Date(timeIntervalSinceNow: seconds))
    }

    /// Saved straight to the Mac's disk, which a Simulator's test runner can write to
    private func shot(_ name: String) {
        shots += 1
        let file = String(format: "%02d-%@.png", shots, name.replacingOccurrences(of: " ", with: "-"))
        guard let folder = environment["PREVIEW_DIR"] else { return }
        let url = URL(fileURLWithPath: folder).appendingPathComponent(file)
        do {
            try XCUIScreen.main.screenshot().pngRepresentation.write(to: url)
        } catch {
            print("PREVIEW could not save \(file): \(error)")
        }
    }
}
