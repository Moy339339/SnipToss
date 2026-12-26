import AppKit

/// What a capture says when the app may not record the screen. One window for both cases, asked the moment Screen Capture is first used
/// (the title bar's button, the shortcut, the menu bar item), never at launch:
/// - `firstTime` (the system has never been asked): why the permission is needed, and Continue, which lets the system ask. The system's
///   own question comes only after the user chose to go on, so it never appears out of nowhere
/// - asked before (the user said no, turned it off, or an update of the app made the system forget it): where to allow it, and Open System
///   Settings. A switch that is on but does not take (a new version signed with the same certificate can need it) is turned off and on again
/// The app is never restarted for the user, and never starts a capture by itself afterwards: System Settings offers Quit & Reopen, and the
/// window in front then is System Settings
protocol PermissionGuiding {
    /// `proceed` runs when the user chose Continue (first time) or Open System Settings
    func show(firstTime: Bool, proceed: @escaping () -> Void)
}

struct PermissionGuide: PermissionGuiding {
    /// What the window says: its title, the text under it, and the button that goes on
    static func content(firstTime: Bool) -> (title: String, body: String, button: String) {
        let app = ["app": ShellText.t("brand.name")]
        let title = ShellText.t("shell.capture.noAccessTitle", app)
        if firstTime { return (title, ShellText.t("shell.capture.askBody", app), ShellText.t("shell.capture.continue")) }
        let body = ShellText.t("shell.capture.noAccessBody", app) + "\n\n" + ShellText.t("shell.capture.noAccessToggle", app)
        return (title, body, ShellText.t("shell.capture.openSettings"))
    }

    func show(firstTime: Bool, proceed: @escaping () -> Void) {
        let content = PermissionGuide.content(firstTime: firstTime)
        let alert = NSAlert()
        alert.messageText = content.title
        alert.informativeText = content.body
        alert.addButton(withTitle: content.button)
        // Esc goes to the button that is not the default one only when it says Cancel; this one says Not Now
        alert.addButton(withTitle: ShellText.t("shell.capture.notNow")).keyEquivalent = "\u{1B}"
        NSApp.activate(ignoringOtherApps: true)
        if alert.runModal() == .alertFirstButtonReturn { proceed() }
    }
}

/// What a capture starts with, from the settings at the moment the shortcut is pressed
struct CaptureOptions {
    /// The mark color in Settings → Annotations
    var markColor = ToolPrefs.colors[0]
    /// The category new notes start with
    var defaultCategory = "change"
    /// Write how to select below the magnifier: until the first capture has been finished
    var selectHint = false
    /// Settings → Screen Capture → Include notes in the image
    var notesInImage = true
    /// Settings → Copying → Extra instructions
    var promptExtra = ""
    /// The folder the user chose for saved captures; nil = the default one, which is cleaned of pictures older than 30 days
    var folder: String?
    var defaultFolder = AppPaths.capturesDir
    /// Settings → Keyboard Shortcuts: the overlay's changeable keys
    var keys = CaptureKeys.standard
}

/// Where the capture layer's colors are kept between captures and restarts (the app's settings): the color last chosen on the layer with the
/// Settings mark color it was chosen over, and the custom colors picked lately, shared with the main window's color rows
protocol CaptureColorStore: AnyObject {
    var toolColor: (color: MarkColor, over: MarkColor)? { get }
    /// nil, nil: no color chosen since the Settings color last changed
    func saveToolColor(_ color: MarkColor?, over: MarkColor?)
    var recentMarkColors: [MarkColor] { get }
    func addRecentMarkColor(_ color: MarkColor)
}

extension Settings: CaptureColorStore {
    var toolColor: (color: MarkColor, over: MarkColor)? {
        let kept = capture
        guard let color = ColorMath.parse(kept.toolColor), let over = ColorMath.parse(kept.toolColorOver) else { return nil }
        return (color, over)
    }

    /// Written only when it changed
    func saveToolColor(_ color: MarkColor?, over: MarkColor?) {
        let c = color?.hexText, o = over?.hexText
        if capture.toolColor == c && capture.toolColorOver == o { return }
        update {
            $0.capture.toolColor = c
            $0.capture.toolColorOver = o
        }
    }

    var recentMarkColors: [MarkColor] { recentColors.compactMap { ColorMath.parse($0) } }

    func addRecentMarkColor(_ color: MarkColor) {
        _ = try? addRecentColor(color.hexText)
    }
}

/// What the capture layers do about a dialog of the system (SystemDialogs): while one is up they are held just below it, so it can be read
/// and answered and nothing of the capture is lost; once it has gone they come back on top and take the keyboard again
struct DialogWatch: Equatable {
    /// The level the layers are held under (one below the dialog's), nil when no dialog is up
    private(set) var under: Int?

    enum Change: Equatable {
        case none
        /// Hold the layers at this level
        case below(Int)
        /// Back on top
        case back
    }

    /// What to do now that the highest dialog on screen is at `dialog` (nil: none)
    mutating func see(_ dialog: Int?) -> Change {
        let cap = dialog.map { $0 - 1 }
        if cap == under { return .none }
        let had = under != nil
        under = cap
        if let cap { return .below(cap) }
        return had ? .back : .none
    }
}

/// One screen capture: the pictures of all screens are taken first, then a layer is put over each screen (CaptureOverlay). The selection can
/// be on one screen only (`owner`). Finishing collects what was drawn (`CaptureResult`). Main thread only
final class CaptureSession {
    private let source: ScreenSource
    private let access: ScreenAccess
    private let guide: PermissionGuiding
    private let defaults: UserDefaults
    private let options: () -> CaptureOptions
    private let clipboard: CaptureClipboard
    private let notices: CaptureNotifying
    /// The first capture was finished: the newcomer's instructions below the magnifier are not shown any more
    private let hintDone: () -> Void
    /// The one-time hint about drawings: true only the first time ever, and recorded at once (Capture.DrawingHintDone)
    private let drawingHint: () -> Bool
    /// The colors kept between captures (nil: none are kept, as in most tests)
    private let colors: CaptureColorStore?
    /// The system's dialogs, looked for while the capture is open (DialogWatch)
    private let dialogs: SystemDialogs
    private var dialogWatch = DialogWatch()
    private var dialogTimer: Timer?
    /// The options this capture started with
    private var chosen = CaptureOptions()
    private var panels: [OverlayPanel] = []
    private(set) var overlays: [CaptureOverlay] = []
    /// The layer the selection is on
    private(set) var owner: CaptureOverlay?
    private var screenObserver: NSObjectProtocol?
    /// The last release of the left button on any of the layers, to know a ⌘C another program sends right after it
    private var strayCopy = StrayCopy()
    private var starting = false
    /// When the capture now opening was asked for
    private var startedAt: Date?
    /// Milliseconds from `start` until the pictures were taken, for the capture now opening
    private var picturesTook: Int?
    /// How long the last capture took to open, in milliseconds from `start`: until the pictures of the screens were taken, and until the
    /// layers were on screen (the second is what the performance log records). The timing smoke run reads it
    private(set) var lastOpening: (pictures: Int, shown: Int)?
    /// Why the last capture could not open (the screens could not be captured), for the timing smoke run; nil when it opened
    private(set) var lastFailure: String?
    private var whenClosed: [() -> Void] = []
    private(set) var isOpen = false
    /// What the last finished capture collected, the picture made of it and where that was saved (the smoke run and the tests look)
    private(set) var lastResult: CaptureResult?
    private(set) var lastOutput: CaptureOutput.Output?
    private(set) var lastFile: String?

    init(
        source: ScreenSource, access: ScreenAccess = SystemScreenAccess(), guide: PermissionGuiding = PermissionGuide(), defaults: UserDefaults = .standard,
        options: @escaping () -> CaptureOptions = { CaptureOptions() }, clipboard: CaptureClipboard = SystemCaptureClipboard(),
        notices: CaptureNotifying = CaptureNotices(), hintDone: @escaping () -> Void = {}, drawingHint: @escaping () -> Bool = { false },
        colors: CaptureColorStore? = nil, dialogs: SystemDialogs = SystemDialogWindows()
    ) {
        self.source = source
        self.access = access
        self.guide = guide
        self.defaults = defaults
        self.options = options
        self.clipboard = clipboard
        self.notices = notices
        self.hintDone = hintDone
        self.drawingHint = drawingHint
        self.colors = colors
        self.dialogs = dialogs
    }

    /// The one-time hint about drawings (a mark left without a word stays without a number): true only the first time ever, recorded at
    /// once so no layer shows it again
    func takeDrawingHint() -> Bool { drawingHint() }

    // MARK: Colors kept across captures and restarts

    /// The store the color was last restored from: once per run (per store), before the first layer is made
    private static var restoredFrom: ObjectIdentifier?

    /// Start with the color chosen last time (ToolPrefs.start then decides whether the Settings color has changed since)
    private func restoreToolColor() {
        guard let colors, Self.restoredFrom != ObjectIdentifier(colors) else { return }
        Self.restoredFrom = ObjectIdentifier(colors)
        if let kept = colors.toolColor { ToolPrefs.shared.restore(kept.color, over: kept.over) }
    }

    /// When the capture closes: remember the color chosen on the layer for the next run
    private func saveToolColor() {
        let prefs = ToolPrefs.shared
        let over = prefs.chosenOverColor
        colors?.saveToolColor(over == nil ? nil : prefs.color, over: over)
    }

    /// The custom colors picked lately (shared with the main window): the sub-toolbar shows them after the presets
    var recentColors: [MarkColor] { colors?.recentMarkColors ?? [] }

    /// A custom color was picked on the layer: it joins the recent colors (the main window's page gets the new list)
    func addRecentColor(_ color: MarkColor) {
        colors?.addRecentMarkColor(color)
    }

    /// The layers on screen now (for the tests and the smoke run)
    var overlayPanels: [OverlayPanel] { panels }

    /// Starts a capture. While one is going on this only brings its layer to the front: the one with the selection, else the one under the
    /// pointer. `whenClosed` is called once, when it is over for whatever reason (finished, cancelled, no permission, no pictures)
    func start(whenClosed done: @escaping () -> Void = {}) {
        whenClosed.append(done)
        if isOpen {
            (owner ?? overlayUnderPointer() ?? overlays.first)?.activate()
            return
        }
        if starting { return }
        // An error left from last time is about the past once another capture starts
        notices.dismissError()
        // Asked first without asking the user: taking a picture without the permission makes the system put up its own question, which
        // would then stand next to ours
        if !access.allowed {
            noAccess()
            announceClosed()
            return
        }
        starting = true
        startedAt = Date()
        lastOpening = nil
        Task { [weak self] in
            guard let self else { return }
            let result: Result<[FrozenScreen], Error>
            do { result = .success(try await self.source.capture()) } catch { result = .failure(error) }
            DispatchQueue.main.async { self.pictures(result) }
        }
    }

    private func pictures(_ result: Result<[FrozenScreen], Error>) {
        starting = false
        picturesTook = startedAt.map { Int((Date().timeIntervalSince($0) * 1000).rounded()) }
        if case .failure(let error) = result { lastFailure = "\(error)" } else { lastFailure = nil }
        switch result {
        case .success(let screens):
            show(screens)
        case .failure(let error):
            if error as? ScreenCaptureFailure == .noAccess {
                noAccess()
            } else {
                Log.error("The screen could not be captured: \(error)")
            }
            announceClosed()
        }
    }

    /// Our window first (PermissionGuiding), then, only if the user goes on, the system's question (it asks once only) or System Settings.
    /// The two windows are never up together. Not Now leaves everything as it was: the next capture asks the same way again
    private func noAccess() {
        let first = !ScreenAccessAsk.asked(defaults)
        guide.show(firstTime: first) { [access, defaults] in
            if first {
                ScreenAccessAsk.ask(access, defaults: defaults)
            } else {
                access.openSettings()
            }
        }
    }

    /// Whether the system lets the app record the screen now: a capture started without it opens no layer, only the window that asks
    var screenAllowed: Bool { access.allowed }

    private func show(_ screens: [FrozenScreen]) {
        chosen = options()
        restoreToolColor()
        let windows = source.windows()
        // The window list counts from the top of the main screen, which in AppKit's coordinates starts at 0
        let mainHeight = NSScreen.screens.first?.frame.maxY ?? screens.first?.frame.maxY ?? 0
        let under = NSEvent.mouseLocation
        var keyPanel: OverlayPanel?
        isOpen = true
        owner = nil
        strayCopy.reset()
        for screen in screens {
            let panel = OverlayPanel(frame: screen.frame)
            let overlay = CaptureOverlay(
                session: self, shot: screen, windows: WindowList.onLayer(windows, screen: screen.frame, mainHeight: mainHeight),
                defaultColor: chosen.markColor, defaultCategory: chosen.defaultCategory, selectHint: chosen.selectHint, keys: chosen.keys)
            panel.contentView = overlay
            panel.orderFrontRegardless()
            if screen.frame.contains(under) || keyPanel == nil { keyPanel = panel }
            panels.append(panel)
            overlays.append(overlay)
        }
        for overlay in overlays { overlay.appeared() }
        // The performance budget measures from the press to the layers on screen: the next turn of the loop, after they were drawn
        if let startedAt {
            let took = picturesTook ?? -1
            DispatchQueue.main.async { [weak self] in
                let shown = Int((Date().timeIntervalSince(startedAt) * 1000).rounded())
                self?.lastOpening = (took, shown)
                Perf.record("Hotkey → capture overlay shown \(shown) ms")
            }
        }
        keyboardRoute = nil
        if let keyPanel { takeKeyboard(keyPanel) }
        watchDialogs()
        // A screen that comes or goes, or changes its size, invalidates the pictures: the capture ends
        screenObserver = NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) {
            [weak self] _ in
            Log.info("The screens changed during a capture: it ends")
            self?.close()
        }
    }

    // MARK: Dialogs of the system

    /// The level the layers are held under while a dialog of the system is up, nil when none is (the smoke run reads it)
    var heldUnder: Int? { dialogWatch.under }

    /// Looks for a dialog of the system now, and every 0.15 s while the capture is open: the question about recording the screen comes
    /// about half a second after the picture was taken, when the layers are already up
    private func watchDialogs() {
        dialogTimer?.invalidate()
        let timer = Timer(timeInterval: 0.15, repeats: true) { [weak self] _ in self?.checkDialogs() }
        RunLoop.main.add(timer, forMode: .common)
        dialogTimer = timer
        checkDialogs()
    }

    private func checkDialogs() {
        guard isOpen else { return }
        switch dialogWatch.see(dialogs.dialogLevel()) {
        case .none:
            return
        case .below(let level):
            Log.info("A dialog of the system is up: the capture layers step below it (level \(level))")
            for overlay in overlays { overlay.levelCap = NSWindow.Level(rawValue: level) }
        case .back:
            Log.info("The dialog of the system has gone: the capture layers are back on top")
            for overlay in overlays { overlay.levelCap = nil }
            // The keyboard back to the layer with the drawings, where it was (a note being typed keeps its caret); the dialog's app was in
            // front, so the app may have to come to the front first
            let target = owner ?? overlayUnderPointer() ?? overlays.first
            target?.activate()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
                guard let self, self.isOpen, !self.panels.contains(where: { $0.isKeyWindow }) else { return }
                NSApp.activate()
                target?.activate()
            }
        }
    }

    /// The layer on the screen the pointer is on
    private func overlayUnderPointer() -> CaptureOverlay? {
        let under = NSEvent.mouseLocation
        return overlays.first { $0.window?.frame.contains(under) ?? false }
    }

    /// How the layer got the keyboard in this capture: "panel" (the panel became key by itself), "activated" (the app had to be brought to
    /// the front first), "none" (neither worked: only a right click ends the capture), nil while that is not known yet
    private(set) var keyboardRoute: String?

    /// The layer under the pointer takes the keyboard. A non-activating panel normally becomes key without the app coming to the front, so
    /// the program the user was in stays in front. Right after the app was opened, or with another program in front, that can fail; then
    /// the app is brought to the front and the layer asked again
    private func takeKeyboard(_ panel: OverlayPanel) {
        panel.makeKeyAndOrderFront(nil)
        panel.makeFirstResponder(panel.contentView)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
            guard let self, self.isOpen else { return }
            var route = "panel"
            if !panel.isKeyWindow {
                route = "activated"
                NSApp.activate()
                panel.makeKeyAndOrderFront(nil)
                panel.makeFirstResponder(panel.contentView)
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { [weak self] in
                guard let self, self.isOpen else { return }
                let keyed = self.panels.contains { $0.isKeyWindow }
                self.keyboardRoute = keyed ? route : "none"
                Log.info(
                    "Capture layers on \(self.panels.count) screen(s); a layer has the keyboard: \(keyed) (\(self.keyboardRoute ?? "")); app active: \(NSApp.isActive)")
            }
        }
    }

    // MARK: Several screens

    /// Selecting has started on a screen: the other screens go back to fully dark. A selection that already has drawings cannot be taken over
    func claim(_ overlay: CaptureOverlay) -> Bool {
        if owner === overlay { return true }
        if let other = owner, other.hasSelection {
            if other.isLocked { return false }
            other.idle()
        }
        owner = overlay
        for o in overlays where o !== overlay { o.idle() }
        return true
    }

    func release(_ overlay: CaptureOverlay) {
        guard owner === overlay else { return }
        owner = nil
        for o in overlays { o.idle() }
    }

    /// Gives the keyboard back to the layer with the drawings (with several screens, clicking or right-clicking another one moves it there)
    func focusOwner() {
        guard isOpen, let owner, owner.window?.isVisible == true else { return }
        owner.activate()
    }

    // MARK: A ⌘C from another program

    /// The left button came up on one of the layers
    func released(_ event: NSEvent) {
        strayCopy.released(at: ProcessInfo.processInfo.systemUptime, source: StrayCopy.source(of: event))
    }

    /// This ⌘C is another program's, sent because the button came up: it must not finish the capture. The log says how soon it came, not
    /// which program sent it
    func isStrayCopy(_ event: NSEvent) -> Bool {
        guard let after = strayCopy.strayed(at: ProcessInfo.processInfo.systemUptime, source: StrayCopy.source(of: event)) else { return false }
        Log.info("A copy key from another program was ignored, \(after) ms after the mouse button came up")
        return true
    }

    // MARK: Ending

    /// Esc, ⌘W, ⌘. and the × on the toolbar: close at once, whatever has been drawn (no "press again to discard" step)
    func requestCancel() {
        close()
    }

    /// ✓, Return, ⌘C or a double click in the selection: collects what was drawn, ends the capture, and hands the picture over. Nothing
    /// happens without a selection
    func finish(by way: CaptureEnding) {
        guard let owner, owner.hasSelection else { return }
        let result = owner.result()
        close()
        lastResult = result
        // Sizes and counts only: the notes and the picture never go into the log
        let notes = result.marks.filter { $0.hasNote }.count
        let w = Int((result.selection.width * result.screen.scale).rounded())
        let h = Int((result.selection.height * result.screen.scale).rounded())
        Log.info("Capture finished: \(w) × \(h) px, \(result.marks.count) marks, \(notes) notes, overall comment: \(!result.overall.isEmpty), by: \(way.rawValue)")
        output(result, chosen)
    }

    /// The picture is composited, saved and put on the clipboard, then a notice says so. Each step stands on its own: a picture that could
    /// not be saved (a full disk, a folder that is gone) still goes on the clipboard, so nothing drawn is lost
    func output(_ r: CaptureResult, _ o: CaptureOptions) {
        let screen = r.screen.frame
        let composed: CaptureOutput.Output
        do {
            composed = try CaptureOutput.compose(r, notesInImage: o.notesInImage, promptExtra: o.promptExtra)
        } catch {
            Log.error("Screen Capture: compositing the image failed: \(error)")
            notices.failed(
                title: ShellText.t("capture.error.compose"), detail: ShellText.t("capture.error.composeBody"), path: nil, error: "\(error)", on: screen)
            return
        }
        lastOutput = composed
        let notes = r.marks.filter { $0.hasNote }.sorted { $0.number < $1.number }
        let folder = o.folder ?? o.defaultFolder
        var file: String?
        var saveError: String?
        do {
            file = try CaptureOutput.save(composed.png, folder: folder, cleanable: o.folder == nil)
        } catch {
            Log.error("Screen Capture: saving the file failed: \(error)")
            saveError = "\(error)"
        }
        lastFile = file
        // With the notes drawn into the picture only the picture goes on the clipboard: with a picture and words, each app picks one, and
        // some take the words and lose the picture. The words go too only when the notes are not drawn in, or they would be lost
        let hasNotes = !notes.isEmpty || !r.overall.isEmpty
        let text = hasNotes && !o.notesInImage
            ? CaptureOutput.handoffText(r, notes: notes, file: file, size: composed.size, promptExtra: o.promptExtra) : nil
        let rep = NSBitmapImageRep(cgImage: composed.image)
        rep.size = NSSize(width: CGFloat(composed.size.width) / r.screen.scale, height: CGFloat(composed.size.height) / r.screen.scale)
        do {
            try clipboard.put(png: composed.png, tiff: rep.tiffRepresentation, text: text)
        } catch {
            Log.error("Screen Capture: copying to the clipboard failed: \(error)")
            notices.failed(
                title: ShellText.t("capture.error.clipboard"),
                detail: ShellText.t(file == nil ? "capture.error.clipboardNoFile" : "capture.error.clipboardSaved"), path: file, error: "\(error)",
                on: screen)
            return
        }
        if o.selectHint { hintDone() }
        let what: [String: Any] = ["what": !notes.isEmpty ? "notes" : !r.overall.isEmpty ? "overall" : "image", "count": notes.count]
        let how = ShellText.t(!hasNotes ? "capture.how.plain" : o.notesInImage ? "capture.how.inImage" : "capture.how.notInImage")
        if let saveError {
            var isDirectory: ObjCBool = false
            let exists = FileManager.default.fileExists(atPath: folder, isDirectory: &isDirectory) && isDirectory.boolValue
            notices.failed(
                title: ShellText.t("capture.copiedNotSaved", values: what), detail: ShellText.t("capture.saveFailedHint", values: ["how": how]),
                path: exists ? folder : nil, error: saveError, on: screen)
        } else {
            // The notice only says it was copied; a second line only when the notes are not in the picture (pasting into an agent app
            // would lose them). Its title speaks of the picture: with the notes left out it is a plain screenshot, not one with notes
            let copied: [String: Any] = o.notesInImage ? what : ["what": "image", "count": notes.count]
            notices.copied(title: ShellText.t("capture.copied", values: copied), detail: hasNotes && !o.notesInImage ? how : "", on: screen)
        }
    }

    /// Ends the capture and drops the pictures
    func close() {
        guard isOpen else { return }
        isOpen = false
        owner = nil
        dialogTimer?.invalidate()
        dialogTimer = nil
        dialogWatch = DialogWatch()
        saveToolColor()
        if let screenObserver { NotificationCenter.default.removeObserver(screenObserver) }
        screenObserver = nil
        let gone = panels
        let views = overlays
        for overlay in views { overlay.teardown() }
        for panel in gone { panel.orderOut(nil) }
        panels = []
        overlays = []
        // The views are let go on the next turn: this may run inside one of their own event handlers
        DispatchQueue.main.async {
            for panel in gone { panel.contentView = nil }
            _ = views.count
        }
        announceClosed()
    }

    private func announceClosed() {
        let done = whenClosed
        whenClosed = []
        done.forEach { $0() }
    }
}
