using System.Windows;
using System.Windows.Automation;
using System.Windows.Automation.Peers;
using System.Windows.Automation.Provider;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Threading;

namespace SnipToss.App.Capture;

/// <summary>
/// A button of the capture toolbar or the recording bar: a Border with an icon or a label, drawn and wired by its owner. A plain Border
/// does not exist for UI Automation; this one is a button there, with the name and id set through AutomationProperties, so a screen
/// reader reads it and can press it, and tools that drive the UI from outside find it
/// </summary>
sealed class ToolButton : Border
{
    /// <summary>What a click does; pressing the button through UI Automation does the same</summary>
    public Action? Press { get; set; }

    /// <summary>Whether a click does anything now. A button that does not is only drawn faded: it stays in place and keeps its tooltip</summary>
    public Func<bool>? Usable { get; set; }

    protected override AutomationPeer OnCreateAutomationPeer() => new Peer(this);

    sealed class Peer(ToolButton owner) : FrameworkElementAutomationPeer(owner), IInvokeProvider
    {
        protected override AutomationControlType GetAutomationControlTypeCore() => AutomationControlType.Button;

        protected override string GetClassNameCore() => "Button";

        protected override bool IsEnabledCore() => owner.Usable?.Invoke() != false;

        /// <summary>
        /// Put away, itself or a parent (a toolbar that is not shown, the mode bar once a region is selected). WPF still lists such an element,
        /// with the place it had when it was last laid out, so a screen reader would read buttons that are not on the screen and press them
        /// </summary>
        bool Hidden()
        {
            for (DependencyObject? e = owner; e is not null; e = VisualTreeHelper.GetParent(e))
                if (e is UIElement { Visibility: not Visibility.Visible }) return true;
            return false;
        }

        protected override bool IsControlElementCore() => !Hidden();

        protected override bool IsContentElementCore() => !Hidden();

        protected override bool IsOffscreenCore() => Hidden() || base.IsOffscreenCore();

        protected override Rect GetBoundingRectangleCore() => Hidden() ? Rect.Empty : base.GetBoundingRectangleCore();

        public override object? GetPattern(PatternInterface patternInterface) =>
            patternInterface == PatternInterface.Invoke ? this : base.GetPattern(patternInterface);

        public void Invoke()
        {
            if (Hidden()) throw new ElementNotAvailableException();
            if (!IsEnabled()) throw new ElementNotEnabledException();
            // Queued, as a button's Invoke is: the caller gets its answer before the click closes the window that holds the button
            _ = owner.Dispatcher.BeginInvoke(DispatcherPriority.Input, () => owner.Press?.Invoke());
        }
    }
}
