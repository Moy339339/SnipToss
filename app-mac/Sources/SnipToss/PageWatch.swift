import AppKit
import WebKit

/// Watches that the page answers. WebKit's media on macOS can lock up inside its GPU process (reading a WAV through the app's scheme did,
/// see PlayableAudio), and a page that then asks that process something synchronously waits for good: the window stops answering and only
/// quitting helped. While the window can be seen the page is asked a trivial script once a second. After `gpuAfter` without an answer the
/// app's own GPU process is ended: WebKit starts a new one, the page answers at once and keeps its state, and its players play on. If it
/// still does not answer after `pageAfter`, the page's own process is ended, which loads the page again
/// (`AppDelegate.webViewWebContentProcessDidTerminate`)
final class PageWatch {
    enum Step: Equatable { case wait, endGpu, endPage }

    static let gpuAfter: TimeInterval = 5
    static let pageAfter: TimeInterval = 15

    /// What to do when the page has not answered for `waited` seconds, given what was done already for this wait
    static func step(waited: TimeInterval, endedGpu: Bool, endedPage: Bool) -> Step {
        if waited >= pageAfter && !endedPage { return .endPage }
        if waited >= gpuAfter && !endedGpu && !endedPage { return .endGpu }
        return .wait
    }

    private weak var web: WKWebView?
    private var timer: Timer?
    /// When the unanswered question was asked (system uptime: it stands still while the Mac sleeps)
    private var askedAt: TimeInterval?
    private var lastTick: TimeInterval?
    private var endedGpu = false
    private var endedPage = false

    init(web: WKWebView) {
        self.web = web
    }

    /// Asks only while the window can be seen; a hidden window starts over when it is shown again
    func setVisible(_ shown: Bool) {
        if shown {
            guard timer == nil else { return }
            timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.tick() }
        } else {
            timer?.invalidate()
            timer = nil
            askedAt = nil
            lastTick = nil
            endedGpu = false
            endedPage = false
        }
    }

    private func tick() {
        guard let web else { return }
        let now = ProcessInfo.processInfo.systemUptime
        // A late tick means the app itself was busy (the answer could not come in either): ask again rather than blame the page
        if let last = lastTick, now - last > 3 { askedAt = nil }
        lastTick = now
        guard let asked = askedAt else {
            askedAt = now
            web.evaluateJavaScript("0") { [weak self] _, error in
                // Ended with its process: the page loads again (AppDelegate), and the next question starts over
                self?.answered(loggedAsAnswer: (error as? WKError)?.code != .webContentProcessTerminated)
            }
            return
        }
        let waited = now - asked
        switch Self.step(waited: waited, endedGpu: endedGpu, endedPage: endedPage) {
        case .wait: break
        case .endGpu:
            endedGpu = true
            guard let pid = Self.processIdentifier(web, "_gpuProcessIdentifier") else {
                Log.error("The page has not answered for \(Int(waited)) s; its GPU process is not known")
                return
            }
            Log.error("The page has not answered for \(Int(waited)) s; ending the app's GPU process \(pid)")
            kill(pid, SIGKILL)
        case .endPage:
            endedPage = true
            guard let pid = Self.processIdentifier(web, "_webProcessIdentifier") else {
                Log.error("The page has not answered for \(Int(waited)) s; its process is not known")
                return
            }
            Log.error("The page has not answered for \(Int(waited)) s; ending its process \(pid), which loads it again")
            kill(pid, SIGKILL)
        }
    }

    private func answered(loggedAsAnswer: Bool) {
        if loggedAsAnswer, let asked = askedAt, endedGpu || endedPage {
            Log.info("The page answers again after \(Int(ProcessInfo.processInfo.systemUptime - asked)) s")
        }
        askedAt = nil
        endedGpu = false
        endedPage = false
    }

    /// A process of the web view that WebKit does not name in public: nil when this WebKit does not tell it
    private static func processIdentifier(_ web: WKWebView, _ name: String) -> pid_t? {
        guard web.responds(to: NSSelectorFromString(name)), let pid = (web.value(forKey: name) as? NSNumber)?.int32Value, pid > 0 else {
            return nil
        }
        return pid
    }
}
