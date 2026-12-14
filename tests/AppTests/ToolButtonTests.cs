using System.Windows.Automation;
using System.Windows.Automation.Peers;
using System.Windows.Automation.Provider;
using System.Windows.Threading;
using SnipToss.App.Capture;

namespace AppTests;

/// <summary>
/// The hand-drawn buttons of the capture toolbar and the recording bar as UI Automation sees them (screen readers, and
/// tests/sandbox/recording-inside.ps1, which finds them by id to click them with the real mouse)
/// </summary>
public class ToolButtonTests
{
    [Fact]
    public void To_UI_Automation_it_is_a_button_with_its_name_and_id_and_pressing_it_runs_the_click() =>
        CaptureTests.OnSta(() =>
        {
            var pressed = 0;
            var usable = true;
            var button = new ToolButton { Press = () => pressed++, Usable = () => usable };
            AutomationProperties.SetAutomationId(button, "record");
            AutomationProperties.SetName(button, "Record");
            AutomationProperties.SetItemStatus(button, "on");

            var peer = UIElementAutomationPeer.CreatePeerForElement(button);
            Assert.Equal(AutomationControlType.Button, peer.GetAutomationControlType());
            Assert.Equal("record", peer.GetAutomationId());
            Assert.Equal("Record", peer.GetName());
            Assert.Equal("on", peer.GetItemStatus());
            Assert.True(peer.IsControlElement());
            Assert.True(peer.IsEnabled());

            var invoke = Assert.IsAssignableFrom<IInvokeProvider>(peer.GetPattern(PatternInterface.Invoke));
            invoke.Invoke();
            // Queued: the caller has its answer before the click runs (a click may close the window that holds the button)
            Assert.Equal(0, pressed);
            Dispatcher.CurrentDispatcher.Invoke(() => { }, DispatcherPriority.Background);
            Assert.Equal(1, pressed);

            // Grayed out: said so, and pressing it is refused
            usable = false;
            Assert.False(peer.IsEnabled());
            Assert.Throws<ElementNotEnabledException>(invoke.Invoke);
            Dispatcher.CurrentDispatcher.Invoke(() => { }, DispatcherPriority.Background);
            Assert.Equal(1, pressed);
        });

    [Fact]
    public void A_button_put_away_with_its_bar_is_not_there_for_UI_Automation_and_cannot_be_pressed_until_the_bar_is_back() =>
        CaptureTests.OnSta(() =>
        {
            var pressed = 0;
            var button = new ToolButton { Press = () => pressed++ };
            var bar = new System.Windows.Controls.Border { Child = new System.Windows.Controls.StackPanel { Children = { button } } };
            var peer = UIElementAutomationPeer.CreatePeerForElement(button);
            var invoke = Assert.IsAssignableFrom<IInvokeProvider>(peer.GetPattern(PatternInterface.Invoke));

            bar.Visibility = System.Windows.Visibility.Collapsed;
            Assert.False(peer.IsControlElement());
            Assert.False(peer.IsContentElement());
            Assert.True(peer.IsOffscreen());
            Assert.Equal(System.Windows.Rect.Empty, peer.GetBoundingRectangle());
            Assert.Throws<ElementNotAvailableException>(invoke.Invoke);
            Dispatcher.CurrentDispatcher.Invoke(() => { }, DispatcherPriority.Background);
            Assert.Equal(0, pressed);

            bar.Visibility = System.Windows.Visibility.Visible;
            Assert.True(peer.IsControlElement());
            invoke.Invoke();
            Dispatcher.CurrentDispatcher.Invoke(() => { }, DispatcherPriority.Background);
            Assert.Equal(1, pressed);
        });

    [Fact]
    public void Without_a_condition_it_is_always_enabled() =>
        CaptureTests.OnSta(() => Assert.True(UIElementAutomationPeer.CreatePeerForElement(new ToolButton()).IsEnabled()));
}
