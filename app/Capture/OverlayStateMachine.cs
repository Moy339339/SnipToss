using System.Windows;
using System.Windows.Input;
using System.Windows.Media;

namespace SnipToss.App.Capture;

/// <summary>What a drag is doing (from one press to release on the overlay)</summary>
enum DragOp { None, NewSel, Move, Resize, Draw }

/// <summary>The cursor over the canvas (the window turns it into a WPF cursor; Tool = the small icon of the current drawing tool, see ToolCursors)</summary>
enum CursorKind { Arrow, Hand, Tool, SizeAll, SizeNWSE, SizeNESW, SizeNS, SizeWE }

/// <summary>What the state machine needs the overlay window to do: draw, open and close the two input boxes, focus. The window is CaptureOverlay; in unit tests it is a fake</summary>
interface IOverlayView
{
    /// <summary>Redraw the outline, the dimmed area, the handles and the toolbar (the note box follows if it is open)</summary>
    void Refresh();

    /// <summary>Redraw only the marks (called on every frame of a drag-draw, so it must not re-lay out the toolbar)</summary>
    void RedrawMarks();

    void SetCursor(CursorKind cursor);

    /// <summary>Open the note box (the title and category come from the state machine), put text in it first, and give it the keyboard</summary>
    void OpenNoteBox(string text);

    void CloseNoteBox();

    /// <summary>The note box's category changed</summary>
    void PaintNote();

    /// <summary>While the note box is open, this note gained or lost a place, or the tool changed and marking continues: the "N marks" in the title follows, and the keyboard returns to the note box</summary>
    void ShowNotePlaces();

    /// <summary>The text currently in the note box (not saved yet)</summary>
    string NoteDraft { get; }

    /// <summary>Open the text box at TextAt (empty, TextSize font size, current color) and give it the keyboard</summary>
    void OpenTextBox();

    void CloseTextBox();

    /// <summary>The font size or color changed while the text box is open</summary>
    void RestyleText();

    /// <summary>The text currently in the text box (not finished yet)</summary>
    string TextDraft { get; }

    /// <summary>The top-left corner of the first character in the text box (DIPs in this layer): the finished text is drawn here, so its position after compositing matches where it was typed</summary>
    Point TextOrigin { get; }

    void Activate();

    /// <summary>The keyboard returns to the overlay itself (after an input box closes)</summary>
    void FocusSelf();

    /// <summary>Release the mouse if it is captured (the window calls EndOp once more on release)</summary>
    void ReleaseMouse();

    /// <summary>The mouse position when it is on this display (DIPs in this layer, not snapped); null when it is on another display</summary>
    Point? CursorPosition { get; }

    /// <summary>A new note was left without a word and its marks stayed as drawings (first = the first of them): the place for the one-time hint about drawings</summary>
    void DrawingsKept(Mark first);
}

/// <summary>What the state machine asks the session (with several displays the selection can be on only one; see CaptureSession)</summary>
interface IOverlayHost
{
    /// <summary>The selection is on this layer</summary>
    bool IsOwner { get; }

    /// <summary>Some layer (possibly this one) has a selection</summary>
    bool HasOwner { get; }

    /// <summary>This layer starts selecting: the other layers go back to fully dark. Refused (returns false) if another layer has drawings</summary>
    bool Claim();

    /// <summary>This layer stops selecting: all layers (including this one) go back to Idle</summary>
    void Release();

    void FocusOwner();

    void RequestCancel();

    /// <summary>Finishes the capture: copies the screenshot, or in recording mode starts recording the selection</summary>
    void Finish(FinishedBy by);

    /// <summary>Whether the Ctrl+C being handled was sent by another program right after a drag, not pressed by the user (<see cref="StrayCopy"/>)</summary>
    bool CopyKeyIsStray { get; }

    /// <summary>
    /// What the capture makes, for every layer: a screenshot (false) or a recording of the selection (true). In recording mode the overlay only selects,
    /// so the keys of the drawing tools, the overall comment and undo do nothing
    /// </summary>
    bool RecordMode { get; }

    /// <summary>Recording is offered (Settings → Screen Capture). Off: no mode bar, and its key does nothing</summary>
    bool RecordingOn { get; }

    /// <summary>Switches the whole capture (every layer) to a screenshot or a recording; the session refuses a recording once something has been drawn</summary>
    void SetMode(bool record);
}

/// <summary>
/// The last color and thickness used (shared by displays and captures through <see cref="Shared"/>; the color is also kept across restarts, see CaptureSession.RestoreToolColor).
/// Three sizes: line width, text font size, Pixelate brush width. Even the thinnest Pixelate size must cover a line of body text in one stroke (16 px text with its ascenders and descenders is about 20):
/// it used to be 12 / 20 / 32, and with the thinnest size the top and bottom halves of the text still showed
/// </summary>
sealed class ToolPrefs
{
    /// <summary>The preset colors, in the order of the number keys 1–8 (same as MARK_COLORS in packages/core)</summary>
    public static readonly Color[] Colors = [Rgb(0xff6a3d), Rgb(0xff4d6d), Rgb(0xffc233), Rgb(0x3ddc84), Rgb(0x5b8cff), Rgb(0xb07cff), Rgb(0x000000), Rgb(0xffffff)];
    /// <summary>The names of the preset colors (the options of the message markColor.name), matching Colors one to one (same as MARK_COLOR_NAMES in packages/core)</summary>
    static readonly string[] Names = ["orange", "red", "yellow", "green", "blue", "purple", "black", "white"];
    static readonly double[] LineSizes = [2, 4, 6], TextSizes = [14, 18, 24], MosaicSizes = [20, 32, 56];

    // Placed after Colors: static fields initialize in the order written, and creating one needs Colors[0]
    public static readonly ToolPrefs Shared = new();

    public Color Color = Colors[0];
    public readonly Dictionary<Tool, int> SizeIndex = new() { [Tool.Text] = 1, [Tool.Mosaic] = 1 };

    /// <summary>
    /// What the mark color in Settings was when a color was chosen in the overlay. If Settings changes later, the new one wins: after picking a color once,
    /// no later change to Settings → Annotations → Mark color was recognized by the overlay until the app restarted
    /// </summary>
    Color? chosenOver;

    /// <summary>The name of a color: presets use their name (following the UI language), anything else (a mark color written by hand in the settings file) uses the hex value</summary>
    public static string Name(Color c)
    {
        var i = Array.IndexOf(Colors, c);
        return i < 0 ? $"#{c.R:x2}{c.G:x2}{c.B:x2}" : Locale.T("markColor.name", ("color", Names[i]));
    }

    public static double[] Sizes(Tool t) => t == Tool.Text ? TextSizes : t == Tool.Mosaic ? MosaicSizes : LineSizes;

    public double CurrentSize(Tool t) => Sizes(t)[SizeIndex.GetValueOrDefault(t)];

    /// <summary>When an overlay opens: the mark color in Settings is defaultColor</summary>
    public void Start(Color defaultColor)
    {
        if (chosenOver == defaultColor) return;
        Color = defaultColor;
        chosenOver = null;
    }

    /// <summary>A color was clicked on the sub-toolbar</summary>
    public void Choose(Color c, Color defaultColor)
    {
        Color = c;
        chosenOver = defaultColor;
    }

    /// <summary>The Settings mark color at the time a color was chosen (null = none chosen since the setting last changed): saved with the color so a restart keeps the same rule</summary>
    public Color? ChosenOver => chosenOver;

    /// <summary>The color kept from an earlier run (see <see cref="ChosenOver"/>); the next <see cref="Start"/> decides whether it still applies</summary>
    public void Restore(Color color, Color over)
    {
        Color = color;
        chosenOver = over;
    }

    static Color Rgb(int rgb) => Color.FromRgb((byte)(rgb >> 16), (byte)(rgb >> 8), (byte)rgb);
}

/// <summary>
/// The state and transitions of the overlay on one display (split out of CaptureOverlay): selection, hover, drag, tool, marks, note box, text box, undo, the warning before cancelling.
/// It does not touch WPF controls: when it needs to draw, open or close an input box, or move focus it calls <see cref="IOverlayView"/> (the overlay window), and for multi-display matters it asks <see cref="IOverlayHost"/> (the session),
/// so unit tests can run without a window (tests/AppTests/OverlayStateMachineTests.cs). Keep the order of calls to the window as is (state first or open the box first, release the mouse first or finish up first).
/// All coordinates are DIPs in this layer; the press point is already snapped to physical pixels (<see cref="OverlayGeometry.Snap"/>)
/// </summary>
sealed class OverlayStateMachine(
    IOverlayView view,
    IOverlayHost host,
    double scale,
    Rect full,
    List<Rect> windows,
    Color defaultColor,
    string defaultCategory,
    ToolPrefs prefs,
    CaptureKeys? keys = null
)
{
    public ToolPrefs Prefs { get; } = prefs;

    /// <summary>The keys of the tools, the overall comment and undo, as they are in Settings → Keyboard Shortcuts</summary>
    public CaptureKeys Keys { get; } = keys ?? CaptureKeys.Default;

    /// <summary>Everything drawn, in drawing order, including deleted marks kept for undo (<see cref="Mark.Removed"/>)</summary>
    readonly List<Mark> marks = [];

    /// <summary>The marks on the screenshot (deleted ones left out)</summary>
    public IReadOnlyList<Mark> Marks => marks.Where(m => !m.Removed).ToList();

    /// <summary>null = still choosing</summary>
    public Rect? Sel { get; private set; }

    public Rect? Hover { get; private set; }

    public Tool Tool { get; private set; } = Tool.None;

    public string Overall { get; private set; } = "";

    public string OverallCategory { get; private set; } = "change";

    /// <summary>The category used by the last newly written note on this screenshot: the next one starts from it (like the main app, which remembers the last one per item)</summary>
    string? lastCategory;

    public DragOp Op { get; private set; }

    /// <summary>The mark being drag-drawn (it enters Marks only on release)</summary>
    public Mark? Drawing { get; private set; }

    Point start;
    Rect startSel;
    Rect? downSel;
    int handle = -1;
    bool moved;

    // The small note box (the words for the AI)
    public bool NoteOpen { get; private set; }

    /// <summary>Which note the box is writing (its first place); null with NoteOpen = writing the overall comment</summary>
    public Mark? NoteFor { get; private set; }

    /// <summary>The places marked after this note box opened (undo and Esc take these back)</summary>
    readonly List<Mark> added = [];

    /// <summary>How many places the note being written marks (0 for the overall comment)</summary>
    public int NotePlaces => NoteFor is { } lead ? marks.Count(m => !m.Removed && m.Head == lead) : 0;

    /// <summary>
    /// While the note box is open and the note being written marks a place, clicking or drawing with these tools in the selection = this note gains another place and the box stays open (one comment covers several places without repeating it; ADR-0009).
    /// Pixelate and Text do not mark positions, so as before "click elsewhere = done writing"
    /// </summary>
    static bool MarksPlace(Tool t) => t is Tool.Note or Tool.Rect or Tool.Ellipse or Tool.Arrow or Tool.Pen;

    /// <summary>
    /// The mark picked by a click: the colors on the sub-toolbar and the number keys 1–6 change this one, while later drawings still use the color in Prefs (like the main app, where 1–6 on a selected mark changes only that one).
    /// Once a note marks several places, clicking any one of them changes its color, so the note can say by color which place gets which change. null = nothing picked
    /// </summary>
    public Mark? Picked { get; private set; }

    /// <summary>Colors that were changed (restored on undo): Seq is ordered together with the marks' Seq, and undo undoes the later one first</summary>
    readonly List<(Mark Mark, Color Was, int Seq)> recolored = [];

    /// <summary>Marks deleted together in one step (a place, a whole note, a text): undo brings them back, ordered with the rest by Seq</summary>
    readonly List<(List<Mark> Marks, int Seq)> removals = [];

    /// <summary>The ordering of marks, color changes and deletions (Mark.Seq and the Seq of recolored / removals are taken from here)</summary>
    int clock;

    /// <summary>The clock when this note box opened: while the box is open undo only undoes color changes and deletions made after this, and Esc / cancel restores all of them</summary>
    int noteSince;

    public string NoteCategory { get; private set; } = "change";

    // Text tool: text written directly on the image
    public bool TextOpen { get; private set; }

    public Point TextAt { get; private set; }

    public double TextSize { get; private set; }


    /// <summary>
    /// There are drawings on this display: marks, an overall comment, or text typed in an input box and not yet saved. This locks the selection (it cannot be moved or re-selected with a right-click;
    /// its edges can still be dragged, but not past anything drawn, see <see cref="DrawnExtent"/>),
    /// another display cannot start selecting, and cancelling warns once first (unsaved typed text used to not count: switching displays or clicking × lost it at once)
    /// </summary>
    public bool Locked => marks.Any(m => !m.Removed) || Overall.Length > 0 || PendingText;

    bool PendingText => (TextOpen && view.TextDraft.Trim().Length > 0) || (NoteOpen && view.NoteDraft.Trim().Length > 0);

    public bool HasNotes => marks.Any(m => !m.Removed && m.Head.HasNote) || Overall.Length > 0 || PendingText;

    /// <summary>Numbers must not be drawn outside this range (the selection)</summary>
    public Rect Keep => Sel ?? Rect.Empty;

    /// <summary>The part that gets an outline and is not dimmed: the selection; while still choosing, the hovered window (none while another display is selecting)</summary>
    public Rect? Shown => Sel ?? (host.HasOwner && !host.IsOwner ? null : Hover);

    /// <summary>The 8 handles: also after drawing (the edges can still be adjusted), but not while a note or text with words in it is being written (a click outside saves it instead)</summary>
    public bool HandlesVisible => Sel is not null && Op != DragOp.NewSel && !(Locked && (NoteOpen || TextOpen));

    /// <summary>
    /// What has been drawn inside the selection, with its line width, arrowheads and text (DIPs): when there are drawings, resizing the selection stops at it, so nothing drawn is cut off.
    /// Empty when nothing is drawn
    /// </summary>
    Rect DrawnExtent(Rect sel)
    {
        var all = Rect.Empty;
        foreach (var m in marks)
            if (!m.Removed && m.Points.Count > 0) all.Union(m.Extent);
        return all.IsEmpty ? all : Rect.Intersect(all, sel);
    }

    /// <summary>
    /// The handle a press here would drag (-1 = none): with no tool, the whole handle and edge zone; with a drawing tool, only the part outside the selection,
    /// since a drag that starts inside the box (its border line included) draws
    /// </summary>
    int Grabs(Rect s, Point p) => Tool != Tool.None && s.Contains(p) ? -1 : OverlayGeometry.HitHandle(s, p);

    /// <summary>
    /// Outside the selection a handle comes before a mark: marks are inside, only their hit tolerance reaches out. Otherwise, once the edge has been pulled in up to a drawing,
    /// the outer half of the handle would pick that drawing and the edge could not be pulled out again
    /// </summary>
    static int GrabsBeforeMarks(Rect s, Point p) => s.Contains(p) ? -1 : OverlayGeometry.HitHandle(s, p);

    /// <summary>The edges can be adjusted at any time, also after drawing (only so far that nothing drawn is cut off)</summary>
    void StartResize(Rect s, int grabbed)
    {
        handle = grabbed;
        startSel = s;
        resizeKeep = DrawnExtent(s);
        Op = DragOp.Resize;
    }

    /// <summary>What the edges may not be dragged past during this resize (set when it starts)</summary>
    Rect resizeKeep = Rect.Empty;

    /// <summary>The toolbar hides while the selection is being dragged, moved or resized</summary>
    public bool ToolbarVisible => Sel is not null && Op is not (DragOp.NewSel or DragOp.Move or DragOp.Resize);

    public bool MagnifierVisible => Op is DragOp.NewSel or DragOp.Resize || (Sel is null && !host.HasOwner);

    // ---------- Mouse ----------

    /// <summary>Left button down (p is already snapped to physical pixels). Returns true = a drag starts and the window must capture the mouse</summary>
    public bool Down(Point p, int clicks)
    {
        // Double-click on a drawing without a note: write a note for it (it gets a number). Anywhere else a double-click inside the frame finishes
        if (clicks == 2 && !NoteOpen && !TextOpen && host.IsOwner && PlaceAt(p) is { Lead: null, HasNote: false } drawn && IsDrawingKind(drawn.Kind))
        {
            OpenNote(drawn, fromDrawing: true);
            Pick(drawn);
            return false;
        }
        if (clicks == 2 && Sel is { } framed && framed.Contains(p) && host.IsOwner)
        {
            // Double-click inside the frame = finish (whatever tool is selected). If the first click just opened an empty numbered dot / text box, drop it (saving an empty one = removing it).
            // If the first click placed a numbered dot while the note box was open: remove it, and the text being written is saved as usual (it used to cancel here, so a double-click-to-finish with the box open lost the typed text together with this note)
            if (NoteOpen)
            {
                if (LastAdded is { Kind: Tool.Note } last && (last.Points[0] - p).Length < 6) RemoveLastPlace();
                CommitNote(finishing: true);
            }
            CommitText();
            host.Finish(FinishedBy.DoubleClick);
            return false;
        }
        Unpick(); // a click anywhere first drops the picked mark; if the click hits a mark it is picked again
        if (NoteOpen)
        {
            // Hit one of this note's places: pick it (to change its color), keep the box open, and do not add a place
            if (NoteFor is { } mine && host.IsOwner && PlaceAt(p) is { } place && place.Head == mine)
            {
                Pick(place);
                return false;
            }
            // The note being written marks a place, a tool that can mark positions is selected, and the click is inside the selection (not on another note's number): mark one more place and keep the box open
            if (NoteFor is { } lead && MarksPlace(Tool) && Sel is { } open && open.Contains(p) && host.IsOwner && (BadgeAt(p) is not { } hit || hit == lead))
            {
                moved = false;
                start = p;
                downSel = Sel;
                StartMark(p);
                return Op != DragOp.None;
            }
            CommitNote(); // clicking outside = done writing
            return false;
        }
        if (TextOpen)
        {
            CommitText();
            return false;
        }
        if (!host.Claim())
        {
            // Another display already has drawings: give the keyboard back to that layer (otherwise Enter and the tool keys land on this display, which has no selection, and do nothing)
            host.FocusOwner();
            return false;
        }
        moved = false;
        start = p;
        downSel = Sel;
        if (Sel is not { } s)
        {
            Op = DragOp.NewSel;
        }
        else if (GrabsBeforeMarks(s, p) is var outer and >= 0)
        {
            StartResize(s, outer);
        }
        else if (PlaceAt(p) is { } m)
        {
            // Hit a mark: pick it. A number also opens its note (clicking a number = edit that note); a line only picks, so Delete / Backspace and
            // the color keys act on the mark instead of going into a note box (the main window picks a clicked mark the same way)
            if (m.Head.HasNote && BadgePlaceAt(p) == m) OpenNote(m.Head);
            Pick(m);
            return false;
        }
        else if (Grabs(s, p) is var grabbed and >= 0)
        {
            StartResize(s, grabbed);
        }
        else if (Tool != Tool.None && s.Contains(p))
        {
            StartMark(p);
            // A numbered dot or text opens its input box on a single click, with no drag: do not capture the mouse. A capture nobody releases would make this layer swallow later clicks on the toolbar and Finish
            // (symptom: after writing a note nothing responds, and the only way out is Esc, which loses all the notes)
            if (Op == DragOp.None) return false;
        }
        else if (!Locked)
        {
            startSel = s;
            Op = s.Contains(p) ? DragOp.Move : DragOp.NewSel;
        }
        else
        {
            return false;
        }
        return true;
    }

    /// <summary>Mouse move (raw = DIPs in this layer, not yet clamped to the screen or snapped). Returns the snapped point (the magnifier samples its pixel)</summary>
    public Point MoveTo(Point raw, bool shift)
    {
        var p = OverlayGeometry.Snap(OverlayGeometry.Clamp(raw, full), scale);
        if ((p - start).Length > 3) moved = true;
        switch (Op)
        {
            case DragOp.None:
                UpdateHover(p);
                view.SetCursor(CursorAt(p));
                break;
            case DragOp.NewSel:
                if (!moved) break;
                Sel = new Rect(start, p);
                view.Refresh();
                break;
            case DragOp.Move:
                var d = p - start;
                var r = startSel;
                r.X = Math.Clamp(r.X + d.X, full.Left, full.Right - r.Width);
                r.Y = Math.Clamp(r.Y + d.Y, full.Top, full.Bottom - r.Height);
                Sel = r;
                view.Refresh();
                break;
            case DragOp.Resize:
                Sel = OverlayGeometry.Resized(startSel, handle, p, resizeKeep);
                view.Refresh();
                break;
            case DragOp.Draw:
                ExtendMark(p, shift);
                break;
        }
        return p;
    }

    /// <summary>
    /// Ends this drag: the left button was released, or the mouse capture was taken away (Alt+Tab mid-drag, a system window popped up, so the release never arrives).
    /// It used to be unhandled when the capture was lost, leaving Op stuck in the dragging state: the selection or mark followed the mouse without a button pressed, and the toolbar did not appear
    /// </summary>
    public void EndOp()
    {
        if (Op == DragOp.None)
        {
            view.ReleaseMouse(); // safety net: however it got captured, releasing the button always lets go
            return;
        }
        var was = Op;
        Op = DragOp.None;
        view.ReleaseMouse(); // this re-enters EndOp, by which time Op is already None
        switch (was)
        {
            case DragOp.NewSel when !moved:
                // No drag = a single click: if nothing is selected yet, select the hovered window (the whole display if none); if something is selected, leave it
                Sel = downSel ?? Hover ?? full;
                break;
            case DragOp.NewSel or DragOp.Resize:
                if (Sel is { } s && (s.Width < 4 || s.Height < 4)) Sel = downSel ?? Hover ?? full;
                break;
            case DragOp.Draw:
                FinishMark();
                break;
        }
        if (Sel is null) host.Release();
        view.Refresh();
        if (Sel is not null) view.Activate();
    }

    /// <summary>Right button released</summary>
    public void Right()
    {
        // The left button is still down (mid-drag): ignore it. It used to clear the selection, so the rectangle just dragged ended up with no selection: no toolbar, and Enter could not finish
        if (Op != DragOp.None) return;
        Unpick();
        if (NoteOpen) CancelNote();
        else if (TextOpen) CommitText();
        else if (Sel is not null && !Locked)
        {
            // Right-click = select again (as in other screenshot tools)
            Sel = null;
            Tool = Tool.None;
            host.Release();
            HoverAtCursor(); // highlight the window under the mouse at once even if the mouse does not move (same as right after opening)
            view.Refresh();
        }
        else if (Sel is null && host.HasOwner)
        {
            // Another display has the selection: a right-click here does not cancel (that would drop what is being done there at once, with no warning), it only gives the keyboard back to that layer
            host.FocusOwner();
        }
        else if (Sel is null)
        {
            host.RequestCancel(); // nothing selected anywhere: cancel, as Esc
        }
    }

    /// <summary>The mouse moved to another display: remove this display's hover highlight (two displays used to each light one at the same time). Ignored while dragging</summary>
    public void MouseLeft()
    {
        if (Op != DragOp.None || Sel is not null || Hover is null) return;
        Hover = null;
        view.Refresh();
    }

    /// <summary>The mouse is resting on this display: highlight the window under it by its position without waiting for the mouse to move (it used to appear only after a movement)</summary>
    public void HoverAtCursor()
    {
        if (view.CursorPosition is { } c) UpdateHover(OverlayGeometry.Snap(OverlayGeometry.Clamp(c, full), scale));
    }

    /// <summary>While there is no selection yet, highlight the topmost window under the mouse (the whole display if none); a click selects it</summary>
    void UpdateHover(Point p)
    {
        if (Sel is not null || host.HasOwner) return;
        var hit = windows.FindIndex(r => r.Contains(p)); // the first one from the top
        Hover = hit >= 0 ? windows[hit] : full;
        view.Refresh();
    }

    CursorKind CursorAt(Point p)
    {
        if (Sel is not { } s) return CursorKind.Arrow;
        // The same order as Down: the outer half of a handle, a mark (a hand: clicking picks it and edits its note), the rest of a handle.
        // While an input box is open there is no handle (a click saves what is being written), and only this note's places can be hit
        if (!NoteOpen && !TextOpen && SizeCursor(GrabsBeforeMarks(s, p)) is { } outer) return outer;
        if (NoteOpen ? NoteFor is { } mine && PlaceAt(p)?.Head == mine : !TextOpen && PlaceAt(p) is not null) return CursorKind.Hand;
        if (!NoteOpen && !TextOpen && SizeCursor(Grabs(s, p)) is { } inner) return inner;
        // Drawing tools: the pointer becomes that tool's small icon (as in the main app), and the Pin tool shows a pin
        if (Tool != Tool.None && s.Contains(p)) return CursorKind.Tool;
        if (Locked) return CursorKind.Arrow;
        return s.Contains(p) ? CursorKind.SizeAll : CursorKind.Arrow;
    }

    static CursorKind? SizeCursor(int handle) => handle switch
    {
        0 or 4 => CursorKind.SizeNWSE,
        2 or 6 => CursorKind.SizeNESW,
        1 or 5 => CursorKind.SizeNS,
        3 or 7 => CursorKind.SizeWE,
        _ => null,
    };

    void Nudge(double dx, double dy)
    {
        if (Sel is not { } s || Locked) return;
        Sel = OverlayGeometry.Nudge(s, dx, dy, scale, full);
        view.Refresh();
    }

    // ---------- Several displays, cancelling ----------

    /// <summary>Another display started selecting: this one goes back to fully dark, with no highlight</summary>
    public void Idle()
    {
        // An open empty note box or text box is closed along with it (one with text locks the selection, so it never gets here): they used to stay on the dark display and swallow the first click after coming back.
        // CloseNote / HideText are not called: they pull keyboard focus back to this layer, while the user is selecting on another display right now
        NoteOpen = false;
        NoteFor = null;
        added.Clear();
        view.CloseNoteBox();
        TextOpen = false;
        view.CloseTextBox();
        Sel = null;
        Hover = null;
        marks.Clear();
        Picked = null;
        recolored.Clear();
        removals.Clear();
        Overall = "";
        Tool = Tool.None;
        view.Refresh();
    }

    /// <summary>On finish: the open note box and text box are committed first (a box left empty keeps its marks as drawings, without the hint: the overlay is closing)</summary>
    public void CommitOpenEdits()
    {
        if (NoteOpen) CommitNote(finishing: true);
        if (TextOpen) CommitText();
    }

    // ---------- Drawing marks ----------

    void StartMark(Point p)
    {
        switch (Tool)
        {
            case Tool.Text:
                OpenText(p);
                Op = DragOp.None;
                return;
            case Tool.Note:
                Op = DragOp.None;
                if (NoteOpen && NoteFor is { } lead)
                {
                    // Mark one more place. If this note already has a numbered dot at almost the same spot (a double click), do not stack another
                    if (!marks.Any(x => !x.Removed && x.Head == lead && x.Kind == Tool.Note && (x.Points[0] - p).Length < 6))
                        AddPlace(new Mark { Kind = Tool.Note, Color = Prefs.Color, Size = 2, Points = [p], Lead = lead });
                    return;
                }
                var pin = new Mark { Kind = Tool.Note, Color = Prefs.Color, Size = 2, Points = [p] };
                Put(pin);
                view.RedrawMarks();
                OpenNote(pin);
                return;
        }
        var m = new Mark { Kind = Tool, Color = Prefs.Color, Size = Prefs.CurrentSize(Tool), Points = [p] };
        if (Tool is Tool.Rect or Tool.Ellipse or Tool.Arrow) m.Points.Add(p);
        Drawing = m;
        Op = DragOp.Draw;
    }

    void ExtendMark(Point p, bool shift)
    {
        if (Drawing is not { } m || Sel is not { } s) return;
        p = new Point(Math.Clamp(p.X, s.Left, s.Right), Math.Clamp(p.Y, s.Top, s.Bottom));
        switch (m.Kind)
        {
            case Tool.Rect or Tool.Ellipse:
                // Shift: square / circle
                if (shift) p = OverlayGeometry.SquareCorner(m.Points[0], p, s);
                m.Points[1] = p;
                break;
            case Tool.Arrow:
                m.Points[1] = p;
                break;
            default:
                if ((p - m.Points[^1]).Length >= 1.5) m.Points.Add(p);
                break;
        }
        view.RedrawMarks();
    }

    void FinishMark()
    {
        var m = Drawing;
        Drawing = null;
        if (m is null || m.IsTiny)
        {
            view.RedrawMarks();
            // A click inside the selection while the note box is open, without a drag: as before, clicking elsewhere = done writing
            if (m is not null && NoteOpen) CommitNote();
            return;
        }
        if (NoteOpen && NoteFor is { } lead)
        {
            // Drawn while the note box is open: this note gains another place, and the box stays open and does not move
            m.Lead = lead;
            AddPlace(m);
            return;
        }
        Put(m);
        view.RedrawMarks();
        // After drawing a rectangle, ellipse, arrow or pen stroke: pop up the note box next to it. Leaving the box without a word (a click elsewhere, Enter, Finish) keeps the
        // marks as drawings without a number; Esc / Cancel take them away (the same as in the main app). A drawing is picked, recolored and deleted like any mark
        if (IsDrawingKind(m.Kind)) OpenNote(m);
    }

    /// <summary>One more place marked while the note box is open: added to this note</summary>
    void AddPlace(Mark m)
    {
        Put(m);
        added.Add(m);
        view.RedrawMarks();
        view.ShowNotePlaces();
    }

    /// <summary>Adds a newly drawn mark (recording its order)</summary>
    void Put(Mark m)
    {
        m.Seq = ++clock;
        marks.Add(m);
    }

    /// <summary>The last place marked this time that is still on the screenshot (not deleted)</summary>
    Mark? LastAdded => added.LastOrDefault(m => !m.Removed);

    /// <summary>Removes the last place marked this time (undo, Alt+Z in the note box). Returns false = nothing was marked this time</summary>
    bool RemoveLastPlace()
    {
        if (LastAdded is not { } last) return false;
        marks.Remove(last);
        added.Remove(last);
        view.RedrawMarks();
        view.ShowNotePlaces();
        return true;
    }

    public void Undo()
    {
        if (NoteOpen)
        {
            // First undo what was done while this box was open: the places marked, the colors changed and the places deleted, the later one first; only when none is left cancel the note being written;
            // one more press is needed to undo the last mark (undoing while editing note 1 used to delete the last mark as well)
            if (!UndoStep(Math.Max(noteSince, LastAdded?.Seq ?? 0)) && !RemoveLastPlace()) CancelNote();
            KeepPick();
            if (NoteOpen) view.ShowNotePlaces();
            return;
        }
        if (TextOpen)
        {
            // Typing text: what gets undone is this text (it used to undo the previously drawn mark, leaving this text in place so that a click anywhere afterwards would commit it)
            HideText();
            return;
        }
        // The last action was a color change or a deletion (later than the last drawn mark): undo that
        var last = marks.LastOrDefault(m => !m.Removed);
        if (UndoStep(last?.Seq ?? 0))
        {
            KeepPick();
            return;
        }
        if (last is not null) marks.Remove(last);
        else Overall = "";
        KeepPick();
        Renumber();
        view.Refresh();
    }

    /// <summary>
    /// Undoes the last color change or deletion if it is later than after (the last drawn mark, or the moment this note box opened). Returns false = nothing to undo.
    /// Steps on marks that are gone for good (undone, taken back with the note box) are skipped
    /// </summary>
    bool UndoStep(int after)
    {
        recolored.RemoveAll(r => !marks.Contains(r.Mark));
        removals.RemoveAll(r => !r.Marks.All(marks.Contains));
        var color = recolored.Count > 0 ? recolored[^1].Seq : 0;
        var removal = removals.Count > 0 ? removals[^1].Seq : 0;
        if (Math.Max(color, removal) <= after) return false;
        if (removal > color)
        {
            foreach (var m in removals[^1].Marks) m.Removed = false;
            removals.RemoveAt(removals.Count - 1);
            Renumber();
        }
        else
        {
            var (m, was, _) = recolored[^1];
            recolored.RemoveAt(recolored.Count - 1);
            m.Color = was;
        }
        view.Refresh();
        return true;
    }

    /// <summary>After an undo the picked mark is gone: it is no longer picked</summary>
    void KeepPick()
    {
        if (Picked is { } m && (m.Removed || !marks.Contains(m))) Unpick();
    }

    /// <summary>Deletes these marks as one step that undo can bring back</summary>
    void Delete(List<Mark> gone)
    {
        if (gone.Count == 0) return;
        foreach (var m in gone) m.Removed = true;
        removals.Add((gone, ++clock));
    }

    /// <summary>Deletes a whole note (all its places), or a mark without a note (text, a numbered dot without words)</summary>
    void DeleteNote(Mark head) => Delete(marks.Where(m => !m.Removed && m.Head == head).ToList());

    /// <summary>
    /// The toolbar's Delete, or Delete / Backspace on the overlay: deletes the picked mark. A place of a note with other places left takes only that place away and the note stays;
    /// its last place takes the note with it. While that note's box is open: a note not saved yet is simply cancelled, a saved one is deleted (the box closes). Undo brings it back
    /// </summary>
    public void DeletePicked()
    {
        if (Picked is not { } x || x.Removed) return;
        Picked = null;
        var head = x.Head;
        var places = marks.Count(m => !m.Removed && m.Head == head);
        if (NoteOpen && head == NoteFor)
        {
            if (places > 1)
            {
                Delete([x]);
                view.RedrawMarks();
                view.Refresh();
                view.ShowNotePlaces();
                return;
            }
            // A drawing whose box was opened by a double-click is kept by CancelNote (Esc leaves it as it was), so Delete must still delete it, as one step undo brings back
            var saved = head.HasNote || noteOnDrawing;
            CancelNote();
            if (!saved) return;
            DeleteNote(head);
            Renumber();
            view.Refresh();
            return;
        }
        if (NoteOpen) CommitNote(); // not expected (a box only lets its own places be picked), but never delete under another note's open box
        if (places > 1) Delete([x]);
        else DeleteNote(head);
        Renumber();
        view.Refresh();
    }

    /// <summary>
    /// The marks to composite on finish: deleted ones left out. A note whose first place was deleted moves its text, category and number to its first remaining place,
    /// so the result is the same as if that place had been drawn first. Called once, when the overlay is finished
    /// </summary>
    public List<Mark> Finished()
    {
        foreach (var lead in marks.Where(m => m.Removed && m.Lead is null).ToList())
        {
            var rest = marks.Where(m => !m.Removed && m.Lead == lead).ToList();
            if (rest.Count == 0) continue;
            var heir = rest[0];
            heir.Lead = null;
            heir.Note = lead.Note;
            heir.Category = lead.Category;
            heir.Number = lead.Number;
            foreach (var m in rest.Skip(1)) m.Lead = heir;
        }
        return marks.Where(m => !m.Removed).ToList();
    }

    void Pick(Mark m)
    {
        Picked = m;
        view.Refresh(); // draw a selection box on the mark, and the sub-toolbar switches to its color
    }

    void Unpick()
    {
        if (Picked is null) return;
        Picked = null;
        view.Refresh();
    }

    void Renumber()
    {
        var n = 0;
        // The number is kept on the first place, and the places marked afterwards draw the first place's number (MarkPainter).
        // A note counts while any of its places is left: a deleted first place keeps the note's number for the others
        foreach (var m in marks) m.Number = m.Lead is null && m.Note.Length > 0 && marks.Any(x => !x.Removed && x.Head == m) ? ++n : 0;
        view.RedrawMarks();
    }

    /// <summary>Which note's number was hit (for a note with several places, any place's number is that note; returns the first place)</summary>
    Mark? BadgeAt(Point p) => BadgePlaceAt(p)?.Head;

    /// <summary>Which place's number was hit (the note being written and not yet saved counts too: its number is already drawn)</summary>
    Mark? BadgePlaceAt(Point p) => marks.LastOrDefault(m => !m.Removed && (m.Head.HasNote || m.Head.PendingNumber > 0) && (MarkPainter.BadgeCenter(m, Keep) - p).Length <= 11);

    /// <summary>Which mark was hit: numbers are drawn on top, so check numbers first, then lines and text (later ones are on top); Pixelate does not count (it has no color to change)</summary>
    Mark? PlaceAt(Point p) => BadgePlaceAt(p) ?? marks.LastOrDefault(m => !m.Removed && (m.Kind == Tool.Note ? (MarkPainter.BadgeCenter(m, Keep) - p).Length <= 11 : m.Hits(p)));

    // ---------- Writing notes (the words for the AI) ----------

    /// <summary>The marks that stay as drawings without a number when their note box is left without a word (a numbered dot without words goes away)</summary>
    static bool IsDrawingKind(Tool kind) => kind is Tool.Rect or Tool.Ellipse or Tool.Arrow or Tool.Pen;

    /// <summary>The open note box was opened on a drawing that already existed (double-click): Esc / Cancel leave the drawing as it was</summary>
    bool noteOnDrawing;

    /// <param name="m">null = overall comment</param>
    /// <param name="fromDrawing">m is a drawing without a note that the user is now writing a note for</param>
    void OpenNote(Mark? m, bool fromDrawing = false)
    {
        if (NoteOpen) CommitNote(); // switching to open another: the open one is committed first and its preview number is taken back
        Picked = null; // when opened by clicking a mark, the caller picks the hit place again afterwards
        noteOnDrawing = fromDrawing;
        NoteFor = m;
        NoteOpen = true;
        added.Clear();
        noteSince = clock;
        if (m is { HasNote: false }) m.PendingNumber = marks.Count(x => x.HasNote) + 1;
        NoteCategory = m is { HasNote: true } ? m.Category : m is null && Overall.Length > 0 ? OverallCategory : lastCategory ?? defaultCategory;
        view.OpenNoteBox(m?.Note ?? Overall);
        view.Refresh();
    }

    /// <summary>A key pressed in the note box (the overlay's own keys give way first, see Press). Returns true = handled, and the input box does not get it</summary>
    public bool NoteKey(Key key, ModifierKeys mods)
    {
        if (key == Key.Enter && !mods.HasFlag(ModifierKeys.Shift))
        {
            CommitNote(); // Enter and Ctrl+Enter both save (a note on a screenshot is usually one sentence); Shift+Enter inserts a line break
            return true;
        }
        if (key == Key.Escape)
        {
            CancelNote();
            return true;
        }
        if (mods.HasFlag(ModifierKeys.Alt) && key is >= Key.D1 and <= Key.D4)
        {
            SetNoteCategory(Categories.Keys[key - Key.D1]);
            return true;
        }
        if (mods.HasFlag(ModifierKeys.Alt) && key == Key.Z)
        {
            RemoveLastPlace(); // remove the last place marked (same as Alt+Z in the main app's composer); if none was marked, do nothing and do not cancel the whole note
            return true;
        }
        return false;
    }

    public void SetNoteCategory(string key)
    {
        NoteCategory = key;
        view.PaintNote();
    }

    /// <param name="finishing">Committed because the capture is being finished: the overlay closes right after, so nothing is announced</param>
    public void CommitNote(bool finishing = false)
    {
        if (!NoteOpen) return;
        var text = view.NoteDraft.Trim();
        if (text.Length > 0) lastCategory = NoteCategory;
        if (NoteFor is { } m)
        {
            if (text.Length == 0)
            {
                // No text written to a new note: its lines and boxes stay as drawings without a number, each one on its own (a numbered dot without words goes).
                // A saved note whose text was all deleted is deleted with its places, as one step undo can bring back
                var saved = m.HasNote;
                if (!saved)
                {
                    KeepAsDrawings(m, announce: !finishing);
                    return;
                }
                CancelNote();
                DeleteNote(m);
                Renumber();
                view.Refresh();
                return;
            }
            m.Note = text;
            m.Category = NoteCategory;
        }
        else
        {
            Overall = text;
            OverallCategory = NoteCategory;
        }
        CloseNote();
    }

    public void CancelNote()
    {
        if (!NoteOpen) return;
        // Everything done while this box was open is taken back: colors changed and places deleted are restored, places marked since are removed,
        // and a new note's own first mark goes too (a note not written has no marks, as in the main app); when editing a saved note its original places and text stay as they were,
        // and so does a drawing the box was opened for
        while (UndoStep(noteSince)) { }
        foreach (var x in added) marks.Remove(x);
        if (NoteFor is { HasNote: false } fresh && !noteOnDrawing) marks.Remove(fresh);
        CloseNote();
    }

    /// <summary>
    /// A new note left without a word: its places become drawings without a number, each standing alone (picked, recolored and deleted one by one); places that are
    /// numbered dots go, since a dot without words says nothing. Colors and places changed while the box was open stay as they are now
    /// </summary>
    void KeepAsDrawings(Mark head, bool announce)
    {
        Mark? first = null;
        foreach (var x in marks.Where(x => !x.Removed && x.Head == head).ToList())
        {
            if (IsDrawingKind(x.Kind))
            {
                x.Lead = null;
                first ??= x;
            }
            else marks.Remove(x);
        }
        CloseNote();
        if (announce && first is not null) view.DrawingsKept(first);
    }

    void CloseNote()
    {
        NoteOpen = false;
        added.Clear();
        Picked = null; // the picked mark is one of this note's places: once the box closes it is no longer picked (redrawn below)
        if (NoteFor is not null) NoteFor.PendingNumber = 0;
        NoteFor = null;
        view.CloseNoteBox();
        Renumber();
        view.Refresh();
        view.FocusSelf();
    }

    // ---------- Text tool (text written on the image) ----------

    void OpenText(Point p)
    {
        TextAt = p;
        TextSize = Prefs.CurrentSize(Tool.Text);
        TextOpen = true;
        view.OpenTextBox();
    }

    /// <summary>A key pressed in the text box: Esc means done (not cancel), and everything else goes to the input box (Enter inserts a line break)</summary>
    public bool TextKey(Key key)
    {
        if (key != Key.Escape) return false;
        CommitText();
        return true;
    }

    void CommitText()
    {
        if (!TextOpen) return;
        var text = view.TextDraft.TrimEnd();
        if (text.Trim().Length > 0) Put(new Mark { Kind = Tool.Text, Color = Prefs.Color, Size = TextSize, Points = [view.TextOrigin], Text = text });
        HideText();
    }

    /// <summary>Closes the text box (finished text has already become a mark; on undo it just closes and keeps no text)</summary>
    void HideText()
    {
        TextOpen = false;
        view.CloseTextBox();
        view.RedrawMarks();
        view.Refresh();
        view.FocusSelf();
    }

    // ---------- Keyboard, toolbar ----------

    /// <summary>A key pressed on the overlay (the window gets it first, the input boxes after). Returns true = handled (swallowed); false = leave it to the input box / the system</summary>
    public bool Press(Key key, ModifierKeys mods)
    {
        // Alt+F4 = cancel, as Esc. It used to go back to the system, which closed only this layer without the session knowing, and Screen Capture could never open again
        if (key == Key.F4 && mods.HasFlag(ModifierKeys.Alt))
        {
            host.RequestCancel();
            return true;
        }
        if (NoteOpen || TextOpen) return false; // the input box handles it itself
        var ctrl = mods.HasFlag(ModifierKeys.Control);
        var shift = mods.HasFlag(ModifierKeys.Shift);
        switch (key)
        {
            case Key.Escape when Picked is not null:
                Unpick(); // first put down the picked mark; pressing again cancels the capture
                break;
            case Key.Escape:
                host.RequestCancel();
                break;
            case Key.Delete or Key.Back when Picked is not null && mods == ModifierKeys.None:
                DeletePicked(); // same as the toolbar's Delete (and Delete in the main app)
                break;
            case >= Key.D1 and <= Key.D8 when mods == ModifierKeys.None && Sel is not null:
                SetColor(ToolPrefs.Colors[key - Key.D1]); // same order as the colors on the sub-toolbar (same as 1–8 in the main app)
                break;
            case >= Key.NumPad1 and <= Key.NumPad8 when mods == ModifierKeys.None && Sel is not null:
                SetColor(ToolPrefs.Colors[key - Key.NumPad1]);
                break;
            case Key.Enter:
                host.Finish(FinishedBy.Enter); // works when the selection is on another display too (Finish looks for the layer that has drawings)
                break;
            case Key.C when ctrl:
                if (!host.CopyKeyIsStray) host.Finish(FinishedBy.CopyKey); // swallowed either way: nothing else here has a use for it
                break;
            case Key.Left:
                Nudge(shift ? -10 : -1, 0);
                break;
            case Key.Right:
                Nudge(shift ? 10 : 1, 0);
                break;
            case Key.Up:
                Nudge(0, shift ? -10 : -1);
                break;
            case Key.Down:
                Nudge(0, shift ? 10 : 1);
                break;
            default:
                // The keys that can be changed (Settings → Keyboard Shortcuts): the tools, the overall comment, undo. The overlay has no redo,
                // so Ctrl+Shift+Z (redo in the main app) is not another undo: it is a different key name
                // With only Shift held a key still picks its tool (Shift is about to make a square or a circle), unless Shift plus the key is a command of its own
                var command =
                    Keys.CommandOf(CaptureKeys.NameOf(key, mods))
                    ?? (mods == ModifierKeys.Shift ? Keys.CommandOf(CaptureKeys.NameOf(key, ModifierKeys.None)) : null);
                // Screenshot or recording: switches before anything is selected too (the mode bar at the top says which)
                if (command == "capture.record")
                {
                    if (!host.RecordingOn) return false;
                    SetMode(!host.RecordMode);
                    break;
                }
                if (host.RecordMode) return false;
                if (command == "capture.undo") Undo();
                else if (command is not null && Sel is null) return false;
                else if (command == "capture.whole") OpenNote(null);
                else if (ToolOf(command) is var t && t != Tool.None) ChooseTool(t, toggle: false);
                else return false;
                break;
        }
        return true;
    }

    /// <summary>The capture can switch to recording: it is turned on, and nothing has been drawn or written (marks belong to the still picture and would be lost)</summary>
    public bool CanRecord => host.RecordingOn && !Locked;

    /// <summary>
    /// The mode bar and its key (V): screenshot or recording. Recording is refused once something has been drawn;
    /// back to a screenshot is always allowed
    /// </summary>
    public void SetMode(bool record)
    {
        if (record == host.RecordMode || (record && !CanRecord)) return;
        host.SetMode(record);
    }

    /// <summary>
    /// The mode bar at the top of the display, while nothing is selected on any display (it says what the selection will make). Not there when recording is turned off:
    /// there is nothing to choose
    /// </summary>
    public bool ModeBarVisible => host.RecordingOn && !host.HasOwner && Op == DragOp.None;

    /// <summary>
    /// The session switched modes (every layer is told). Recording has no tools: whatever was in hand is put down, and a box left open
    /// (empty: one with words would have refused the switch) is closed
    /// </summary>
    public void ModeChanged()
    {
        if (host.RecordMode)
        {
            Unpick();
            CancelNote();
            if (TextOpen) CommitText();
            Tool = Tool.None;
        }
        view.Refresh();
    }

    /// <summary>The tool a command picks; Tool.None for any other command</summary>
    static Tool ToolOf(string? command) =>
        command switch
        {
            "capture.rect" => Tool.Rect,
            "capture.ellipse" => Tool.Ellipse,
            "capture.arrow" => Tool.Arrow,
            "capture.pen" => Tool.Pen,
            "capture.mosaic" => Tool.Mosaic,
            "capture.text" => Tool.Text,
            "capture.point" => Tool.Note,
            _ => Tool.None,
        };

    /// <summary>
    /// The "Overall comment" button on the toolbar: the open note box and text box are committed first (same as clicking a tool button), then the overall comment opens; if the overall comment is already open = commit and close (same as clicking the selected tool again).
    /// It used to open directly: the text of the note being written was lost, and the newly drawn mark kept its preview number while the copied image had no matching explanation
    /// </summary>
    public void ToggleOverall()
    {
        if (NoteOpen && NoteFor is null)
        {
            CommitNote();
            return;
        }
        if (NoteOpen) CommitNote();
        CommitText();
        OpenNote(null);
    }

    /// <param name="toggle">Clicking the already selected tool on the toolbar = put it down; a shortcut key always selects (as in the main app, pressing R repeatedly stays on Rectangle)</param>
    public void ChooseTool(Tool t, bool toggle = true)
    {
        var next = toggle && Tool == t ? Tool.None : t;
        Picked = null; // picking up a tool means drawing something new (redrawn below)
        // While a note that marks a place is being written, switching to another tool that can mark positions keeps the box open and continues marking with it (same as switching tools while the main app's composer is open); switching to anything else commits as before
        var keepNote = NoteOpen && NoteFor is not null && MarksPlace(next);
        if (NoteOpen && !keepNote) CommitNote();
        if (TextOpen) CommitText();
        Tool = next;
        view.Refresh();
        CursorAtPointer();
        if (keepNote) view.ShowNotePlaces();
    }

    /// <summary>The nth thickness was clicked on the sub-toolbar (for text, the font size)</summary>
    public void SetSize(int index)
    {
        Prefs.SizeIndex[Tool] = index;
        if (Tool == Tool.Text && TextOpen)
        {
            TextSize = Prefs.CurrentSize(Tool.Text);
            view.RestyleText();
        }
        view.Refresh();
        CursorAtPointer();
    }

    /// <summary>A color was clicked on the sub-toolbar or 1–6 was pressed: with a mark picked only it changes (undoable), otherwise it sets the color for later drawings</summary>
    public void SetColor(Color c)
    {
        if (Picked is { } m)
        {
            if (m.Color != c)
            {
                recolored.Add((m, m.Color, ++clock));
                m.Color = c;
            }
            view.Refresh();
            return;
        }
        Prefs.Choose(c, defaultColor);
        // While typing text: the text in the input box changes color too (it used to keep the old color and only change after being committed)
        if (TextOpen) view.RestyleText();
        view.Refresh();
        CursorAtPointer();
    }

    /// <summary>After the tool, thickness or color changes: the pointer changes at once even if the mouse is still (after pressing M to switch tools it used to change only once the mouse moved). Ignored while dragging</summary>
    void CursorAtPointer()
    {
        if (Op == DragOp.None && view.CursorPosition is { } c) view.SetCursor(CursorAt(OverlayGeometry.Snap(OverlayGeometry.Clamp(c, full), scale)));
    }
}
