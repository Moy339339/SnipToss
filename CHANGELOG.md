# Changelog

All notable changes to SnipToss Desktop are listed here: SnipToss for Windows and, from 1.2.0 on, SnipToss for Mac, which share version numbers and releases. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/).

The annotation data format has its own version (`"schema": "sniptoss/5"`); its history is in [docs/annotation-format.md](docs/annotation-format.md).

## [Unreleased]

## [1.8.3] — 2026-12-29

This version is for Windows and Mac.

### Fixed

- Mac: while something was being dragged the mouse cursor changed with what was under it, for example into the waveform's text cursor when the hand drifted up from the progress bar. It now stays that of what is being dragged.
- With the waveform on, a long video with a silent sound track moved in the window a moment after it opened, when its sound turned out to be empty.
- Zoomed in on a waveform, the time over the pointer went on naming the old moment while the wheel panned the waveform under it.
- After the zoom strip under a waveform was pulled out to the whole duration, `W` did nothing until the waveform was zoomed again.

## [1.8.2] — 2026-12-29

This version is for Windows and Mac.

### Changed

- A video opens with its progress bar alone. The new waveform button beside the volume (`W`) stands the sound's waveform on the bar, and puts it away again; the choice is remembered. Marks on the sound stay on the bar either way. Sound files show their waveform as before.

### Fixed

- The progress bar is back on videos with sound and on sound files, where a waveform had taken its place in 1.7.0. Click or drag anywhere on it to go through the file, with any tool in hand.
- Zooming in on the waveform away from the playhead could turn the view back to the playhead, if the playhead had been put there with a click.
- A shortcut you set yourself keeps its key when a new version gives that key to a new command. Both used to run.

## [1.8.1] — 2026-12-26

This version is for Windows and Mac. The fix is for the Mac; there is nothing new for Windows.

### Fixed

- Mac: with a Chinese input method on, the shortcuts on punctuation keys (`?`, `[`, `]`, `,`, `.`, `\`) did nothing.

## [1.8.0] — 2026-12-26

This version is for Windows and Mac.

### Added

- Ellipse in the main window, next to the rectangle on the toolbar and in the Annotate menu (`O`), with notes, colors, moving and resizing as for a rectangle. In the notes file it is the new shape `ellipse`; the text for AI describes the region it goes around, as in Screen Capture.
- Hold `Shift` while drawing a rectangle or an ellipse for a square or a circle, as in Screen Capture.
- Windows: Settings → Screen Capture → Enable screen recording. Turn it off and recording is gone from the capture overlay, the menus, the tray and the shortcut lists, and its shortcut is free for other programs.

### Changed

- Windows, Screen Capture: the toolbar under a selection no longer starts with Screenshot and Recording, where one was easily clicked instead of a drawing tool. Choose on the bar at the top of the screen before selecting, or press `V` at any time.

## [1.7.2] — 2026-12-26

This version is for Windows and Mac.

### Added

- Windows: the shortcut for screen recording is listed in Settings → Keyboard Shortcuts too, and in the shortcut list (`?`) once it is set. When another program already uses the shortcut you record for Screen Capture or recording, that page now says so.

### Fixed

- Screen Capture could end by itself the moment the mouse button was released: the selection disappeared and the screenshot was copied before anything could be marked. It happened with tools that translate or look up selected text, which press Ctrl+C (⌘C) themselves after every mouse drag; the capture took that for your own "done". A copy key that another program sends within a second after the button is released is now ignored; yours works as before. ([#34](https://github.com/Moy339339/SnipToss/issues/34))
- When the drive of the open item was unplugged and plugged in again, or the item changed while the library was being checked, it could take up to 10 seconds to notice.
- Mac: moving the pointer across a waveform that has marks on it no longer leaves thin vertical lines behind.
- Windows: updated the .NET runtime that comes with the app to 10.0.16, which has the security fixes of November and December.

## [1.7.1] — 2026-12-17

This version is for Windows and Mac. SnipToss for Mac comes up from 1.6.1 and also gets what 1.7.0 added that isn't marked Windows: the waveform on videos and the notes on it, and sound files as items to annotate.

### Added

- Mac: Finder's Open With and the Dock icon take sound files.

### Changed

- Mac: refreshing the library is ⌘R. F5 still works, but on a Mac keyboard it needs fn (alone it is dictation or keyboard brightness).
- Mac: full screen is ⌃⌘F, the Mac's own key for it. F11 still works, but alone it is Show Desktop on a Mac keyboard.
- Mac: Window → Maximize is called Zoom, and Settings → Screen Capture names the key that clears the shortcut as the Mac keyboard does (Delete), not Backspace.
- Mac: the shortcuts in the menu bar all sit in the column on the right, in line with the ⌘ shortcuts, instead of after some of the names.
- Mac: the open dialogs' button says Add when adding files or a folder, and Choose when the dialog asks where something is (a moved item, the folder for screenshots), instead of Open.
- Mac: the little window in the animations (first-run dialog, tutorial, hints) has the Mac's window buttons at the top left and no menus, like the real one.
- Copy as Text and REVIEW.md explain how places and times are written only as far as the notes need it: for a sound file, or timestamped comments alone, just the time format, without the part about the frame and pixels; for overall comments alone, nothing.
- Updated the WebView2 SDK, the message formatting libraries (react-intl, intl-messageformat) and the build and test tools to their latest minor releases.

### Fixed

- The counts at the bottom left of the library were cut off next to the version number in a narrow library, hiding how many videos and sound files there are. When the full line doesn't fit, a shorter one takes its place (first without the number of projects, then just the number of items), with the full line in the tooltip.
- A long file name above the canvas was cut at the end, hiding its extension. It now loses its middle instead, as in the library.
- Skipping the tutorial in the first-run dialog meant never seeing the hint about Screen Capture. It now comes once, when there is an item on the canvas.
- Mac: playing a WAV file could freeze the window for good, or stop every player in it. The player now gets the same sound in a format the system reads safely, and if the window stops answering anyway, the app gets it going again within seconds.
- Mac: Play on a video or sound file that had been played to the end and was opened again did nothing. It now starts over, as it does right after playing to the end.
- Mac: the whole interface could be selected like text, so a right-click on a library row highlighted a word of its name. Only notes and other text meant for copying can be selected now, as on Windows.
- Mac, Screen Capture: after a region was selected the magnifier stayed beside the toolbar until the mouse moved. It now goes when the button is released.

## [1.7.0] — 2026-12-14

This version is for Windows only. SnipToss for Mac stays at 1.6.1 for now; its update check doesn't offer this release.

### Added

- Windows: record a region of the screen and annotate the video. Screen Capture takes a screenshot or a recording: a bar at the top of the screen (Screenshot | Recording) chooses before a region is selected, the first two buttons of the toolbar after, and V switches either way (to Recording only while nothing is drawn yet). In Recording the toolbar offers Start Recording (or Enter): the overlay closes and the region is recorded, with the pointer, at 30 frames a second. A thin frame and a small bar (time, System Sound, Microphone, Pause, Discard, Done) stay next to the region and out of the video. Done, or the shortcut pressed again, opens the video in the main window under "Screen Recordings", ready for notes. The video is an H.264 MP4 with AAC sound, made with the encoders that ship with Windows.
- Windows: sound in recordings. What the computer plays is recorded by default and the microphone is not; both are switched on the recording bar (also while recording) or in Settings → Screen Capture, and the choice is remembered.
- Windows: "Record Screen…" goes straight to recording (File menu, the arrow next to Capture, the tray menu, and a shortcut of its own that can be set in Settings → Screen Capture): the overlay only selects the region and offers Start Recording.
- Windows: Settings → Screen Capture → Screen recording: the recording shortcut, the two sound switches, and where recordings are saved.
- Video: the play bar shows the waveform of the video's sound in place of the thin line, so pauses, sentences and beats can be seen and clicked. The played part is lit. A click on it jumps there, a drag across it marks a span and opens the note box on it (the picture follows the pointer meanwhile), and the playhead is what is dragged to scrub. A video without sound keeps the line, where a drag scrubs as before. Play → Show Waveform (or Settings → Annotations) turns it off.
- Video: the annotation tools work on the waveform the way they do on the picture. The pin marks a moment; the rectangle, pen and arrow are drawn as usual and mark the span they cover (the arrow: the moment its head points at), and a stroke can start anywhere, beside the picture or under the waveform. A mark on the sound is a pin or a box on the waveform with the same number, color and note box as a mark on the picture, listed with them in the notes panel (the section is called Canvas marks, Waveform marks or just Marks, after where its marks are); it can be picked to change its color, dragged along, pulled at either end, and double-clicked to edit. Each tool keeps its own cursor over the waveform.
- Video: Ctrl + mouse wheel zooms in on the waveform around the pointer (= and - zoom around the playhead, \ shows all of it again, also in the Play menu), the wheel alone pans, and a strip under it shows the part in view (drag it, pull its ends, double-click it for all of it). The divider above the waveform pulls it taller; the height is remembered, and a double-click gives the default back. The strip marks where each note and the playhead are, so they stay in sight while zoomed in. Over the waveform a hairline shows the exact moment under the pointer.
- Sound files can be annotated: MP3, WAV, M4A, FLAC and Ogg (AAC and Opus with More formats on). The waveform is the canvas, with the same marks, zoom and height as on a video: click to jump, drag across it to mark a span and write a note on it. The toolbar keeps the tools that work on a waveform: Select, the pin and the rectangle; T puts a pin at the playhead, and Overall Comment works as on a video. Notes carry their times and no snapshot; Copy as Text and REVIEW.md list them with the times.
- New features are announced once after an update: a small bubble next to the control, with a short animation of how it works (Windows: screen recording, with a button that starts one). New installs learn them in the tutorial and the first-use hints instead; the Screen Capture hint now mentions recording.
- Data format: a mark on the sound is a note with `anchor.time` and `anchor.sound` = `true`; a sound file is `material.kind` = `audio` (see docs/annotation-format.md). Copy as Text and REVIEW.md say "On the audio track" after the time of a mark on a video's sound.

### Changed

- Copy as Text: the opening line only says how many notes there are ("There are 4 notes on this video.") instead of "Please act on the 4 notes below". Worded as an order, it suggested the notes were all the AI had to do, so it could set aside its own view of the rest of the item.
- Screen Capture: the text for AI opens the same way ("There are 3 notes on this screenshot …", or "There is one overall comment on this screenshot:").
- Settings → Annotations: the "Video" section is now "Video and Audio" ("Loop playback", "Time format"); the shortcut group "Video" is now "Playback".
- Video: during playback, a mark at a single moment now holds briefly and fades out over its lit second, instead of staying at full strength and then vanishing, which made it look left behind on later frames. Paused on its own frame it is shown in full, as before.
- Screen Capture is named for the screen rather than for screenshots, now that it also records, in Chinese (Simplified and Traditional), Spanish and Portuguese (Captura) and French (Capture). Other languages already used a neutral word.
- Rectangle: while it is being dragged out, the preview is a solid frame, as in Screen Capture and once it is placed, instead of a dashed one.

### Fixed

- Video: during playback, marks came on up to a quarter of a second after their moment. They now appear as playback reaches it.
- The file name above the canvas was squeezed out of sight, with only the item's details left, when the window was too narrow for both beside a video's tools. The name now stays and the details give way.
- The drawing tools' cursors turned into a plain crosshair close to the bottom or right edge of the window. They now turn around to stay whole there.
- Windows: a file opened from File Explorer's menu while the app was running was not shown when it was new in a folder already in the library. The folder is now scanned again first.
- Windows, Screen Capture: after a region was selected the magnifier stayed beside the toolbar until the mouse moved. It now goes when the button is released.
- Windows, Screen Capture: the toolbar's buttons did not exist for screen readers. They are now announced as buttons, with their names, and can be pressed through UI Automation; buttons that are put away (a toolbar not shown yet) are left out.

## [1.6.1] — 2026-11-16

### Changed

- Screen Capture: the selection's edges can still be dragged after something is drawn. An edge stops at what was drawn (line width, arrowheads, text and number circles included), so nothing is cut off and the marks stay where they are. With a drawing tool chosen, a drag on the border line still draws; the outer half of a handle resizes.
- Screen Capture: Esc, × and Alt+F4 (⌘W and ⌘. on a Mac) close the overlay at once. The "press again to discard" step is gone.
- Screen Capture: with a selection on one display, a right-click on another display no longer cancels the capture; it gives the keyboard back to the display with the selection.
- Screen Capture: text in the overlay follows the main window's sizes (note text 14, buttons as high as their controls). The picture handed to the AI is unchanged.

### Fixed

- Windows: the frozen screen could show a half-drawn frame or a black area where a browser draws through the GPU. The overlay now takes frames the system has finished composing (Desktop Duplication), with the earlier method as a fallback, and turns portrait displays upright.

## [1.6.0] — 2026-11-16

### Added

- Keyboard shortcuts can be changed in **Settings → Shortcuts**. Every command is listed with its keys; search by name, or by pressing the keys. Click a key to record a new one, add a second key or remove one, and restore one command or all of them. A key that another command already uses is offered to be moved over instead of being taken silently. Menus, tooltips, the Keyboard Shortcuts list and the Screen Capture tools all follow the changed keys. Restore Defaults leaves the shortcuts as they are.
- **Settings → Appearance**: interface text size (12–16), note text size (12–18) and Settings text size (13–16), along with the interface size and the canvas background, which moved here from General. Reduce motion follows the system or can be turned on or off, and Pointer cursor shows a hand over buttons, links and menu items.

### Changed

- A redesigned Settings window: it grows with the main window, each page is split into titled groups, and the page title stays in view while the content scrolls.
- Type and spacing across the interface: text is 14 by default, compact controls (search boxes, segmented controls, menu names, the bottom bar of the notes panel) use 12, and line heights are even so text sits on whole pixels. The notes panel is a little wider by default so its bottom row fits on one line.

### Fixed

- Windows: the Screen Capture note box could freeze when an input method or dictation inserted a line break into text it was still composing.
- Mac: the capture overlay went by where a key sits on a US keyboard, so on layouts such as French AZERTY the tool letters were in other places and ⌘Z cancelled the capture. Its keys now go by the letter they type, as in the main window.
- An item replaced by an older file of the same size (an uncompressed image, or a copy that kept its timestamps) was taken as unchanged, so notes written on the earlier version stayed on the new picture. New notes also record the item's modified time (`material_mtime`, an optional field in the notes format).
- Copy as Images with one image per note: a note without a stored snapshot came out as text only. It is now drawn from the item.
- Right after startup, a change to an item on a drive that was slow to answer could go unnoticed for several seconds. SnipToss now looks again after one second.
- Ending the tutorial left the Rectangle tool selected and Undo pointing at the sample picture, which had already left the library.

## [1.5.0] — 2026-11-14

### Added

- A short tutorial for the first launch. SnipToss offers to go through one round on a sample picture, in about a minute: pick the Rectangle tool, box what to change, write the note, a look at the toolbar, then copy it for AI. Each step lights only what it is done with, and Next does the step for you. The sample leaves the library when the tutorial ends or is skipped. **Help → Tutorial** and the welcome page run it again.
- Hints with short animations the first time a feature comes up: Screen Capture, the Pin tool (one note can mark several places), changing a mark's color, drawings, and marks on videos (a mark belongs to the frame it was drawn on). Each appears once, next to its control, without blocking it. **Settings → General → Beginner mode** turns the tutorial and the hints off; every hint can turn it off too.
- The welcome page lists the main supported formats; hover over the line for the full list.

### Changed

- A Screen Capture shortcut that stops working is reported once, when it happens: if the shortcut that worked last time can no longer be registered (another program took it), a notice says so (from the tray when SnipToss started at login without a window), and the Capture button then keeps a small dot whose tooltip gives the reason. Before, the notice came back at every start. A new installation says nothing on its first start.
- Mac: SnipToss no longer asks for screen recording permission at startup. The first capture without it opens a window that says what it is for; Continue lets macOS ask, and if access was turned down before, the window says where to turn it back on. The capture layer now steps behind the macOS dialog that asks whether to keep allowing screen recording, instead of covering it.
- Less text where the interface already shows it: tooltips give the name and the shortcut, the welcome page has a single heading, confirmations no longer repeat their title, Settings pages drop introductions that restated their options, and the toast after copying says only what was copied. The Save buttons of the note box and of the Screen Capture note box show their key (Enter, or ↩ on the Mac).

### Fixed

- Copying from the bottom of the notes panel, or with several library rows selected, counted a folder's comments as one more item in the toast. One item with a folder comment now reads “Copied 2 notes”, as it already did when copying from a single library row.

## [1.4.0] — 2026-11-12

### Changed

- Copy as Images now puts all notes on the same frame into one image: the picture is drawn from the item with every note's mark and its number, and the notes are listed below by number. An image item gives one image; a video gives one per moment noted. The numbers never cover each other. Before, every note became an image of its own.
- The `.sniptoss` folder that holds the notes no longer clutters the place the item is in. On Windows it is now a hidden folder, so it does not show on the desktop or in Explorer by default. On both platforms it is removed once its last note is deleted; undo brings it back with the note. Files in it that SnipToss did not write are left alone. An item taken out of the library does not leave an empty folder behind either.
- Delete All Notes… also deletes the drawings (marks left without a note) on an item that ends up with no notes, and says so before deleting. It is available when drawings are all that is left on the item. Before, drawings stayed behind because the notes panel does not list them.
- One copy makes at most 10 images, which is about what web-based AI accepts per message. With more frames than that, several frames share an image as a grid, and the toast says so when even that is not enough.

### Added

- Settings → Copying: choose between combined images and one image per note (the earlier behavior), and set the image limit to 10, 20 or none.

## [1.3.1] — 2026-11-10

### Changed

- Shorter wording throughout the interface, in all 11 languages: tooltips give what a control does and its shortcut, the descriptions under settings are down to a line or two, and the Keyboard Shortcuts list drops its long asides.
- Each of the 11 languages was reviewed for wording that read like a translation and now follows the conventions of software in that language. For example, the switch above the notes panel reads the way the same control does in other apps in that language (German “Aktuelles Bild”, French “Image actuelle”), and in English the language option “Follow system” is now “System default”.

### Fixed

- Welcome page: at some window widths the three steps wrapped into two in a row with the third left alone below. They now stay together: three columns in one row, or one column when the window is narrow.
- Keyboard Shortcuts: the Screen Capture row for the drawing tools still said that a mark without a note is dropped when you click elsewhere. Since 1.3.0 it stays as a drawing.

## [1.3.0] — 2026-11-08

### Added

- Videos: the time on the playback bar can be shown in seconds, timecode or frame numbers. Click it to switch, or choose in **Settings → Annotations**. Timecode and frame numbers need a constant frame rate read from the file (MP4 / MOV); otherwise seconds are shown. The text copied for AI tools gives the frame numbers along with each time (`material.frame_rate`, an optional field in the notes format).
- Videos: the notes' numbers stand above the playback bar where each note starts, the same numbers as in the notes panel. Numbers that would overlap merge into a stack that shows how many notes it holds. Click a number to go to its note, or a stack to pick one of its notes. The bar now has a row of its own across the full width.
- Drawings: a rectangle, arrow or pen stroke whose note is left without a word now stays on the picture as a drawing without a number instead of disappearing; Esc or Cancel still removes it. Click a drawing to change its color or delete it, double-click it to write a note for it. Drawings go out with the snapshots, Copy as Images and Screen Capture images, and the text for AI tools says that unnumbered lines and boxes were drawn on top (`drawings`, an optional field in the notes format). The first time, a short hint next to the drawing explains this.
- Screen Capture: clicking a mark opens its colors right next to it, with Delete at the end. Ellipses can stay as drawings too.
- Windows: when the window stops responding for 3 seconds, the log records whether the app was busy or waiting, where it was stuck and, once it recovers, for how long. A freeze can be reported with **Help → Export Diagnostics Package…**; the record holds function and module names only, nothing from your notes or files. It costs next to nothing while the app runs normally.

### Fixed

- Windows: when the interface's browser process quit while SnipToss was waiting in the tray, the window came back hidden behind an error window instead of showing the notice page with **Restart**. It now shows the notice page.

## [1.2.3] — 2026-11-03

### Changed

- Settings → About shows two lines under the logo: the version and the release date (“Released Nov 3, 2026”). The build times of the interface and the app are no longer shown there, in the version tooltip or in the diagnostic info, which gives the release date instead.
- The text copied for AI tools (Copy as Text, REVIEW.md, Screen Capture) asks the agent to act on each note according to its category, and to look at the snapshot first where a note has one; a Question only needs an answer. It used to ask for every note to be changed and for a snapshot to be checked even where there was none.
- Interface text in all eleven languages was reviewed: wording that was unclear, said more than the app does, or was translated wrongly has been corrected, for example the privacy note on the About page, the Keyboard Shortcuts page (the Screen Capture shortcut can be changed) and the tray notice.
- A menu or settings path such as “File → Get Info” is no longer broken across lines at the arrow.

### Fixed

- Notes on an item that was replaced by another file with an older modification time (extracted from an archive, or copied with its timestamps kept) are now recognized as written on an earlier version, instead of being drawn on the new picture. New notes record the item's size for this (`material_size`, an optional field in the notes format).
- Dragging a selection box to the top or bottom edge of the library scrolls at the same speed on every computer. It went by the number of frames drawn, so on a computer without a graphics card or over a remote desktop it was several times slower.
- With “Include notes in the image” turned off, the notice after a screen capture says the screenshot was copied, no longer “image with notes”.
- Mac: Keyboard Shortcuts shows the Screen Capture default as `⌃⌥⌘A` (the Control key was missing) and leaves out the menu-bar keys and Shift+F10, which only Windows has.
- Mac: an item SnipToss may not read says which kind of refusal it is. When macOS privacy protection keeps the app out, the page points to Files & Folders in System Settings; when the file's own permissions don't allow reading, it explains Get Info → Sharing & Permissions in Finder instead of offering a System Settings button that couldn't help.

## [1.2.2] — 2026-11-03

### Changed

- Windows: Screen Capture appears sooner after the shortcut is pressed. All displays are captured at the same time instead of one after another, which saves about 30 ms with two displays, and the first capture after SnipToss starts no longer spends extra time setting up the screen grab.

## [1.2.1] — 2026-11-03

### Fixed

- An image or video the system won't let SnipToss read no longer shows as "the file may be damaged", and a library folder it may not read no longer looks empty. The canvas says there is no permission to read it and where access is granted: on Windows in the item's Properties → Security; on the Mac, **Open System Settings** goes straight to Privacy & Security → Files & Folders. The folder's row in the library says "No permission to read". Once access is granted, the item shows when you come back to SnipToss, without restarting it.
- Windows: keyboard shortcuts work as soon as SnipToss starts. Until the first click in the window, the page had no keyboard focus, so the arrow keys, Ctrl+V and the other shortcuts did nothing.
- Mac: the Read Me in the disk image says what to click when macOS asks for access to the Desktop, Documents or Downloads folder.

## [1.2.0] — 2026-11-03

### Added

- SnipToss for Mac, for macOS 14 or later on Apple silicon and Intel: the same app as on Windows, with screen capture (`⌃⌥⌘A`), Open With in Finder and dropping onto the Dock icon. Notes are the same files, so a project can be reviewed on either system. It comes as a disk image in the same release as the Windows app; see [Install](README.md#mac).

### Changed

- The update check only offers a release that includes a Windows package. SnipToss for Mac shares the version numbers, and a release made for the Mac app alone is no longer announced as an update on Windows.

### Fixed

- The diagnostics package (Help → Export Diagnostics Package…) no longer includes the paths of library items in its copy of the settings: what the library remembers for its "New" marks is now reduced to counts, like the item list.

## [1.1.2] — 2026-11-02

### Fixed

- Settings → Shortcuts and the Keyboard Shortcuts sheet: in Chinese and Japanese, descriptions with full-width punctuation were broken into stacked pieces of one or two characters. They wrap as whole lines again.
- Undo and redo after dragging a mark's handle said the mark was moved; they now say it was resized.
- The Delete button on a mark's color bar is labeled like the one in the screen-capture overlay ("Delete this mark", or "Delete this note" for a note's only mark) instead of borrowing the context menu's wording.

### Changed

- Updated the WebView2 SDK, React and other dependencies to their latest patch releases.

## [1.1.1] — 2026-11-02

### Changed

- The update check also runs while SnipToss is open, not only when it starts: shortly after startup and then every hour, still asking GitHub at most once a day. An app that stays in the tray for days, or was started into the tray at sign-in and never had its window opened, now hears about a new version too.
- A new version is also shown on the tray icon: a small dot, the version in the hover text, and **Download** and **Skip This Version** at the top of its menu. There is no pop-up. Skipping a version hides it everywhere until a newer one comes out, and turning off **Check for updates automatically** in Settings → General hides it as well.
- Settings: the page title stays in a bar at the top, on the same ground as the list of pages, while the page scrolls under it. The content used to scroll right up to the dialog's top edge with nothing above it.

## [1.1.0] — 2026-11-02

### Added

- Black and white mark colors (keys `7` and `8`). The number on a light mark is drawn in a dark color, so it stays readable.
- Custom mark colors: a hue disc at the end of every color row (the color bar on the canvas, the context menus, Annotate → Mark Color, Settings, and the screen-capture overlay) opens a color picker with a saturation / brightness field, a hue strip and the hex code. The last four custom colors are offered in every color row, in the app and in the screen-capture overlay alike, and are kept after a restart. The screen-capture overlay also remembers the last color used.
- Delete a single mark. In the app, the color bar that pops up when a mark is clicked ends with a Delete button (`Delete` / `Backspace` do the same): one place of a note with several goes on its own and can be undone; a note's only place deletes the note, after asking. The screen-capture overlay has Delete after Undo on its toolbar (`Delete` / `Backspace`) for the selected mark; `Ctrl+Z` brings it back.
- The note box can be dragged by its title row, in the app and in the screen-capture overlay, and stays where it was put while more places are marked.

### Changed

- A mark no longer stays without its note. In the screen-capture overlay, a rectangle, ellipse, arrow or pen stroke whose note is left empty goes away with it (`Esc`, Cancel, a click elsewhere, switching tools, right-click or Finish); emptying a saved note and saving deletes it with its marks (`Ctrl+Z` brings it back). Pixelate and Text are drawings and stay. In the app, a click on empty canvas while a new note box is still empty drops the note with its marks; once text is written the box stays, and the cursor goes back into it, so `Enter` still saves.
- In the screen-capture overlay, clicking a mark's line only selects it, so `Delete` and the color keys act on that mark; clicking its number still opens its note for editing.

### Fixed

- Diagnostic info, logs and the diagnostics package take the user folder out more carefully: another account whose name starts with yours (`C:\Users\Anna` when you are `Ann`) is no longer mangled, and a user name followed by a quote or a period in an error message is taken out too.
- The write lock that a crashed command line can leave in a project's `.sniptoss/` folder no longer holds the computer's name, only a short hash of it (computer names often carry their owner's name).
- On a busy computer, a drive that was slow to answer could be taken as disconnected, and the next check then reported a change to the item being viewed that never happened; such a drive is now simply asked again.
- The installer's file properties show the product name, a description and the installer's own version (they were empty, and the file version always read 1.0.0).

## [1.0.0] — 2026-10-29

First public release.

### Added

- Annotate images (PNG, JPEG, WebP, GIF, SVG, BMP, AVIF, TIFF, HEIC, ICO) and videos (MP4, WebM, MOV, M4V, MKV) with pins, rectangles, freehand pen and arrows; notes on videos cover a moment or a time range, with frame stepping.
- SVG is drawn at a large size so it stays sharp when zoomed, and positions are recorded in the SVG's own size. TIFF and HEIC are converted by Windows; if the HEIF Image Extension or HEVC Video Extensions is missing, the view explains which one and links to the Microsoft Store. Images with transparency are shown on a checkerboard.
- Notes saved as files in the project's `.sniptoss/` folder: `REVIEW.md` for agents, JSON per item, one snapshot per note. Documented, versioned format with a JSON Schema.
- Copy as Text (for agents that read local files) and Copy as Images (for web-based AI and chat apps); checked notes, or all open notes in the notes panel.
- Folder comments that apply to every item in a folder.
- One note can mark several places: while the note box is open, keep drawing with any tool and every mark joins the same note under the same number (`Alt+Z` removes the most recent one; right-click a mark to remove just that one). The screen-capture overlay works the same way (keep marking while its note box is open; `Alt+Z` or Undo removes the most recent mark). Copy as Text and `REVIEW.md` list the places together. The data format moves to `sniptoss/5` (`anchor.shape` becomes `anchor.shapes`); earlier files are converted when read.
- Overall notes (no location) are listed and numbered in a section of their own, so the numbered pins always match the marks on the image.
- Timestamped comments on videos (`T`, the toolbar button, Annotate → Add Timestamped Comment…): a note about the current frame (or a range) without a position, listed in its own section in time order; overall comments on a video now mean the whole video.
- A mark at a single moment of a video is drawn only on its own frame while paused (and for one second as playback passes it), so it never appears on a later frame.
- Notes panel sections (canvas marks, overall notes, notes on an earlier version) each have a header with a count and can be collapsed; a filter menu in the panel's search box shows only the chosen kinds and, optionally, resolved notes. Collapsed and filtered-out notes are left out of Select All and Copy, like search results.
- Hide the marks on the canvas to see the original (`Shift+H`, the eye on the zoom bar, or View → Show Canvas Marks), or hide a single mark from its note card or context menu; a hidden mark still shows while its note is selected. Pointing at a note highlights its mark, and the selected mark is drawn on top.
- When an item is overwritten in place, notes written on the earlier version are no longer drawn on the new one: they move to their own section, show the snapshot from that time when selected, and are marked as such in Copy as Text, `REVIEW.md` and `sniptoss list`. Each note records the item's hash (`material_sha256`).
- Library grouped by project: drag and drop, File Explorer context menu, paste from the clipboard, filtering, pinning, multi-select; reloads items and notes changed by other programs.
- Note status (open, done, won't fix) set by the user, with undo and redo for every change.
- Screen capture with notes from a global hotkey (default `Ctrl+Alt+A`): mark up any part of the screen and copy one combined image.
- In the screen-capture overlay, click a mark (its number or its outline) to select it, then pick a color or press `1`–`6` to recolor just that mark — also while its note box is open, so the places of one note can be told apart by color. When they differ, the copied text names each place's color. Undo and `Esc` restore the previous color.
- The places of one note can have their own colors in the app too: right-click a place for "Color of This Mark", or click it and press `1`–`6` (also while the note box is open). Each place's color is saved on its entry in `anchor.shapes` (an optional field; the format stays `sniptoss/5`), and Copy as Text and `REVIEW.md` name each place's color when they differ. Recoloring the whole note recolors every place.
- Menu bar with every command, keyboard shortcuts for all of them, a shortcut overview (`?`), access keys.
- 11 interface languages, following the Windows display language by default; `REVIEW.md` keeps the language recorded for each project.
- Accessibility: keyboard navigation in all dialogs and menus, screen-reader labels (including the keyboard cursor in the library), reduced motion and Windows contrast themes.
- About page with license, privacy statement and third-party notices (listed by component in the interface language; license texts in the original English).
- Help menu: getting started, report an issue (opens GitHub with diagnostic info, no upload), copy diagnostic info, export a diagnostics package (logs and settings with paths and names removed).
- Update check: once a day after startup (can be turned off) or from Help → Check for Updates; a notice in the title bar links to the download page. This is the only network access.
- Portable version: with a `data` folder next to the app, all data stays in it and the registry is never touched.
- Command-line tool `sniptoss` (list, review, resolve, wontfix); its messages follow the system display language.

[1.8.1]: https://github.com/Moy339339/SnipToss/releases/tag/v1.8.1
[1.8.0]: https://github.com/Moy339339/SnipToss/releases/tag/v1.8.0
[1.7.2]: https://github.com/Moy339339/SnipToss/releases/tag/v1.7.2
[1.7.1]: https://github.com/Moy339339/SnipToss/releases/tag/v1.7.1
[1.7.0]: https://github.com/Moy339339/SnipToss/releases/tag/v1.7.0
[1.6.1]: https://github.com/Moy339339/SnipToss/releases/tag/v1.6.1
[1.6.0]: https://github.com/Moy339339/SnipToss/releases/tag/v1.6.0
[1.5.0]: https://github.com/Moy339339/SnipToss/releases/tag/v1.5.0
[1.4.0]: https://github.com/Moy339339/SnipToss/releases/tag/v1.4.0
[1.3.1]: https://github.com/Moy339339/SnipToss/releases/tag/v1.3.1
[1.3.0]: https://github.com/Moy339339/SnipToss/releases/tag/v1.3.0
[1.2.3]: https://github.com/Moy339339/SnipToss/releases/tag/v1.2.3
[1.2.2]: https://github.com/Moy339339/SnipToss/releases/tag/v1.2.2
[1.2.1]: https://github.com/Moy339339/SnipToss/releases/tag/v1.2.1
[1.2.0]: https://github.com/Moy339339/SnipToss/releases/tag/v1.2.0
[1.1.2]: https://github.com/Moy339339/SnipToss/releases/tag/v1.1.2
[1.1.1]: https://github.com/Moy339339/SnipToss/releases/tag/v1.1.1
[1.1.0]: https://github.com/Moy339339/SnipToss/releases/tag/v1.1.0
[1.0.0]: https://github.com/Moy339339/SnipToss/releases/tag/v1.0.0
