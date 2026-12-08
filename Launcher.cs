using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal static class Launcher
{
    private const string InstanceLock = @"Local\AI.VideoEditor.Desktop";

    [DllImport("user32.dll")]
    private static extern bool IsIconic(IntPtr window);

    [DllImport("user32.dll")]
    private static extern bool ShowWindowAsync(IntPtr window, int command);

    [DllImport("user32.dll")]
    private static extern bool SetForegroundWindow(IntPtr window);

    private static void ActivateExisting()
    {
        using (var current = Process.GetCurrentProcess())
        {
            foreach (var process in Process.GetProcessesByName(current.ProcessName))
            {
                using (process)
                {
                    if (process.Id == current.Id) continue;
                    var handle = process.MainWindowHandle;
                    if (handle == IntPtr.Zero) continue;
                    if (IsIconic(handle)) ShowWindowAsync(handle, 9); // SW_RESTORE
                    SetForegroundWindow(handle);
                    return;
                }
            }
        }
    }

    private static async Task OpenBrowserRequests(Process app, Form window)
    {
        string line;
        while (!window.IsDisposed && (line = await app.StandardOutput.ReadLineAsync()) != null)
        {
            Uri target;
            if (window.IsDisposed || !line.StartsWith("browser ") ||
                !Uri.TryCreate(line.Substring(8), UriKind.Absolute, out target) ||
                target.Scheme != Uri.UriSchemeHttps ||
                (target.Host != "auth.openai.com" && target.Host != "accounts.google.com" &&
                 target.Host != "console.cloud.google.com")) continue;
            try { Process.Start(new ProcessStartInfo(target.AbsoluteUri) { UseShellExecute = true }); }
            catch (Exception error)
            {
                MessageBox.Show(window, error.Message, "Could not open sign-in", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
        }
    }

    [STAThread]
    private static void Main()
    {
        using (var instance = new Mutex(false, InstanceLock))
        {
            bool acquired;
            try { acquired = instance.WaitOne(0); }
            catch (AbandonedMutexException) { acquired = true; }
            if (!acquired)
            {
                ActivateExisting();
                return;
            }
            try { RunEditor(); }
            finally { instance.ReleaseMutex(); }
        }
    }

    private static void RunEditor()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        string folder = AppDomain.CurrentDomain.BaseDirectory;
        try
        {
            var start = new ProcessStartInfo
            {
                FileName = "node.exe",
                Arguments = "\"" + Path.Combine(folder, "app.mjs") + "\" --desktop",
                WorkingDirectory = folder,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardError = true,
                RedirectStandardInput = true,
                RedirectStandardOutput = true
            };
            using (var workers = new EditorWorkers())
            using (var app = Process.Start(start))
            using (var window = new Form())
            using (var editor = new WebView2())
            {
                workers.Add(app);
                app.StandardInput.WriteLine("start");
                var errors = app.StandardError.ReadToEndAsync();
                window.Text = "AI Video Editor";
                window.BackColor = Color.FromArgb(16, 19, 26);
                window.Size = new Size(1440, 930);
                window.MinimumSize = new Size(590, 520);
                window.StartPosition = FormStartPosition.CenterScreen;
                editor.Dock = DockStyle.Fill;
                editor.DefaultBackgroundColor = window.BackColor;
                window.Controls.Add(editor);

                window.Shown += async (sender, args) =>
                {
                    try
                    {
                        string address = await app.StandardOutput.ReadLineAsync();
                        Uri local;
                        if (!Uri.TryCreate(address, UriKind.Absolute, out local) ||
                            local.Scheme != Uri.UriSchemeHttp || local.Host != "127.0.0.1")
                            throw new InvalidOperationException("The editor could not start. " + (await errors).Trim());

                        if (window.IsDisposed) return;
                        string profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                            "AI Video Editor", "WebView2");
                        var environment = await CoreWebView2Environment.CreateAsync(null, profile);
                        if (window.IsDisposed) return;
                        await editor.EnsureCoreWebView2Async(environment);
                        if (window.IsDisposed) return;
                        editor.CoreWebView2.Settings.AreDevToolsEnabled = false;
                        editor.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
                        editor.CoreWebView2.Settings.AreBrowserAcceleratorKeysEnabled = false;
                        editor.CoreWebView2.NavigationStarting += (view, navigation) =>
                        {
                            Uri target;
                            navigation.Cancel = !Uri.TryCreate(navigation.Uri, UriKind.Absolute, out target) || target != local;
                        };
                        editor.CoreWebView2.NewWindowRequested += (view, request) =>
                        {
                            request.Handled = true;
                            Uri target;
                            if (request.IsUserInitiated && Uri.TryCreate(request.Uri, UriKind.Absolute, out target) &&
                                target.Scheme == Uri.UriSchemeHttps && target.Host == "studio.youtube.com")
                                Process.Start(new ProcessStartInfo(target.AbsoluteUri) { UseShellExecute = true });
                        };
                        editor.CoreWebView2.Navigate(local.AbsoluteUri);
                        await OpenBrowserRequests(app, window);
                    }
                    catch (Exception error)
                    {
                        if (window.IsDisposed) return;
                        MessageBox.Show(window, error.Message, "AI Video Editor", MessageBoxButtons.OK, MessageBoxIcon.Error);
                        window.Close();
                    }
                };
                window.FormClosed += (sender, args) => workers.Dispose();
                Application.Run(window);
            }
        }
        catch (Exception error)
        {
            MessageBox.Show("The editor could not start. Make sure Node.js 22+ is on PATH.\n\n" + error.Message,
                "AI Video Editor", MessageBoxButtons.OK, MessageBoxIcon.Error);
        }
    }
}
