using System.IO;
using System.Windows.Threading;
using SnipToss.App;

namespace AppTests;

/// <summary>
/// Detecting files that changed on disk (ChangeWatch.cs): the notes folder (an agent or another program edited notes) and the items
/// (an agent edited an image per the notes). Both poll once a second with a DispatcherTimer: the test runs a Dispatcher on an STA
/// thread and waits for the notification or a timeout
/// </summary>
public class ChangeWatchTests
{
    /// <summary>Builds the object under test on an STA thread and pumps the Dispatcher until `until` holds or the timeout passes
    /// (returns whether it held)</summary>
    static bool Pump(Func<bool> until, TimeSpan timeout)
    {
        var frame = new DispatcherFrame();
        var deadline = DateTime.UtcNow + timeout;
        var poll = new DispatcherTimer(TimeSpan.FromMilliseconds(50), DispatcherPriority.Background, (_, _) =>
        {
            if (until() || DateTime.UtcNow > deadline) frame.Continue = false;
        }, Dispatcher.CurrentDispatcher);
        poll.Start();
        Dispatcher.PushFrame(frame);
        poll.Stop();
        return until();
    }

    static readonly TimeSpan Soon = TimeSpan.FromSeconds(6);
    static readonly TimeSpan Quiet = TimeSpan.FromSeconds(2.5);

    static string Annotations(string home) => Directory.CreateDirectory(Path.Combine(home, ".sniptoss", "annotations")).FullName;

    [Fact]
    public void Notes_file_changed_on_disk_notifies_once_with_the_files_read()
    {
        using var dir = new TempDir();
        var file = Path.Combine(Annotations(dir.Path), "hero.png.json");
        File.WriteAllText(file, "{}");
        CaptureTests.OnSta(() =>
        {
            var calls = new List<(string home, List<object> files)>();
            using var watcher = new AnnotationWatcher(Dispatcher.CurrentDispatcher, (h, f, _) => calls.Add((h, f)));
            watcher.Watch(dir.Path);
            Assert.False(Pump(() => calls.Count > 0, Quiet)); // no change, no notification
            File.WriteAllText(file, """{ "changed": true }""");
            Assert.True(Pump(() => calls.Count > 0, Soon));
            Assert.Equal(dir.Path, calls[0].home);
            Assert.Single(calls[0].files);
            Assert.False(Pump(() => calls.Count > 1, Quiet)); // one change notifies only once
        });
    }

    [Fact]
    public void Notes_folder_missing_at_first_still_notifies_once_it_is_created_elsewhere()
    {
        using var dir = new TempDir();
        CaptureTests.OnSta(() =>
        {
            var calls = 0;
            using var watcher = new AnnotationWatcher(Dispatcher.CurrentDispatcher, (_, _, _) => calls++);
            watcher.Watch(dir.Path);
            File.WriteAllText(Path.Combine(Annotations(dir.Path), "a.json"), "{}");
            Assert.True(Pump(() => calls > 0, Soon));
        });
    }

    [Fact]
    public void Project_folder_vanishing_entirely_is_not_treated_as_all_notes_deleted()
    {
        using var dir = new TempDir();
        var home = Directory.CreateDirectory(dir.File("project")).FullName;
        File.WriteAllText(Path.Combine(Annotations(home), "a.json"), "{}");
        CaptureTests.OnSta(() =>
        {
            var calls = 0;
            using var watcher = new AnnotationWatcher(Dispatcher.CurrentDispatcher, (_, _, _) => calls++);
            watcher.Watch(home);
            Directory.Delete(home, recursive: true);
            Assert.False(Pump(() => calls > 0, Quiet));
        });
    }

    [Fact]
    public void Does_not_poll_while_the_window_is_hidden_and_checks_again_when_shown()
    {
        using var dir = new TempDir();
        var file = Path.Combine(Annotations(dir.Path), "a.json");
        File.WriteAllText(file, "{}");
        CaptureTests.OnSta(() =>
        {
            var calls = 0;
            using var watcher = new AnnotationWatcher(Dispatcher.CurrentDispatcher, (_, _, _) => calls++);
            watcher.Watch(dir.Path);
            watcher.Pause(true);
            File.WriteAllText(file, """{ "changed": true }""");
            Assert.False(Pump(() => calls > 0, Quiet));
            watcher.Pause(false);
            // Not a tight limit: the check started on showing waits for the drive's answer (Volumes) and a pool thread, which a busy
            // CI machine can delay past the next timer tick
            Assert.True(Pump(() => calls > 0, Soon));
        });
    }

    [Fact]
    public void Item_being_viewed_changed_notifies_the_library_entry_containing_it()
    {
        using var dir = new TempDir();
        var folder = Directory.CreateDirectory(dir.File("assets")).FullName;
        var hero = Path.Combine(folder, "hero.png");
        File.WriteAllBytes(hero, new byte[100]);
        var settings = Settings.LoadFrom(dir.File("settings.json"));
        settings.Library = [new LibraryEntry { Path = folder }];
        settings.Selected = hero;
        CaptureTests.OnSta(() =>
        {
            var calls = new List<IReadOnlyList<string>>();
            using var watcher = new MaterialWatcher(Dispatcher.CurrentDispatcher, settings, calls.Add);
            // Wait until the starting point is really recorded: a fixed wait failed on slow machines, where the change then became the starting point
            Assert.True(Pump(() => watcher.HasBaseline(hero), Soon));
            Assert.Empty(calls); // the first pass only records the starting point
            File.WriteAllBytes(hero, new byte[200]);
            Assert.True(Pump(() => calls.Count > 0, Soon));
            Assert.Equal([folder], calls[0]);
        });
    }

    [Fact]
    public void A_drive_that_has_not_answered_yet_records_nothing_instead_of_not_connected_so_its_answer_is_not_announced_as_a_change()
    {
        var signed = 0;
        string Sign()
        {
            signed++;
            return "sig";
        }
        Assert.Equal("sig", MaterialWatcher.SignatureFor(true, Sign));
        Assert.Equal("offline", MaterialWatcher.SignatureFor(false, Sign));
        Assert.Null(MaterialWatcher.SignatureFor(null, Sign));
        Assert.Equal(1, signed); // the disk is read only when the drive is there
    }

    [Theory]
    [InlineData(0.5, 0.01, false, 10)] // normal round: every 10 seconds
    [InlineData(1.0, 0.9, false, 20)] // slow round: stretched to 20 times its duration
    [InlineData(0.5, 0.01, true, 1)] // a drive hadn't answered (the 0.4 s wait for it doesn't count): look again in a second
    [InlineData(0.5, 0.2, true, 4)] // ...but scanning stays at most a twentieth of the time
    [InlineData(2.0, 1.5, true, 30)] // ...a slow scan still stretches it
    public void A_drive_that_has_not_answered_is_looked_at_again_soon_without_scanning_more_than_a_twentieth_of_the_time(
        double took,
        double scanTook,
        bool unanswered,
        double expected
    ) => Assert.Equal(TimeSpan.FromSeconds(expected), MaterialWatcher.NextFullIn(TimeSpan.FromSeconds(took), TimeSpan.FromSeconds(scanTook), unanswered));

    [Fact]
    public void A_file_checked_on_its_own_while_a_full_scan_ran_keeps_what_that_check_recorded()
    {
        var files = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["E:\\a\\open.png"] = "offline", // recorded by the check while the scan was running
            ["E:\\a\\other.png"] = "10:1",
            ["E:\\a\\gone.png"] = "10:1",
        };
        var seen = new Dictionary<string, string> { ["E:\\a\\open.png"] = "10:1", ["E:\\a\\other.png"] = "20:2", ["E:\\a\\new.png"] = "5:5" };
        MaterialWatcher.TakeScan(files, seen, ["E:\\A\\open.png", "E:\\a\\never-recorded.png"], [], []);
        Assert.Equal("offline", files["E:\\a\\open.png"]);
        Assert.Equal("20:2", files["E:\\a\\other.png"]);
        Assert.Equal("5:5", files["E:\\a\\new.png"]);
        Assert.Equal(3, files.Count); // what the scan no longer sees is forgotten, and nothing is made up
    }

    [Fact]
    public void Files_the_scan_could_not_see_because_their_drive_is_gone_or_silent_are_not_forgotten()
    {
        var files = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["U:\\stick\\open.png"] = "offline", // the check of the open file has found the drive gone
            ["U:\\stick\\other.png"] = "10:1",
            ["U:\\single.png"] = "10:1",
            ["N:\\share\\a.png"] = "10:1",
            ["E:\\a\\gone.png"] = "10:1",
        };
        MaterialWatcher.TakeScan(files, new Dictionary<string, string> { ["E:\\a\\here.png"] = "5:5" }, [], ["N:\\share"], ["U:\\stick", "U:\\single.png"]);
        // Offline: the drive coming back is then a change of the open file, announced at its next check
        Assert.Equal("offline", files["U:\\stick\\open.png"]);
        Assert.Equal("offline", files["U:\\stick\\other.png"]);
        Assert.Equal("offline", files["U:\\single.png"]);
        // No answer yet: as it was
        Assert.Equal("10:1", files["N:\\share\\a.png"]);
        Assert.False(files.ContainsKey("E:\\a\\gone.png"));
        Assert.Equal(5, files.Count);
    }

    [Theory]
    [InlineData("")]
    [InlineData("E:\\a\u0000b.png")]
    public void Paths_corrupted_by_hand_editing_the_settings_file_count_as_missing_and_do_not_throw(string path) => Assert.Equal("missing", MaterialWatcher.FileSignature(path));

    [Fact]
    public void Item_signature_changes_with_size_or_modified_time_and_a_non_item_file_is_called_other()
    {
        using var dir = new TempDir();
        var png = dir.File("a.png");
        File.WriteAllBytes(png, new byte[10]);
        var first = MaterialWatcher.FileSignature(png);
        File.WriteAllBytes(png, new byte[20]);
        Assert.NotEqual(first, MaterialWatcher.FileSignature(png));
        File.WriteAllText(dir.File("notes.txt"), "x");
        Assert.Equal("other", MaterialWatcher.FileSignature(dir.File("notes.txt")));
        Assert.Equal("missing", MaterialWatcher.FileSignature(dir.File("没有.png")));
    }
}
