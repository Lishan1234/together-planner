using Microsoft.Win32;

namespace TogetherPlanner.TodoFloat;

internal static class BrowserProtocol
{
    private const string ProtocolKey = @"Software\Classes\" + WidgetAddress.Scheme;
    private const string CommandKey = @"shell\open\command";
    private const string OwnerValue = "TogetherPlannerTodoFloat";
    private static string OpenCommand => $"\"{Environment.ProcessPath}\" \"%1\"";

    internal static bool IsEnabled()
    {
        try
        {
            using var protocol = Registry.CurrentUser.OpenSubKey(ProtocolKey);
            using var command = protocol?.OpenSubKey(CommandKey);
            return IsOurs(protocol)
                && string.Equals(command?.GetValue(null) as string, OpenCommand, StringComparison.OrdinalIgnoreCase);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException
            or System.Security.SecurityException)
        {
            return false;
        }
    }

    internal static void SetEnabled(bool enabled)
    {
        using var current = Registry.CurrentUser.OpenSubKey(ProtocolKey);
        if (!enabled)
        {
            if (IsEnabled())
                Registry.CurrentUser.DeleteSubKeyTree(ProtocolKey, throwOnMissingSubKey: false);
            return;
        }

        using var registered = Registry.ClassesRoot.OpenSubKey(WidgetAddress.Scheme);
        if ((current != null && !IsOurs(current)) || (current == null && registered != null))
            throw new InvalidOperationException("网页按钮已关联到另一个应用。可从系统托盘打开待办浮窗。");

        using var protocol = Registry.CurrentUser.CreateSubKey(ProtocolKey);
        protocol.SetValue(OwnerValue, 1, RegistryValueKind.DWord);
        protocol.SetValue(null, "URL:一起安排待办浮窗");
        protocol.SetValue("URL Protocol", "");
        using var command = protocol.CreateSubKey(CommandKey);
        command.SetValue(null, OpenCommand);
    }

    private static bool IsOurs(RegistryKey? protocol) => protocol?.GetValue(OwnerValue) is 1;
}
