import CoreGraphics
import Foundation

/// What a drag is doing (from one press to release on the overlay); `noDrag` = no drag
enum DragOp {
    case noDrag, newSel, move, resize, draw
}

/// The cursor over the canvas (the view turns it into an NSCursor; `tool` = the small icon of the current drawing tool)
enum CursorKind {
    case arrow, hand, tool, sizeAll, sizeNWSE, sizeNESW, sizeNS, sizeWE
}

/// What the state machine needs the overlay view to do: draw, open and close the two input boxes, focus. The view is the overlay's content
/// view; in unit tests it is a fake
protocol OverlayView: AnyObject {
    /// Redraw the outline, the dimmed area, the handles and the toolbar (the note box follows if it is open)
    func refresh()

    /// Redraw only the marks (called on every frame of a drag-draw, so it must not re-lay out the toolbar)
    func redrawMarks()

    func setCursor(_ cursor: CursorKind)

    /// Open the note box (the title and category come from the state machine), put text in it first, and give it the keyboard
    func openNoteBox(_ text: String)

    func closeNoteBox()

    /// The note box's category changed
    func paintNote()

    /// While the note box is open, this note gained or lost a place, or the tool changed and marking continues: the "N marks" in the title
    /// follows, and the keyboard returns to the note box
    func showNotePlaces()

    /// The text currently in the note box (not saved yet)
    var noteDraft: String { get }

    /// Open the text box at `textAt` (empty, `textSize` font size, current color) and give it the keyboard
    func openTextBox()

    func closeTextBox()

    /// The font size or color changed while the text box is open
    func restyleText()

    /// The text currently in the text box (not finished yet)
    var textDraft: String { get }

    /// The top-left corner of the first character in the text box (points in this layer): the finished text is drawn here, so its position
    /// after compositing matches where it was typed
    var textOrigin: CGPoint { get }

    func activate()

    /// The keyboard returns to the overlay itself (after an input box closes)
    func focusSelf()

    /// Release the mouse if it is captured (the view calls `endOp` once more on release)
    func releaseMouse()

    /// The mouse position when it is on this display (points in this layer, not snapped); nil when it is on another display
    var cursorPosition: CGPoint? { get }

    /// A new note was left without a word and its marks stayed as drawings (`first` = the first of them): the place for the one-time hint
    /// about drawings
    func drawingsKept(_ first: Mark)
}

/// What the state machine asks the session (with several displays the selection can be on only one; see CaptureSession)
protocol OverlayHost: AnyObject {
    /// The selection is on this layer
    var isOwner: Bool { get }

    /// Some layer (possibly this one) has a selection
    var hasOwner: Bool { get }

    /// This layer starts selecting: the other layers go back to fully dark. Refused (returns false) if another layer has drawings
    func claim() -> Bool

    /// This layer stops selecting: all layers (including this one) go back to Idle
    func release()

    func focusOwner()

    func requestCancel()

    func finish(by way: CaptureEnding)
}

/// How a capture was finished (the log says it)
enum CaptureEnding: String {
    case copyKey = "copy key"
    case returnKey = "Return"
    case button = "button"
    case doubleClick = "double click"
}

/// The last color and thickness used (shared by displays and captures through `shared`; the color is also kept across restarts, see
/// CaptureSession.restoreToolColor).
/// Three sizes: line width, text font size, Pixelate brush width. Even the thinnest Pixelate size must cover a line of body text in one
/// stroke (16 px text with its ascenders and descenders is about 20): with a thinner brush the top and bottom halves of the text still show
final class ToolPrefs {
    /// The preset colors, in the order of the number keys 1–8 (same as MARK_COLORS in packages/core)
    static let colors: [MarkColor] = [
        MarkColor(hex: 0xff6a3d), MarkColor(hex: 0xff4d6d), MarkColor(hex: 0xffc233), MarkColor(hex: 0x3ddc84), MarkColor(hex: 0x5b8cff),
        MarkColor(hex: 0xb07cff), MarkColor(hex: 0x000000), MarkColor(hex: 0xffffff),
    ]
    /// The names of the preset colors (the options of the message markColor.name), matching `colors` one to one (same as MARK_COLOR_NAMES
    /// in packages/core)
    private static let names = ["orange", "red", "yellow", "green", "blue", "purple", "black", "white"]
    private static let lineSizes: [CGFloat] = [2, 4, 6]
    private static let textSizes: [CGFloat] = [14, 18, 24]
    private static let mosaicSizes: [CGFloat] = [20, 32, 56]

    static let shared = ToolPrefs()

    var color = ToolPrefs.colors[0]
    var sizeIndex: [Tool: Int] = [.text: 1, .mosaic: 1]

    /// What the mark color in Settings was when a color was chosen in the overlay. If Settings changes later, the new one wins: otherwise,
    /// after picking a color once, no later change to Settings → Annotations → Mark color would be recognized until the app restarts
    private var chosenOver: MarkColor?

    /// The name of a color: presets use their name (following the UI language), anything else (a mark color written by hand in the settings
    /// file) uses the hex value
    static func name(_ c: MarkColor) -> String {
        guard let i = colors.firstIndex(of: c) else { return c.hexText }
        return ShellText.t("markColor.name", ["color": names[i]])
    }

    static func sizes(_ t: Tool) -> [CGFloat] {
        switch t {
        case .text: return textSizes
        case .mosaic: return mosaicSizes
        default: return lineSizes
        }
    }

    func currentSize(_ t: Tool) -> CGFloat {
        ToolPrefs.sizes(t)[sizeIndex[t] ?? 0]
    }

    /// When an overlay opens: the mark color in Settings is `defaultColor`
    func start(_ defaultColor: MarkColor) {
        if chosenOver == defaultColor { return }
        color = defaultColor
        chosenOver = nil
    }

    /// A color was clicked on the sub-toolbar
    func choose(_ c: MarkColor, defaultColor: MarkColor) {
        color = c
        chosenOver = defaultColor
    }

    /// The Settings mark color at the time a color was chosen (nil = none chosen since the setting last changed): saved with the color so a
    /// restart keeps the same rule
    var chosenOverColor: MarkColor? { chosenOver }

    /// The color kept from an earlier run (see `chosenOverColor`); the next `start` decides whether it still applies
    func restore(_ c: MarkColor, over: MarkColor) {
        color = c
        chosenOver = over
    }
}

/// The state and transitions of the overlay on one display: selection, hover, drag, tool, marks, note box, text box, undo, right-click.
/// It does not touch AppKit views: when it needs to draw, open or close an input box, or move focus it calls
/// `OverlayView`, and for multi-display matters it asks `OverlayHost` (the session), so unit tests can run without a window
/// (OverlayStateMachineTests). Keep the order of calls to the view as is (state first or open the box first, release the mouse first or
/// finish up first). All coordinates are points in this layer, y pointing down; the press point is already snapped to physical pixels
/// (`OverlayGeometry.snap`)
final class OverlayStateMachine {
    let prefs: ToolPrefs

    /// The keys of the tools, the overall comment and undo, as they are in Settings → Keyboard Shortcuts
    let keys: CaptureKeys

    // Not owned: the overlay view owns this state machine (and the session the views), so owning them back would keep every capture's
    // frozen pictures alive after it ends
    private unowned let view: OverlayView
    private unowned let host: OverlayHost
    private let scale: CGFloat
    private let full: CGRect
    private let windows: [CGRect]
    private let defaultColor: MarkColor
    private let defaultCategory: String
    private let measure: TextMeasuring

    /// - Parameters:
    ///   - scale: pixels per point of this display
    ///   - windows: the windows on this display, topmost first
    ///   - measure: how big a text mark is (for hit testing)
    ///   - keys: the changeable keys as they are in Settings, read when the capture starts
    init(
        view: OverlayView, host: OverlayHost, scale: CGFloat, full: CGRect, windows: [CGRect], defaultColor: MarkColor,
        defaultCategory: String, prefs: ToolPrefs, measure: TextMeasuring = SystemTextMeasure(), keys: CaptureKeys = .standard
    ) {
        self.keys = keys
        self.view = view
        self.host = host
        self.scale = scale
        self.full = full
        self.windows = windows
        self.defaultColor = defaultColor
        self.defaultCategory = defaultCategory
        self.prefs = prefs
        self.measure = measure
    }

    /// Everything drawn, in drawing order, including deleted marks kept for undo (`Mark.removed`)
    private var all: [Mark] = []

    /// The marks on the screenshot (deleted ones left out)
    var marks: [Mark] { all.filter { !$0.removed } }

    /// nil = still choosing
    private(set) var sel: CGRect?

    private(set) var hover: CGRect?

    private(set) var tool: Tool = .noTool

    private(set) var overall = ""

    private(set) var overallCategory = "change"

    /// The category used by the last newly written note on this screenshot: the next one starts from it (like the main app, which remembers
    /// the last one per item)
    private var lastCategory: String?

    private(set) var op: DragOp = .noDrag

    /// The mark being drag-drawn (it enters `marks` only on release)
    private(set) var drawing: Mark?

    private var start = CGPoint.zero
    private var startSel = CGRect.zero
    private var downSel: CGRect?
    private var handle = -1
    private var moved = false

    // The small note box (the words for the AI)
    private(set) var noteOpen = false

    /// Which note the box is writing (its first place); nil with `noteOpen` = writing the overall comment
    private(set) var noteFor: Mark?

    /// The places marked after this note box opened (undo and Esc take these back)
    private var added: [Mark] = []

    /// How many places the note being written marks (0 for the overall comment)
    var notePlaces: Int {
        guard let lead = noteFor else { return 0 }
        return marks.filter { $0.head === lead }.count
    }

    /// While the note box is open and the note being written marks a place, clicking or drawing with these tools in the selection = this
    /// note gains another place and the box stays open (one comment covers several places without repeating it; ADR-0009).
    /// Pixelate and Text do not mark positions, so as before "click elsewhere = done writing"
    private static func marksPlace(_ t: Tool) -> Bool {
        t == .note || t == .rect || t == .ellipse || t == .arrow || t == .pen
    }

    /// The mark picked by a click: the colors on the sub-toolbar and the number keys 1–8 change this one, and Delete deletes it, while later
    /// drawings still use the color in `prefs` (like the main app, where 1–8 on a selected mark changes only that one). Once a note marks
    /// several places, clicking any one of them changes its color, so the note can say by color which place gets which change. nil =
    /// nothing picked
    private(set) var picked: Mark?

    /// Colors that were changed (restored on undo): `seq` is ordered together with the marks' `seq`, and undo undoes the later one first
    private var recolored: [(mark: Mark, was: MarkColor, seq: Int)] = []

    /// Marks deleted together in one step (a place, a whole note, a text): undo brings them back, ordered with the rest by `seq`
    private var removals: [(marks: [Mark], seq: Int)] = []

    /// The ordering of marks, color changes and deletions (`Mark.seq` and the `seq` of `recolored` / `removals` are taken from here)
    private var clock = 0

    /// The clock when this note box opened: while the box is open undo only undoes color changes and deletions made after this, and Esc /
    /// cancel restores all of them
    private var noteSince = 0

    private(set) var noteCategory = "change"

    // Text tool: text written directly on the image
    private(set) var textOpen = false

    private(set) var textAt = CGPoint.zero

    private(set) var textSize: CGFloat = 0

    /// There are drawings on this display: marks, an overall comment, or text typed in an input box and not yet saved. This locks the
    /// selection (it cannot be moved or re-selected with a right-click; its edges can still be dragged, but not past anything drawn, see
    /// `drawnExtent`), and another display cannot start selecting (unsaved typed text must count: switching displays would lose it)
    var locked: Bool { !marks.isEmpty || !overall.isEmpty || pendingText }

    private var pendingText: Bool {
        (textOpen && !view.textDraft.trimmedBothEnds.isEmpty) || (noteOpen && !view.noteDraft.trimmedBothEnds.isEmpty)
    }

    var hasNotes: Bool { marks.contains { $0.head.hasNote } || !overall.isEmpty || pendingText }

    /// Numbers must not be drawn outside this range (the selection)
    var keep: CGRect { sel ?? WPFRect.empty }

    /// The part that gets an outline and is not dimmed: the selection; while still choosing, the hovered window (none while another display
    /// is selecting)
    var shown: CGRect? {
        if let sel { return sel }
        return host.hasOwner && !host.isOwner ? nil : hover
    }

    /// The 8 handles: also after drawing (the edges can still be adjusted), but not while a note or text with words in it is being written
    /// (a click outside saves it instead)
    var handlesVisible: Bool { sel != nil && op != .newSel && !(locked && (noteOpen || textOpen)) }

    /// What has been drawn inside the selection, with its line width, arrowheads, text and number circles (points): when there are
    /// drawings, resizing the selection stops at it, so nothing drawn is cut off. Empty when nothing is drawn
    private func drawnExtent(_ sel: CGRect) -> CGRect {
        var drawn = WPFRect.empty
        for m in marks where !m.points.isEmpty { drawn = drawn.wpfUnion(m.extent(measure: measure)) }
        return drawn.wpfIsEmpty ? drawn : drawn.wpfIntersect(sel)
    }

    /// The handle a press here would drag (-1 = none): with no tool, the whole handle and edge zone; with a drawing tool, only the part
    /// outside the selection, since a drag that starts inside the box (its border line included) draws
    private func grabs(_ s: CGRect, _ p: CGPoint) -> Int {
        tool != .noTool && s.wpfContains(p) ? -1 : OverlayGeometry.hitHandle(s, p)
    }

    /// Outside the selection a handle comes before a mark: marks are inside, only their hit tolerance reaches out. Otherwise, once the edge
    /// has been pulled in up to a drawing, the outer half of the handle would pick that drawing and the edge could not be pulled out again
    private static func grabsBeforeMarks(_ s: CGRect, _ p: CGPoint) -> Int {
        s.wpfContains(p) ? -1 : OverlayGeometry.hitHandle(s, p)
    }

    /// The edges can be adjusted at any time, also after drawing (only so far that nothing drawn is cut off)
    private func startResize(_ s: CGRect, _ grabbed: Int) {
        handle = grabbed
        startSel = s
        resizeKeep = drawnExtent(s)
        op = .resize
    }

    /// What the edges may not be dragged past during this resize (set when it starts)
    private var resizeKeep = WPFRect.empty

    /// The toolbar hides while the selection is being dragged, moved or resized
    var toolbarVisible: Bool { sel != nil && !(op == .newSel || op == .move || op == .resize) }

    var magnifierVisible: Bool { op == .newSel || op == .resize || (sel == nil && !host.hasOwner) }

    // MARK: Mouse

    /// Left button down (p is already snapped to physical pixels). Returns true = a drag starts and the view must capture the mouse
    func down(_ p: CGPoint, clicks: Int) -> Bool {
        // Double-click on a drawing without a note: write a note for it (it gets a number). Anywhere else a double-click inside the frame
        // finishes
        if clicks == 2, !noteOpen, !textOpen, host.isOwner, let drawn = placeAt(p), drawn.lead == nil, !drawn.hasNote,
            Self.isDrawingKind(drawn.kind)
        {
            openNote(drawn, fromDrawing: true)
            pick(drawn)
            return false
        }
        if clicks == 2, let framed = sel, framed.wpfContains(p), host.isOwner {
            // Double-click inside the frame = finish (whatever tool is selected). If the first click just opened an empty numbered dot /
            // text box, drop it (saving an empty one = removing it).
            // If the first click placed a numbered dot while the note box was open: remove it, and the text being written is saved as usual
            // (cancelling here would lose the typed text together with this note)
            if noteOpen {
                if let last = lastAdded, last.kind == .note, last.points[0].wpfDistance(to: p) < 6 { _ = removeLastPlace() }
                commitNote(finishing: true)
            }
            commitText()
            host.finish(by: .doubleClick)
            return false
        }
        unpick()  // a click anywhere first drops the picked mark; if the click hits a mark it is picked again
        if noteOpen {
            // Hit one of this note's places: pick it (to change its color), keep the box open, and do not add a place
            if let mine = noteFor, host.isOwner, let place = placeAt(p), place.head === mine {
                pick(place)
                return false
            }
            // The note being written marks a place, a tool that can mark positions is selected, and the click is inside the selection (not
            // on another note's number): mark one more place and keep the box open
            if let lead = noteFor, Self.marksPlace(tool), let inside = sel, inside.wpfContains(p), host.isOwner {
                let hit = badgeAt(p)
                if hit == nil || hit === lead {
                    moved = false
                    start = p
                    downSel = sel
                    startMark(p)
                    return op != .noDrag
                }
            }
            commitNote()  // clicking outside = done writing
            return false
        }
        if textOpen {
            commitText()
            return false
        }
        if !host.claim() {
            // Another display already has drawings: give the keyboard back to that layer (otherwise Enter and the tool keys land on this
            // display, which has no selection, and do nothing)
            host.focusOwner()
            return false
        }
        moved = false
        start = p
        downSel = sel
        guard let s = sel else {
            op = .newSel
            return true
        }
        let outer = Self.grabsBeforeMarks(s, p)
        let grabbed = grabs(s, p)
        if outer >= 0 {
            startResize(s, outer)
        } else if let m = placeAt(p) {
            // Hit a mark: pick it. A number also opens its note (clicking a number = edit that note); a line only picks, so delete and the
            // color keys act on the mark instead of going into a note box (the main window picks a clicked mark the same way)
            if m.head.hasNote && badgePlaceAt(p) === m { openNote(m.head) }
            pick(m)
            return false
        } else if grabbed >= 0 {
            startResize(s, grabbed)
        } else if tool != .noTool && s.wpfContains(p) {
            startMark(p)
            // A numbered dot or text opens its input box on a single click, with no drag: do not capture the mouse. A capture nobody
            // releases would make this layer swallow later clicks on the toolbar and Finish
            // (symptom: after writing a note nothing responds, and the only way out is Esc, which loses all the notes)
            if op == .noDrag { return false }
        } else if !locked {
            startSel = s
            op = s.wpfContains(p) ? .move : .newSel
        } else {
            return false
        }
        return true
    }

    /// Mouse move (raw = points in this layer, not yet clamped to the screen or snapped). Returns the snapped point (the magnifier samples
    /// its pixel)
    @discardableResult
    func moveTo(_ raw: CGPoint, shift: Bool) -> CGPoint {
        let p = OverlayGeometry.snap(OverlayGeometry.clamp(raw, to: full), scale: scale)
        if p.wpfDistance(to: start) > 3 { moved = true }
        switch op {
        case .noDrag:
            updateHover(p)
            view.setCursor(cursorAt(p))
        case .newSel:
            if moved {
                sel = WPFRect.spanning(start, p)
                view.refresh()
            }
        case .move:
            let d = p.wpfVector(from: start)
            var r = startSel
            r.origin.x = clampValue(r.origin.x + d.dx, full.wpfLeft, full.wpfRight - r.size.width)
            r.origin.y = clampValue(r.origin.y + d.dy, full.wpfTop, full.wpfBottom - r.size.height)
            sel = r
            view.refresh()
        case .resize:
            sel = OverlayGeometry.resized(startSel, handle, p, keep: resizeKeep)
            view.refresh()
        case .draw:
            extendMark(p, shift: shift)
        }
        return p
    }

    /// Ends this drag: the left button was released, or the mouse capture was taken away (Cmd+Tab mid-drag, a system window popped up, so
    /// the release never arrives). Without handling the lost capture, `op` would stay in the dragging state: the selection or mark would
    /// follow the mouse without a button pressed, and the toolbar would not appear
    func endOp() {
        if op == .noDrag {
            view.releaseMouse()  // safety net: however it got captured, releasing the button always lets go
            return
        }
        let was = op
        op = .noDrag
        view.releaseMouse()  // this re-enters endOp, by which time op is already noDrag
        switch was {
        case .newSel where !moved:
            // No drag = a single click: if nothing is selected yet, select the hovered window (the whole display if none); if something is
            // selected, leave it
            sel = downSel ?? hover ?? full
        case .newSel, .resize:
            if let s = sel, s.wpfWidth < 4 || s.wpfHeight < 4 { sel = downSel ?? hover ?? full }
        case .draw:
            finishMark()
        case .noDrag, .move:
            break
        }
        if sel == nil { host.release() }
        view.refresh()
        if sel != nil { view.activate() }
    }

    /// Right button released
    func right() {
        // The left button is still down (mid-drag): ignore it. Acting on it would clear the selection, so the rectangle just dragged would
        // end up with no selection: no toolbar, and Enter could not finish
        if op != .noDrag { return }
        unpick()
        if noteOpen {
            cancelNote()
        } else if textOpen {
            commitText()
        } else if sel != nil && !locked {
            // Right-click = select again (as in other screenshot tools)
            sel = nil
            tool = .noTool
            host.release()
            hoverAtCursor()  // highlight the window under the mouse at once even if the mouse does not move (same as right after opening)
            view.refresh()
        } else if sel == nil && host.hasOwner {
            // Another display has the selection: a right-click here does not cancel (that would drop what is being done there at once,
            // with no warning), it only gives the keyboard back to that layer
            host.focusOwner()
        } else if sel == nil {
            host.requestCancel()  // nothing selected anywhere: cancel, as Esc
        }
    }

    /// The mouse moved to another display: remove this display's hover highlight (two displays would each light one at the same time).
    /// Ignored while dragging
    func mouseLeft() {
        if op != .noDrag || sel != nil || hover == nil { return }
        hover = nil
        view.refresh()
    }

    /// The mouse is resting on this display: highlight the window under it by its position without waiting for the mouse to move (otherwise
    /// it appears only after a movement)
    func hoverAtCursor() {
        if let c = view.cursorPosition { updateHover(OverlayGeometry.snap(OverlayGeometry.clamp(c, to: full), scale: scale)) }
    }

    /// While there is no selection yet, highlight the topmost window under the mouse (the whole display if none); a click selects it
    private func updateHover(_ p: CGPoint) {
        if sel != nil || host.hasOwner { return }
        let hit = windows.firstIndex { $0.wpfContains(p) }  // the first one from the top
        if let hit { hover = windows[hit] } else { hover = full }
        view.refresh()
    }

    private func cursorAt(_ p: CGPoint) -> CursorKind {
        guard let s = sel else { return .arrow }
        // The same order as `down`: the outer half of a handle, a mark (a hand: clicking picks it and edits its note), the rest of a handle.
        // While an input box is open there is no handle (a click saves what is being written), and only this note's places can be hit
        if !noteOpen && !textOpen, let outer = Self.sizeCursor(Self.grabsBeforeMarks(s, p)) { return outer }
        let overMark: Bool
        if noteOpen {
            if let mine = noteFor, let place = placeAt(p) { overMark = place.head === mine } else { overMark = false }
        } else {
            overMark = !textOpen && placeAt(p) != nil
        }
        if overMark { return .hand }
        if !noteOpen && !textOpen, let inner = Self.sizeCursor(grabs(s, p)) { return inner }
        // Drawing tools: the pointer becomes that tool's small icon (as in the main app), and the Pin tool shows a pin
        if tool != .noTool && s.wpfContains(p) { return .tool }
        if locked { return .arrow }
        return s.wpfContains(p) ? .sizeAll : .arrow
    }

    private static func sizeCursor(_ handle: Int) -> CursorKind? {
        switch handle {
        case 0, 4: return .sizeNWSE
        case 2, 6: return .sizeNESW
        case 1, 5: return .sizeNS
        case 3, 7: return .sizeWE
        default: return nil
        }
    }

    private func nudge(_ dx: CGFloat, _ dy: CGFloat) {
        guard let s = sel, !locked else { return }
        sel = OverlayGeometry.nudge(s, dx: dx, dy: dy, scale: scale, full: full)
        view.refresh()
    }

    // MARK: Several displays, cancelling

    /// Another display started selecting: this one goes back to fully dark, with no highlight
    func idle() {
        // An open empty note box or text box is closed along with it (one with text locks the selection, so it never gets here): left open,
        // they would stay on the dark display and swallow the first click after coming back.
        // closeNote / hideText are not called: they pull keyboard focus back to this layer, while the user is selecting on another display
        // right now
        noteOpen = false
        noteFor = nil
        added.removeAll()
        view.closeNoteBox()
        textOpen = false
        view.closeTextBox()
        sel = nil
        hover = nil
        all.removeAll()
        picked = nil
        recolored.removeAll()
        removals.removeAll()
        overall = ""
        tool = .noTool
        view.refresh()
    }

    /// On finish: the open note box and text box are committed first (a box left empty keeps its marks as drawings, without the hint: the
    /// overlay is closing)
    func commitOpenEdits() {
        if noteOpen { commitNote(finishing: true) }
        if textOpen { commitText() }
    }

    // MARK: Drawing marks

    private func startMark(_ p: CGPoint) {
        switch tool {
        case .text:
            openText(p)
            op = .noDrag
            return
        case .note:
            op = .noDrag
            if noteOpen, let lead = noteFor {
                // Mark one more place. If this note already has a numbered dot at almost the same spot (a double click), do not stack
                // another
                let stacked = marks.contains { $0.head === lead && $0.kind == .note && $0.points[0].wpfDistance(to: p) < 6 }
                if !stacked { addPlace(Mark(kind: .note, color: prefs.color, size: 2, points: [p], lead: lead)) }
                return
            }
            let pin = Mark(kind: .note, color: prefs.color, size: 2, points: [p])
            put(pin)
            view.redrawMarks()
            openNote(pin)
            return
        default:
            break
        }
        let m = Mark(kind: tool, color: prefs.color, size: prefs.currentSize(tool), points: [p])
        if tool == .rect || tool == .ellipse || tool == .arrow { m.points.append(p) }
        drawing = m
        op = .draw
    }

    private func extendMark(_ point: CGPoint, shift: Bool) {
        guard let m = drawing, let s = sel else { return }
        var p = CGPoint(x: clampValue(point.x, s.wpfLeft, s.wpfRight), y: clampValue(point.y, s.wpfTop, s.wpfBottom))
        switch m.kind {
        case .rect, .ellipse:
            // Shift: square / circle
            if shift { p = OverlayGeometry.squareCorner(m.points[0], p, sel: s) }
            m.points[1] = p
        case .arrow:
            m.points[1] = p
        default:
            if p.wpfDistance(to: m.points[m.points.count - 1]) >= 1.5 { m.points.append(p) }
        }
        view.redrawMarks()
    }

    private func finishMark() {
        let finished = drawing
        drawing = nil
        guard let m = finished, !m.isTiny else {
            view.redrawMarks()
            // A click inside the selection while the note box is open, without a drag: as before, clicking elsewhere = done writing
            if finished != nil && noteOpen { commitNote() }
            return
        }
        if noteOpen, let lead = noteFor {
            // Drawn while the note box is open: this note gains another place, and the box stays open and does not move
            m.lead = lead
            addPlace(m)
            return
        }
        put(m)
        view.redrawMarks()
        // After drawing a rectangle, ellipse, arrow or pen stroke: pop up the note box next to it. Leaving the box without a word (a click
        // elsewhere, Return, Finish) keeps the marks as drawings without a number; Esc / Cancel take them away (the same as in the main app).
        // A drawing is picked, recolored and deleted like any mark
        if Self.isDrawingKind(m.kind) { openNote(m) }
    }

    /// One more place marked while the note box is open: added to this note
    private func addPlace(_ m: Mark) {
        put(m)
        added.append(m)
        view.redrawMarks()
        view.showNotePlaces()
    }

    /// Adds a newly drawn mark (recording its order)
    private func put(_ m: Mark) {
        clock += 1
        m.seq = clock
        all.append(m)
    }

    /// Takes a mark out for good (the first one that is this very object)
    private func removeMark(_ m: Mark) {
        if let i = all.firstIndex(where: { $0 === m }) { all.remove(at: i) }
    }

    private func holds(_ m: Mark) -> Bool { all.contains { $0 === m } }

    /// The last place marked this time that is still on the screenshot (not deleted)
    private var lastAdded: Mark? { added.last { !$0.removed } }

    /// Removes the last place marked this time (undo, Option+Z in the note box). Returns false = nothing was marked this time
    @discardableResult
    private func removeLastPlace() -> Bool {
        guard let last = lastAdded else { return false }
        removeMark(last)
        added.removeAll { $0 === last }
        view.redrawMarks()
        view.showNotePlaces()
        return true
    }

    func undo() {
        if noteOpen {
            // First undo what was done while this box was open: the places marked, the colors changed and the places deleted, the later
            // one first; only when none is left cancel the note being written;
            // one more press is needed to undo the last mark (undoing while editing note 1 must not delete the last mark as well)
            if !undoStep(after: max(noteSince, lastAdded?.seq ?? 0)) && !removeLastPlace() { cancelNote() }
            keepPick()
            if noteOpen { view.showNotePlaces() }
            return
        }
        if textOpen {
            // Typing text: what gets undone is this text (undoing the previously drawn mark would leave this text in place, so that a click
            // anywhere afterwards would commit it)
            hideText()
            return
        }
        // The last action was a color change or a deletion (later than the last drawn mark): undo that
        let last = marks.last
        if undoStep(after: last?.seq ?? 0) {
            keepPick()
            return
        }
        if let last { removeMark(last) } else { overall = "" }
        keepPick()
        renumber()
        view.refresh()
    }

    /// Undoes the last color change or deletion if it is later than `after` (the last drawn mark, or the moment this note box opened).
    /// Returns false = nothing to undo. Steps on marks that are gone for good (undone, taken back with the note box) are skipped
    private func undoStep(after: Int) -> Bool {
        recolored.removeAll { r in !holds(r.mark) }
        removals.removeAll { r in !r.marks.allSatisfy(holds) }
        let color = recolored.last?.seq ?? 0
        let removal = removals.last?.seq ?? 0
        if max(color, removal) <= after { return false }
        if removal > color, let step = removals.popLast() {
            for m in step.marks { m.removed = false }
            renumber()
        } else if let step = recolored.popLast() {
            step.mark.color = step.was
        }
        view.refresh()
        return true
    }

    /// After an undo the picked mark is gone: it is no longer picked
    private func keepPick() {
        if let m = picked, m.removed || !holds(m) { unpick() }
    }

    /// Deletes these marks as one step that undo can bring back
    private func delete(_ gone: [Mark]) {
        if gone.isEmpty { return }
        for m in gone { m.removed = true }
        clock += 1
        removals.append((marks: gone, seq: clock))
    }

    /// Deletes a whole note (all its places), or a mark without a note (text, a numbered dot without words)
    private func deleteNote(_ head: Mark) {
        delete(all.filter { !$0.removed && $0.head === head })
    }

    /// The toolbar's Delete, or delete / forward delete on the overlay: deletes the picked mark. A place of a note with other places left
    /// takes only that place away and the note stays; its last place takes the note with it. While that note's box is open: a note not
    /// saved yet is simply cancelled, a saved one is deleted (the box closes). Undo brings it back
    func deletePicked() {
        guard let x = picked, !x.removed else { return }
        picked = nil
        let head = x.head
        let places = all.filter { !$0.removed && $0.head === head }.count
        if noteOpen && head === noteFor {
            if places > 1 {
                delete([x])
                view.redrawMarks()
                view.refresh()
                view.showNotePlaces()
                return
            }
            // A drawing whose box was opened by a double-click stays when the box is cancelled, so it is deleted after (undo brings it back)
            let saved = head.hasNote || noteOnDrawing
            cancelNote()
            if !saved { return }
            deleteNote(head)
            renumber()
            view.refresh()
            return
        }
        if noteOpen { commitNote() }  // not expected (a box only lets its own places be picked), but never delete under another note's box
        if places > 1 { delete([x]) } else { deleteNote(head) }
        renumber()
        view.refresh()
    }

    /// The marks to composite on finish: deleted ones left out. A note whose first place was deleted moves its text, category and number to
    /// its first remaining place, so the result is the same as if that place had been drawn first. Called once, when the overlay finishes
    func finished() -> [Mark] {
        for lead in all where lead.removed && lead.lead == nil {
            let rest = all.filter { !$0.removed && $0.lead === lead }
            guard let heir = rest.first else { continue }
            heir.lead = nil
            heir.note = lead.note
            heir.category = lead.category
            heir.number = lead.number
            for m in rest.dropFirst() { m.lead = heir }
        }
        return marks
    }

    private func pick(_ m: Mark) {
        picked = m
        view.refresh()  // draw a selection box on the mark, and the sub-toolbar switches to its color
    }

    private func unpick() {
        if picked == nil { return }
        picked = nil
        view.refresh()
    }

    private func renumber() {
        var n = 0
        // The number is kept on the first place, and the places marked afterwards draw the first place's number.
        // A note counts while any of its places is left: a deleted first place keeps the note's number for the others
        for m in all {
            if m.lead == nil && !m.note.isEmpty && all.contains(where: { !$0.removed && $0.head === m }) {
                n += 1
                m.number = n
            } else {
                m.number = 0
            }
        }
        view.redrawMarks()
    }

    /// Which note's number was hit (for a note with several places, any place's number is that note; returns the first place)
    private func badgeAt(_ p: CGPoint) -> Mark? {
        badgePlaceAt(p)?.head
    }

    /// Which place's number was hit (the note being written and not yet saved counts too: its number is already drawn)
    private func badgePlaceAt(_ p: CGPoint) -> Mark? {
        marks.last { m in
            (m.head.hasNote || m.head.pendingNumber > 0) && MarkPainter.badgeCenter(m, keepInside: keep).wpfDistance(to: p) <= 11
        }
    }

    /// Which mark was hit: numbers are drawn on top, so check numbers first, then lines and text (later ones are on top); Pixelate does not
    /// count (it has no color to change)
    private func placeAt(_ p: CGPoint) -> Mark? {
        if let number = badgePlaceAt(p) { return number }
        return marks.last { m in
            m.kind == .note
                ? MarkPainter.badgeCenter(m, keepInside: keep).wpfDistance(to: p) <= 11
                : m.hits(p, measure: measure)
        }
    }

    // MARK: Writing notes (the words for the AI)

    /// The marks that stay as drawings without a number when their note box is left without a word (a numbered dot without words goes away)
    private static func isDrawingKind(_ kind: Tool) -> Bool {
        kind == .rect || kind == .ellipse || kind == .arrow || kind == .pen
    }

    /// The open note box was opened on a drawing that already existed (double-click): Esc / Cancel leave the drawing as it was
    private var noteOnDrawing = false

    /// - Parameters:
    ///   - m: nil = overall comment
    ///   - fromDrawing: m is a drawing without a note that the user is now writing a note for
    private func openNote(_ m: Mark?, fromDrawing: Bool = false) {
        if noteOpen { commitNote() }  // switching to open another: the open one is committed first and its preview number is taken back
        picked = nil  // when opened by clicking a mark, the caller picks the hit place again afterwards
        noteOnDrawing = fromDrawing
        noteFor = m
        noteOpen = true
        added.removeAll()
        noteSince = clock
        if let m, !m.hasNote { m.pendingNumber = all.filter { $0.hasNote }.count + 1 }
        if let m, m.hasNote {
            noteCategory = m.category
        } else if m == nil && !overall.isEmpty {
            noteCategory = overallCategory
        } else {
            noteCategory = lastCategory ?? defaultCategory
        }
        view.openNoteBox(m?.note ?? overall)
        view.refresh()
    }

    /// A key pressed in the note box (the overlay's own keys give way first, see `press`). Returns true = handled, and the input box does
    /// not get it
    func noteKey(_ key: OverlayKey, _ mods: OverlayModifiers) -> Bool {
        if key == .enter && !mods.contains(.shift) {
            // Return and ⌘Return both save (a note on a screenshot is usually one sentence); Shift+Return inserts a line break
            commitNote()
            return true
        }
        if key == .escape {
            cancelNote()
            return true
        }
        if mods.contains(.option), let n = key.mainRowDigit, n >= 1, n <= 4 {
            setNoteCategory(Categories.keys[n - 1])
            return true
        }
        if mods.contains(.option) && key == .z {
            // remove the last place marked (same as Alt+Z in the main app's composer); if none was marked, do nothing and do not cancel the
            // whole note
            _ = removeLastPlace()
            return true
        }
        return false
    }

    func setNoteCategory(_ key: String) {
        noteCategory = key
        view.paintNote()
    }

    /// - Parameter finishing: committed because the capture is being finished: the overlay closes right after, so nothing is announced
    func commitNote(finishing: Bool = false) {
        if !noteOpen { return }
        let text = view.noteDraft.trimmedBothEnds
        if !text.isEmpty { lastCategory = noteCategory }
        if let m = noteFor {
            if text.isEmpty {
                // No text written to a new note: its lines and boxes stay as drawings without a number, each one on its own (a numbered dot
                // without words goes). A saved note whose text was all deleted is deleted with its places, as one step undo can bring back
                let saved = m.hasNote
                if !saved {
                    keepAsDrawings(m, announce: !finishing)
                    return
                }
                cancelNote()
                deleteNote(m)
                renumber()
                view.refresh()
                return
            }
            m.note = text
            m.category = noteCategory
        } else {
            overall = text
            overallCategory = noteCategory
        }
        closeNote()
    }

    func cancelNote() {
        if !noteOpen { return }
        // Everything done while this box was open is taken back: colors changed and places deleted are restored, places marked since are
        // removed, and a new note's own first mark goes too (a note not written has no marks, as in the main app); when editing a saved
        // note its original places and text stay as they were, and so does a drawing the box was opened for
        while undoStep(after: noteSince) {}
        for x in added { removeMark(x) }
        if let fresh = noteFor, !fresh.hasNote, !noteOnDrawing { removeMark(fresh) }
        closeNote()
    }

    /// A new note left without a word: its places become drawings without a number, each standing alone (picked, recolored and deleted one
    /// by one); places that are numbered dots go, since a dot without words says nothing. Colors and places changed while the box was open
    /// stay as they are now
    private func keepAsDrawings(_ head: Mark, announce: Bool) {
        var first: Mark?
        for x in all.filter({ !$0.removed && $0.head === head }) {
            if Self.isDrawingKind(x.kind) {
                x.lead = nil
                if first == nil { first = x }
            } else {
                removeMark(x)
            }
        }
        closeNote()
        if announce, let first { view.drawingsKept(first) }
    }

    private func closeNote() {
        noteOpen = false
        added.removeAll()
        picked = nil  // the picked mark is one of this note's places: once the box closes it is no longer picked (redrawn below)
        if let f = noteFor { f.pendingNumber = 0 }
        noteFor = nil
        view.closeNoteBox()
        renumber()
        view.refresh()
        view.focusSelf()
    }

    // MARK: Text tool (text written on the image)

    private func openText(_ p: CGPoint) {
        textAt = p
        textSize = prefs.currentSize(.text)
        textOpen = true
        view.openTextBox()
    }

    /// A key pressed in the text box: Esc means done (not cancel), and everything else goes to the input box (Return inserts a line break)
    func textKey(_ key: OverlayKey) -> Bool {
        if key != .escape { return false }
        commitText()
        return true
    }

    private func commitText() {
        if !textOpen { return }
        let text = view.textDraft.trimmedEnd
        if !text.trimmedBothEnds.isEmpty {
            put(Mark(kind: .text, color: prefs.color, size: textSize, points: [view.textOrigin], text: text))
        }
        hideText()
    }

    /// Closes the text box (finished text has already become a mark; on undo it just closes and keeps no text)
    private func hideText() {
        textOpen = false
        view.closeTextBox()
        view.redrawMarks()
        view.refresh()
        view.focusSelf()
    }

    // MARK: Keyboard, toolbar

    /// A key pressed on the overlay (the view gets it first, the input boxes after). Returns true = handled (swallowed); false = leave it
    /// to the input box / the system.
    /// - Parameters:
    ///   - key: the key when it is one of those that cannot be changed (by its place), nil for any other
    ///   - names: the key's names as the page writes them (`CaptureKeys.names`), tried in order: the keys that can be changed in Settings
    ///     go by these, and so do ⌘C, ⌘W and ⌘. (by the character typed, as the main window's ⌘ keys)
    ///
    /// One difference from the Windows shell: there Alt+F4 means cancel, as Esc, and it is handled before
    /// the input-box check because left to the system it would close only this layer without the session knowing, and Screen Capture could
    /// never open again. Alt+F4 means nothing on a Mac; ⌘W and ⌘. (command + period) do exactly that. ⌘Q is not handled: it stays with the
    /// system. The command table lists ⌘W, ⌘. and ⌘Q as taken on the Mac, so no changeable command has them
    func press(_ key: OverlayKey?, _ mods: OverlayModifiers, names: [String] = []) -> Bool {
        let name = names.first
        if name == "Ctrl+W" || name == "Ctrl+." {
            host.requestCancel()
            return true
        }
        if noteOpen || textOpen { return false }  // the input box handles it itself
        let shift = mods.contains(.shift)
        let plain = mods.isPlain
        switch key {
        case .escape? where picked != nil:
            unpick()  // first put down the picked mark; pressing again cancels the capture
        case .escape?:
            host.requestCancel()
        case .delete? where picked != nil && plain, .forwardDelete? where picked != nil && plain:
            deletePicked()  // same as the toolbar's Delete (and delete in the main app)
        case .digit(let n)? where plain && sel != nil && n >= 1 && n <= ToolPrefs.colors.count:
            setColor(ToolPrefs.colors[n - 1])  // same order as the colors on the sub-toolbar (same as 1–8 in the main app)
        case .keypad(let n)? where plain && sel != nil && n >= 1 && n <= ToolPrefs.colors.count:
            setColor(ToolPrefs.colors[n - 1])
        case .enter?:
            host.finish(by: .returnKey)  // works when the selection is on another display too (finish looks for the layer that has drawings)
        case .left?:
            nudge(shift ? -10 : -1, 0)
        case .right?:
            nudge(shift ? 10 : 1, 0)
        case .up?:
            nudge(0, shift ? -10 : -1)
        case .down?:
            nudge(0, shift ? 10 : 1)
        default:
            if name == "Ctrl+C" {
                host.finish(by: .copyKey)
                return true
            }
            // The keys that can be changed (Settings → Keyboard Shortcuts): the tools, the overall comment, undo. The overlay has no redo,
            // so ⇧⌘Z (redo in the main app) is not another undo: it is a different key name
            let command = keys.command(of: names)
            if command == "capture.undo" {
                undo()
            } else if command != nil && sel == nil {
                return false
            } else if command == "capture.whole" {
                openNote(nil)
            } else if let t = Self.toolOf(command) {
                chooseTool(t, toggle: false)
            } else {
                return false
            }
        }
        return true
    }

    /// The tool a command picks; nil for any other command
    private static func toolOf(_ command: String?) -> Tool? {
        switch command {
        case "capture.rect"?: return .rect
        case "capture.ellipse"?: return .ellipse
        case "capture.arrow"?: return .arrow
        case "capture.pen"?: return .pen
        case "capture.mosaic"?: return .mosaic
        case "capture.text"?: return .text
        case "capture.point"?: return .note
        default: return nil
        }
    }

    /// The "Overall comment" button on the toolbar: the open note box and text box are committed first (same as clicking a tool button),
    /// then the overall comment opens; if the overall comment is already open = commit and close (same as clicking the selected tool
    /// again). Opening it directly would lose the text of the note being written, and the newly drawn mark would keep its preview number
    /// while the copied image had no matching explanation
    func toggleOverall() {
        if noteOpen && noteFor == nil {
            commitNote()
            return
        }
        if noteOpen { commitNote() }
        commitText()
        openNote(nil)
    }

    /// - Parameter toggle: Clicking the already selected tool on the toolbar = put it down; a shortcut key always selects (as in the main
    /// app, pressing R repeatedly stays on Rectangle)
    func chooseTool(_ t: Tool, toggle: Bool = true) {
        let next: Tool = toggle && tool == t ? .noTool : t
        picked = nil  // picking up a tool means drawing something new (redrawn below)
        // While a note that marks a place is being written, switching to another tool that can mark positions keeps the box open and
        // continues marking with it (same as switching tools while the main app's composer is open); switching to anything else commits as
        // before
        let keepNote = noteOpen && noteFor != nil && Self.marksPlace(next)
        if noteOpen && !keepNote { commitNote() }
        if textOpen { commitText() }
        tool = next
        view.refresh()
        cursorAtPointer()
        if keepNote { view.showNotePlaces() }
    }

    /// The nth thickness was clicked on the sub-toolbar (for text, the font size)
    func setSize(_ index: Int) {
        prefs.sizeIndex[tool] = index
        if tool == .text && textOpen {
            textSize = prefs.currentSize(.text)
            view.restyleText()
        }
        view.refresh()
        cursorAtPointer()
    }

    /// A color was clicked on the sub-toolbar (or applied in its color picker) or 1–8 was pressed: with a mark picked only it changes
    /// (undoable), otherwise it sets the color for later drawings
    func setColor(_ c: MarkColor) {
        if let m = picked {
            if m.color != c {
                clock += 1
                recolored.append((mark: m, was: m.color, seq: clock))
                m.color = c
            }
            view.refresh()
            return
        }
        prefs.choose(c, defaultColor: defaultColor)
        // While typing text: the text in the input box changes color too (otherwise it would keep the old color and only change after being
        // committed)
        if textOpen { view.restyleText() }
        view.refresh()
        cursorAtPointer()
    }

    /// After the tool, thickness or color changes: the pointer changes at once even if the mouse is still (after pressing M to switch tools
    /// it would change only once the mouse moved). Ignored while dragging
    private func cursorAtPointer() {
        if op == .noDrag, let c = view.cursorPosition {
            view.setCursor(cursorAt(OverlayGeometry.snap(OverlayGeometry.clamp(c, to: full), scale: scale)))
        }
    }
}
