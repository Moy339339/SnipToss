import AppKit
import XCTest

@testable import SnipToss

/// A ⌘C that another program sends right after the mouse button came up (it reads selected text that way) does not finish the capture; the
/// user's own does, however soon
final class StrayCopyTests: SnipTestCase {
    private let app: Int64 = 100
    private let other: Int64 = 4242

    private func released(at time: TimeInterval, source: Int64 = 0) -> StrayCopy {
        var copy = StrayCopy(own: app)
        copy.released(at: time, source: source)
        return copy
    }

    // MARK: The rule

    func testACopyFromAnotherProgramRightAfterTheReleaseIsStray() {
        let copy = released(at: 50)
        XCTAssertEqual(copy.strayed(at: 50, source: other), 0)
        XCTAssertEqual(copy.strayed(at: 50.012, source: other), 12)
        XCTAssertEqual(copy.strayed(at: 50.999, source: other), 999)
    }

    func testFromASecondAfterTheReleaseOnItIsNot() {
        let copy = released(at: 50)
        XCTAssertNil(copy.strayed(at: 51, source: other))
        XCTAssertNil(copy.strayed(at: 80, source: other))
    }

    func testTheKeyboardsOwnIsNeverStray() {
        XCTAssertNil(released(at: 50).strayed(at: 50.001, source: 0))
    }

    func testThisAppsOwnIsNotStray() {
        XCTAssertNil(released(at: 50).strayed(at: 50.001, source: app))
    }

    /// Remote control: the mouse and the keyboard both come from the program that passes them on
    func testOneFromTheProgramThatReleasedTheButtonIsTheUsers() {
        let copy = released(at: 50, source: 7)
        XCTAssertNil(copy.strayed(at: 50.2, source: 7))
        XCTAssertEqual(copy.strayed(at: 50.2, source: other), 200)
    }

    func testWithoutAReleaseNothingIsStrayAndEachReleaseStartsTheTimeAgain() {
        var copy = StrayCopy(own: app)
        XCTAssertNil(copy.strayed(at: 50, source: other))
        copy.released(at: 50, source: 0)
        copy.released(at: 55, source: 0)
        XCTAssertEqual(copy.strayed(at: 55.5, source: other), 500)
        copy.reset()
        XCTAssertNil(copy.strayed(at: 55.5, source: other))
    }

    // MARK: On the layer

    private func event(_ cg: CGEvent?, from source: Int64) throws -> NSEvent {
        let cg = try XCTUnwrap(cg)
        cg.setIntegerValueField(.eventSourceUnixProcessID, value: source)
        return try XCTUnwrap(NSEvent(cgEvent: cg))
    }

    private func copyKey(from source: Int64) throws -> NSEvent {
        let cg = CGEvent(keyboardEventSource: nil, virtualKey: 0x08, keyDown: true)
        cg?.flags = .maskCommand
        return try event(cg, from: source)
    }

    private func release(from source: Int64) throws -> NSEvent {
        try event(CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: .zero, mouseButton: .left), from: source)
    }

    func testTheLayerSwallowsAStrayCopyAndKeepsTheSelection() throws {
        ToolPrefs.shared.color = ToolPrefs.colors[0]
        let clipboard = RecordingCaptureClipboard()
        let session = CaptureSession(source: PatternScreenSource(screens: []), clipboard: clipboard, notices: RecordingCaptureNotices())
        let shot = FrozenScreen(
            displayID: 0, frame: CGRect(x: 0, y: 0, width: 400, height: 300), scale: 1, image: PatternScreenSource.image(width: 400, height: 300))
        let o = CaptureOverlay(
            session: session, shot: shot, windows: [], defaultColor: ToolPrefs.colors[0], defaultCategory: "change", selectHint: false)
        _ = o.state.down(CGPoint(x: 50, y: 50), clicks: 1)
        o.state.moveTo(CGPoint(x: 250, y: 200), shift: false)
        o.state.endOp()
        o.released(try release(from: 0))

        let stray = try copyKey(from: other)
        XCTAssertEqual(StrayCopy.source(of: stray), other)
        XCTAssertTrue(o.performKeyEquivalent(with: stray), "taken, so it does not go on to the main menu")
        XCTAssertNil(session.lastResult)
        XCTAssertEqual(clipboard.puts, 0)
        XCTAssertNotNil(o.state.sel)

        XCTAssertFalse(session.isStrayCopy(try copyKey(from: 0)), "the user's own finishes at once")
    }
}
