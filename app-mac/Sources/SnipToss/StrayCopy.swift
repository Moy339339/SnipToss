import AppKit

/// Tells a ⌘C that another program sends to the capture layer from the user's own.
/// Programs that act on selected text wait for the mouse button to come up after a drag, anywhere on screen, and then press ⌘C themselves to
/// read what was selected. While a capture is open the layer has the keyboard, so that ⌘C arrives here, where it means "done, copy": the
/// capture would end the moment a selection is let go. Such a ⌘C comes from another program's process and right after a release; one from
/// the keyboard has no process, and it ends the capture however soon it is pressed.
/// The times are handed in (seconds on any one clock)
struct StrayCopy {
    /// How long after the left button came up a ⌘C from another program is taken for a stray one
    static let window: TimeInterval = 1

    private let own: Int64
    private var release: (at: TimeInterval, source: Int64)?

    /// - Parameter own: this app's process
    init(own: Int64 = Int64(ProcessInfo.processInfo.processIdentifier)) {
        self.own = own
    }

    /// The left button came up on a layer. `source` is the process the event came from, 0 for a real mouse
    mutating func released(at time: TimeInterval, source: Int64) {
        release = (time, source)
    }

    /// Nothing released yet: a capture starts
    mutating func reset() {
        release = nil
    }

    /// A ⌘C arrived: how many milliseconds after the release, if it is a stray one; nil if it is the user's.
    /// One from the process that also released the button is the user's: with a remote control program both the mouse and the keyboard are
    /// that program's events
    func strayed(at time: TimeInterval, source: Int64) -> Int? {
        guard source != 0, source != own, let release, source != release.source else { return nil }
        let after = time - release.at
        return after >= 0 && after < Self.window ? Int((after * 1000).rounded()) : nil
    }

    /// The process an event came from; 0 for one from a real mouse or keyboard
    static func source(of event: NSEvent) -> Int64 {
        event.cgEvent?.getIntegerValueField(.eventSourceUnixProcessID) ?? 0
    }
}
