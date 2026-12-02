namespace TogetherPlanner.TodoFloat;

internal static class WidgetAddress
{
    internal const string Scheme = "togethertodo";
    internal static readonly Uri Canonical =
        new("https://cloudbase-6gpof2vod07c2f48-1378679147.tcloudbaseapp.com/together/?view=todo-widget");
    private static readonly Uri Alternate =
        new("https://together-planner-cloudbase-6gpof2vod07c2f48.webapps.tcloudbase.com/");

    internal static bool IsOpenRequest(string value)
    {
        const string queryPrefix = "?url=";
        if (value.Length > 4096 || !Uri.TryCreate(value, UriKind.Absolute, out var request)
            || request.Scheme != Scheme || !request.Host.Equals("open", StringComparison.OrdinalIgnoreCase)
            || request.UserInfo.Length != 0 || request.Port != -1
            || request.AbsolutePath is not ("" or "/") || request.Fragment.Length != 0
            || !request.Query.StartsWith(queryPrefix, StringComparison.Ordinal) || request.Query.Contains('&'))
            return false;

        var target = Uri.UnescapeDataString(request.Query[queryPrefix.Length..]);
        // Use the requested URL only as an origin check. Always load our canonical widget.
        return TryWebAddress(target, out var address)
            && (SameOrigin(address, Canonical) || SameOrigin(address, Alternate));
    }

    internal static bool TryWebAddress(string value, out Uri address)
    {
        if (Uri.TryCreate(value, UriKind.Absolute, out var uri) && uri.Scheme is "http" or "https"
            && uri.Host.Length != 0 && string.IsNullOrEmpty(uri.UserInfo))
        {
            address = uri;
            return true;
        }

        address = null!;
        return false;
    }

    internal static bool IsWidgetOrigin(Uri address) => SameOrigin(address, Canonical);

    private static bool SameOrigin(Uri first, Uri second) =>
        first.Scheme == second.Scheme && first.Port == second.Port
        && first.IdnHost.Equals(second.IdnHost, StringComparison.OrdinalIgnoreCase);
}
