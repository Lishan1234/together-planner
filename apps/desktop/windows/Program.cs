namespace TogetherPlanner.TodoFloat;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        if (args.Length != 0 && (args.Length != 1 || !WidgetAddress.IsOpenRequest(args[0])))
            return;

        using var openSignal = new EventWaitHandle(false, EventResetMode.AutoReset,
            @"Local\TogetherPlanner.TodoFloat.Open", out var firstInstance);
        if (!firstInstance)
        {
            openSignal.Set();
            return;
        }

        ApplicationConfiguration.Initialize();
        using var window = new TodoWindow();
        using var tray = new TodoTray(window);
        using var uiContext = new WindowsFormsSynchronizationContext();

        var listener = ThreadPool.RegisterWaitForSingleObject(openSignal, (_, _) =>
        {
            try
            {
                uiContext.Post(_ => window.ShowWidget(), null);
            }
            catch (InvalidOperationException)
            {
                // The Windows message loop can close while an open request is in flight.
            }
        }, null, Timeout.Infinite, false);
        try
        {
            if (args.Length != 0)
                uiContext.Post(_ => window.ShowWidget(), null);
            Application.Run(tray);
        }
        finally
        {
            using var stopped = new ManualResetEvent(false);
            if (listener.Unregister(stopped))
                stopped.WaitOne();
        }
    }
}

internal sealed class TodoTray : ApplicationContext
{
    private readonly ContextMenuStrip menu = new();
    private readonly NotifyIcon icon;

    internal TodoTray(TodoWindow window)
    {
        menu.Items.Add("显示待办浮窗", null, (_, _) => window.ShowWidget());
        menu.Items.Add("隐藏待办浮窗", null, (_, _) => window.HideWidget());
        menu.Items.Add("收起为小胶囊", null, (_, _) => window.CollapseWidget());
        menu.Items.Add("展开待办浮窗", null, (_, _) => window.ExpandWidget());
        menu.Items.Add(new ToolStripSeparator());
        var browserLink = menu.Items.Add("启用网页按钮", null, (_, _) => ToggleBrowserLink());
        menu.Items.Add("退出待办浮窗", null, (_, _) => ExitThread());

        menu.Opening += (_, _) => browserLink.Text =
            BrowserProtocol.IsEnabled() ? "停用网页按钮" : "启用网页按钮";

        icon = new NotifyIcon
        {
            Text = "待办浮窗",
            Icon = SystemIcons.Application,
            ContextMenuStrip = menu,
            Visible = true
        };
        icon.MouseClick += (_, args) =>
        {
            if (args.Button == MouseButtons.Left)
                window.ShowWidget();
        };
    }

    private static void ToggleBrowserLink()
    {
        try
        {
            BrowserProtocol.SetEnabled(!BrowserProtocol.IsEnabled());
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException
            or System.Security.SecurityException or InvalidOperationException)
        {
            MessageBox.Show(error is InvalidOperationException
                    ? error.Message
                    : "无法更新网页按钮。可继续从系统托盘打开待办浮窗。",
                "待办浮窗", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing)
        {
            icon.Dispose();
            menu.Dispose();
        }
        base.Dispose(disposing);
    }
}
