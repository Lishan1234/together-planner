using System.Text.Json;

namespace TogetherPlanner.TodoFloat;

internal sealed record WindowPreferences(WindowBounds? Expanded, WindowBounds? Capsule, bool Collapsed)
{
    internal static readonly string DataFolder = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
        "TogetherPlanner", "TodoFloat");
    private static readonly string SettingsPath = Path.Combine(DataFolder, "window.json");

    internal static WindowPreferences Load()
    {
        try
        {
            return JsonSerializer.Deserialize<WindowPreferences>(File.ReadAllText(SettingsPath))
                ?? new(null, null, false);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException)
        {
            return new(null, null, false);
        }
    }

    internal void Save()
    {
        try
        {
            Directory.CreateDirectory(DataFolder);
            var temporaryPath = SettingsPath + ".tmp";
            File.WriteAllText(temporaryPath, JsonSerializer.Serialize(this));
            File.Move(temporaryPath, SettingsPath, overwrite: true);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            // A Windows profile may disallow saving a preferred window position.
        }
    }
}

internal sealed record WindowBounds(int X, int Y, int Width, int Height)
{
    internal WindowBounds(Rectangle rectangle)
        : this(rectangle.X, rectangle.Y, rectangle.Width, rectangle.Height)
    {
    }

    internal Rectangle ToRectangle() => new(X, Y, Width, Height);
}
