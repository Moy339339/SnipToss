using SnipToss.App.Capture;

namespace AppTests;

public class StrayCopyTests
{
    static TimeSpan Ms(double ms) => TimeSpan.FromMilliseconds(ms);

    [Fact]
    public void An_injected_key_right_after_a_release_is_ignored()
    {
        var copy = new StrayCopy();
        copy.Released(Ms(5000));
        Assert.Equal(Ms(0), copy.Ignored(injected: true, Ms(5000)));
        Assert.Equal(Ms(8), copy.Ignored(injected: true, Ms(5008)));
        Assert.Equal(Ms(999), copy.Ignored(injected: true, Ms(5999)));
    }

    [Fact]
    public void An_injected_key_later_on_is_the_users()
    {
        var copy = new StrayCopy();
        copy.Released(Ms(5000));
        Assert.Null(copy.Ignored(injected: true, Ms(5000) + StrayCopy.Window));
        Assert.Null(copy.Ignored(injected: true, Ms(60000)));
    }

    [Fact]
    public void A_key_from_the_keyboard_always_counts()
    {
        var copy = new StrayCopy();
        copy.Released(Ms(5000));
        Assert.Null(copy.Ignored(injected: false, Ms(5008)));
    }

    [Fact]
    public void Nothing_is_ignored_before_the_first_release()
    {
        Assert.Null(new StrayCopy().Ignored(injected: true, Ms(5000)));
    }

    [Fact]
    public void Each_release_starts_the_time_again()
    {
        var copy = new StrayCopy();
        copy.Released(Ms(5000));
        copy.Released(Ms(8000));
        Assert.Equal(Ms(200), copy.Ignored(injected: true, Ms(8200)));
    }
}
