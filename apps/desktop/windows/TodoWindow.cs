using System.ComponentModel;
using System.Diagnostics;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace TogetherPlanner.TodoFloat;

internal sealed class TodoWindow : Form
{
    private readonly Panel expanded = new() { Dock = DockStyle.Fill };
    private readonly Panel capsule = new() { Dock = DockStyle.Fill, Visible = false, Padding = new(10, 4, 6, 4) };
    private readonly WebView2 webView = new() { Dock = DockStyle.Fill, Visible = false };
    private readonly Panel status = new() { Dock = DockStyle.Fill, Visible = false, Padding = new(16) };
    private readonly Label statusText = new() { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter };
    private readonly Button retry = new() { Text = "重试", AutoSize = true };
    private readonly Button getRuntime = new() { Text = "下载 WebView2", AutoSize = true };
    private Rectangle expandedBounds;
    private Rectangle? capsuleBounds;
    private bool isCollapsed;
    private bool isLoading;
    private bool waitingForNavigation;
    private ulong? initialNavigation;
    private bool widgetReady;

    internal TodoWindow()
    {
        Text = "待办";
        AutoScaleMode = AutoScaleMode.Dpi;
        AutoScaleDimensions = new(96F, 96F);
        FormBorderStyle = FormBorderStyle.SizableToolWindow;
        StartPosition = FormStartPosition.Manual;
        ShowInTaskbar = false;
        TopMost = true;
        MinimizeBox = false;
        MaximizeBox = false;
        MinimumSize = ExpandedMinimumSize();
        BackColor = SystemColors.Window;

        var content = new Panel { Dock = DockStyle.Fill };
        content.Controls.Add(webView);
        content.Controls.Add(status);
        expanded.Controls.Add(content);
        var toolbar = new Panel { Dock = DockStyle.Top, Height = 36, Padding = new(8, 3, 8, 4) };
        var collapse = new Button { Dock = DockStyle.Right, Text = "收起", Width = 62 };
        collapse.Click += (_, _) => CollapseWidget();
        toolbar.Controls.Add(collapse);
        expanded.Controls.Add(toolbar);

        var heading = new Label { Dock = DockStyle.Fill, Text = "待办", TextAlign = ContentAlignment.MiddleCenter };
        var expand = new Button { Dock = DockStyle.Right, Text = "展开", Width = 60 };
        expand.Click += (_, _) => ExpandWidget();
        capsule.Controls.Add(heading);
        capsule.Controls.Add(expand);
        capsule.BackColor = SystemColors.Control;
        capsule.MouseDown += DragCapsule;
        heading.MouseDown += DragCapsule;

        var statusActions = new FlowLayoutPanel { Dock = DockStyle.Bottom, Height = 42 };
        statusActions.Controls.Add(retry);
        statusActions.Controls.Add(getRuntime);
        status.Controls.Add(statusText);
        status.Controls.Add(statusActions);
        retry.Click += async (_, _) => await EnsureWidgetAsync();
        getRuntime.Click += (_, _) =>
            OpenInBrowser(new Uri("https://developer.microsoft.com/microsoft-edge/webview2/"));

        Controls.Add(expanded);
        Controls.Add(capsule);

        var preferences = WindowPreferences.Load();
        var defaultArea = Screen.PrimaryScreen?.WorkingArea ?? Screen.FromPoint(Point.Empty).WorkingArea;
        var defaultSize = new Size(400, 600);
        var defaultBounds = new Rectangle(defaultArea.Right - defaultSize.Width - 24, defaultArea.Top + 24,
            defaultSize.Width, defaultSize.Height);
        Bounds = expandedBounds = FitToScreen(preferences.Expanded?.ToRectangle() ?? defaultBounds, MinimumSize);
        capsuleBounds = preferences.Capsule?.ToRectangle();
        if (preferences.Collapsed)
            ApplyCollapsedLayout();

        ResizeEnd += (_, _) => SaveLocation();
        SizeChanged += (_, _) => UpdateCapsuleCorners();
    }

    internal void ShowWidget()
    {
        if (IsDisposed || Disposing)
            return;

        Bounds = FitToScreen(Bounds, MinimumSize);
        Show();
        Activate();
        if (!isCollapsed)
            _ = EnsureWidgetAsync();
    }

    internal void HideWidget()
    {
        SaveLocation();
        Hide();
    }

    internal void CollapseWidget()
    {
        if (isCollapsed)
            return;

        expandedBounds = Bounds;
        ApplyCollapsedLayout();
        SaveLocation();
    }

    private void ApplyCollapsedLayout()
    {
        // Hide the actual WebView2 child window before resizing the frame.
        webView.Visible = false;
        expanded.Visible = false;
        isCollapsed = true;
        MinimumSize = Size.Empty;
        FormBorderStyle = FormBorderStyle.None;
        var size = new Size(LogicalToDeviceUnits(142), LogicalToDeviceUnits(40));
        Bounds = FitToScreen(new Rectangle(capsuleBounds?.Location ?? expandedBounds.Location, size), size);
        capsule.Visible = true;
        UpdateCapsuleCorners();
    }

    internal void ExpandWidget()
    {
        if (isCollapsed)
        {
            capsuleBounds = Bounds;
            capsule.Visible = false;
            isCollapsed = false;
            Region = null;
            FormBorderStyle = FormBorderStyle.SizableToolWindow;
            MinimumSize = ExpandedMinimumSize();
            Bounds = FitToScreen(expandedBounds, MinimumSize);
            expanded.Visible = true;
            webView.Visible = widgetReady;
            SaveLocation();
        }

        ShowWidget();
    }

    private Size ExpandedMinimumSize() => new(LogicalToDeviceUnits(320), LogicalToDeviceUnits(460));

    private void SaveLocation()
    {
        if (isCollapsed)
            capsuleBounds = Bounds;
        else
            expandedBounds = Bounds;

        new WindowPreferences(new(expandedBounds),
            capsuleBounds is { } capsuleFrame ? new(capsuleFrame) : null, isCollapsed).Save();
    }

    protected override void OnFormClosing(FormClosingEventArgs args)
    {
        if (args.CloseReason == CloseReason.UserClosing)
        {
            args.Cancel = true;
            HideWidget();
        }
        base.OnFormClosing(args);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing && !IsDisposed)
            SaveLocation();
        base.Dispose(disposing);
    }

    private static Rectangle FitToScreen(Rectangle requested, Size minimum)
    {
        var area = Screen.FromRectangle(requested).WorkingArea;
        var width = Math.Clamp(requested.Width, minimum.Width, Math.Max(minimum.Width, area.Width));
        var height = Math.Clamp(requested.Height, minimum.Height, Math.Max(minimum.Height, area.Height));
        return new Rectangle(Math.Clamp(requested.X, area.Left, Math.Max(area.Left, area.Right - width)),
            Math.Clamp(requested.Y, area.Top, Math.Max(area.Top, area.Bottom - height)), width, height);
    }

    private void UpdateCapsuleCorners()
    {
        if (!isCollapsed || Width < 2 || Height < 2)
            return;

        var diameter = Math.Min(LogicalToDeviceUnits(20), Math.Min(Width, Height));
        using var path = new GraphicsPath();
        path.AddArc(0, 0, diameter, diameter, 180, 90);
        path.AddArc(Width - diameter, 0, diameter, diameter, 270, 90);
        path.AddArc(Width - diameter, Height - diameter, diameter, diameter, 0, 90);
        path.AddArc(0, Height - diameter, diameter, diameter, 90, 90);
        path.CloseFigure();
        Region = new Region(path);
    }

    private void DragCapsule(object? sender, MouseEventArgs args)
    {
        if (args.Button != MouseButtons.Left)
            return;

        const uint captionMouseDown = 0x00A1;
        const int caption = 2;
        ReleaseCapture();
        SendMessage(Handle, captionMouseDown, caption, 0);
        SaveLocation();
    }

    [DllImport("user32.dll")]
    private static extern bool ReleaseCapture();

    [DllImport("user32.dll", EntryPoint = "SendMessageW")]
    private static extern nint SendMessage(nint window, uint message, nint parameter, nint data);

    private async Task EnsureWidgetAsync()
    {
        if (isLoading || waitingForNavigation || widgetReady)
            return;

        isLoading = true;
        SetStatus("正在打开待办…", canRetry: false);
        try
        {
            var browser = webView.CoreWebView2;
            if (browser == null)
            {
                var dataFolder = Path.Combine(WindowPreferences.DataFolder, "WebView2");
                Directory.CreateDirectory(dataFolder);
                var environment = await CoreWebView2Environment.CreateAsync(userDataFolder: dataFolder);
                if (IsDisposed)
                    return;

                // The loading panel keeps this control hidden during initialization.
                _ = webView.Handle;
                await webView.EnsureCoreWebView2Async(environment);
                if (IsDisposed)
                    return;

                browser = webView.CoreWebView2
                    ?? throw new InvalidOperationException("WebView2 initialization returned no browser.");
                ConfigureBrowser(browser);
            }

            waitingForNavigation = true;
            browser.Navigate(WidgetAddress.Canonical.AbsoluteUri);
        }
        catch (WebView2RuntimeNotFoundException)
        {
            waitingForNavigation = false;
            SetStatus("这台电脑需要先安装 Microsoft Edge WebView2 Runtime。安装后点击重试。",
                canRetry: true, runtimeMissing: true);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException
            or COMException or InvalidOperationException or Win32Exception)
        {
            waitingForNavigation = false;
            SetStatus("暂时无法打开浮窗，请重试。", canRetry: true);
        }
        finally
        {
            isLoading = false;
        }
    }

    private void SetStatus(string message, bool canRetry, bool runtimeMissing = false)
    {
        if (IsDisposed)
            return;

        statusText.Text = message;
        retry.Visible = canRetry;
        getRuntime.Visible = runtimeMissing;
        status.Visible = true;
    }

    private void ConfigureBrowser(CoreWebView2 browser)
    {
        browser.Settings.AreHostObjectsAllowed = false;
        browser.Settings.IsWebMessageEnabled = false;
        browser.Settings.AreDevToolsEnabled = false;
        browser.LaunchingExternalUriScheme += (_, args) => args.Cancel = true;
        browser.NavigationStarting += (_, args) =>
        {
            var isWebAddress = WidgetAddress.TryWebAddress(args.Uri, out var address);
            if (isWebAddress && WidgetAddress.IsWidgetOrigin(address))
            {
                if (waitingForNavigation)
                    initialNavigation ??= args.NavigationId;
                return;
            }

            args.Cancel = true;
            if (isWebAddress && args.IsUserInitiated && !args.IsRedirected)
                OpenInBrowser(address);
        };
        browser.NavigationCompleted += (_, args) =>
        {
            if (args.NavigationId != initialNavigation)
                return;

            initialNavigation = null;
            waitingForNavigation = false;
            if (args.IsSuccess)
            {
                widgetReady = true;
                status.Visible = false;
                webView.Visible = !isCollapsed;
            }
            else
            {
                SetStatus("无法连接一起安排。请检查网络后重试。", canRetry: true);
            }
        };
        browser.NewWindowRequested += (_, args) =>
        {
            args.Handled = true;
            if (args.IsUserInitiated && WidgetAddress.TryWebAddress(args.Uri, out var address))
                OpenInBrowser(address);
        };
    }

    private static void OpenInBrowser(Uri address)
    {
        try
        {
            Process.Start(new ProcessStartInfo(address.AbsoluteUri) { UseShellExecute = true })?.Dispose();
        }
        catch (Exception error) when (error is Win32Exception or InvalidOperationException)
        {
            MessageBox.Show("无法打开系统浏览器。", "待办浮窗", MessageBoxButtons.OK, MessageBoxIcon.Information);
        }
    }
}
