// Optional local OCR fallback for screen grounding. UI Automation in
// Companion.cs is always tried first. This file uses the Windows 10/11 OCR
// engine on an in-memory capture of the foreground window: no image file, HTTP
// client, vision model or network API is involved. Unsupported/missing OCR
// fails closed and leaves the accessibility-only path usable.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.Linq;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Windows.Forms;
using Windows.Graphics.Imaging;
using Windows.Media.Ocr;
using Windows.Storage.Streams;

public static partial class QuasnoozeScreen {
    const int MaxOcrCandidates = 240, MaxOcrWords = 4000, MaxOcrDimension = 4096, MaxOcrPixels = 8000000;
    static readonly Regex SensitiveOcrText = new Regex("\\b(?:password|passcode|passphrase|secret|credit card|social security)\\b", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
    static readonly Regex MaskedOcrText = new Regex("^[\u2022\u25cf*\u00b7]+$");

    [StructLayout(LayoutKind.Sequential)] struct OcrMouseInput {
        public int dx, dy; public uint mouseData, dwFlags, time; public UIntPtr dwExtraInfo;
    }
    [StructLayout(LayoutKind.Explicit)] struct OcrInputUnion {
        [FieldOffset(0)] public OcrMouseInput mi;
    }
    [StructLayout(LayoutKind.Sequential)] struct OcrInput { public uint type; public OcrInputUnion U; }
    [DllImport("user32.dll", SetLastError = true, ExactSpelling = true)]
    static extern uint SendInput(uint nInputs, OcrInput[] pInputs, int cbSize);

    static bool Intersects(QuasnoozeWindows.RECT a, QuasnoozeWindows.RECT b) {
        return a.Left < b.Right && a.Right > b.Left && a.Top < b.Bottom && a.Bottom > b.Top;
    }
    static bool IsWindowAtPoint(IntPtr handle, int x, int y) {
        IntPtr hit = QuasnoozeWindows.User32.WindowFromPoint(new QuasnoozeWindows.POINT { X = x, Y = y });
        return hit != IntPtr.Zero && QuasnoozeWindows.User32.GetAncestor(hit, 2) == handle; // GA_ROOT
    }

    static Bitmap CaptureForeground(out IntPtr handle, out Dictionary<string, object> window, out int originX, out int originY) {
        handle = QuasnoozeWindows.User32.GetForegroundWindow();
        originX = 0; originY = 0;
        if (handle == IntPtr.Zero || !QuasnoozeWindows.User32.IsWindow(handle))
            throw new QuasnoozeWindows.OsFailure("NO_FOREGROUND", "Local OCR needs a visible foreground window. No screenshot was taken and nothing was clicked.");
        if (QuasnoozeCompanion.IsOwnWindow(handle))
            throw new QuasnoozeWindows.OsFailure("OWN_WINDOW", "Quasnooze's own window cannot be used for OCR or clicked. Nothing was clicked.");
        if (!QuasnoozeWindows.User32.IsWindowVisible(handle) || QuasnoozeWindows.User32.IsIconic(handle))
            throw new QuasnoozeWindows.OsFailure("NO_FOREGROUND", "Local OCR needs a visible, non-minimised foreground window. No screenshot was taken and nothing was clicked.");

        QuasnoozeWindows.RECT bounds;
        if (!QuasnoozeWindows.User32.GetWindowRect(handle, out bounds))
            throw new QuasnoozeWindows.OsFailure("WINDOW_CHANGED", "The foreground window changed before OCR. No screenshot was taken and nothing was clicked.");
        Rectangle visible = SystemInformation.VirtualScreen;
        int left = Math.Max(bounds.Left, visible.Left), top = Math.Max(bounds.Top, visible.Top);
        int right = Math.Min(bounds.Right, visible.Right), bottom = Math.Min(bounds.Bottom, visible.Bottom);
        int width = right - left, height = bottom - top;
        if (width <= 0 || height <= 0)
            throw new QuasnoozeWindows.OsFailure("NO_FOREGROUND", "The foreground window is outside the visible desktop. No screenshot was taken and nothing was clicked.");
        if (width > MaxOcrDimension || height > MaxOcrDimension || (long)width * (long)height > MaxOcrPixels)
            throw new QuasnoozeWindows.OsFailure("OCR_BOUNDED", "The foreground window is too large for the bounded local OCR fallback. Resize it and try again; no screenshot was taken and nothing was clicked.");

        var bitmap = new Bitmap(width, height, PixelFormat.Format32bppArgb);
        try {
            using (var graphics = Graphics.FromImage(bitmap)) {
                graphics.CompositingMode = CompositingMode.SourceCopy;
                graphics.CopyFromScreen(new Point(left, top), Point.Empty, bitmap.Size);
                // The tray/widget is always-on-top and must never become an OCR
                // candidate or be visible in a fallback capture.
                IntPtr own = QuasnoozeCompanion.OwnWindowHandle();
                QuasnoozeWindows.RECT ownBounds;
                if (own != IntPtr.Zero && QuasnoozeWindows.User32.GetWindowRect(own, out ownBounds) && Intersects(bounds, ownBounds)) {
                    int x = Math.Max(left, ownBounds.Left) - left, y = Math.Max(top, ownBounds.Top) - top;
                    int w = Math.Min(right, ownBounds.Right) - left - x, h = Math.Min(bottom, ownBounds.Bottom) - top - y;
                    if (w > 0 && h > 0) graphics.FillRectangle(Brushes.Black, x, y, w, h);
                }
            }
        } catch (Win32Exception e) {
            bitmap.Dispose();
            throw new QuasnoozeWindows.OsFailure("OCR_FAILED", "Windows could not capture the in-memory OCR image; no screenshot was uploaded and nothing was clicked. " + e.Message);
        } catch (InvalidOperationException e) {
            bitmap.Dispose();
            throw new QuasnoozeWindows.OsFailure("OCR_FAILED", "Windows could not capture the in-memory OCR image; no screenshot was uploaded and nothing was clicked. " + e.Message);
        } catch (OutOfMemoryException) {
            bitmap.Dispose();
            throw new QuasnoozeWindows.OsFailure("OCR_BOUNDED", "Local OCR exceeded its memory bound. No screenshot was uploaded and nothing was clicked.");
        } catch (Exception) {
            bitmap.Dispose();
            throw;
        }
        window = WindowInfo(handle, true);
        originX = left; originY = top;
        return bitmap;
    }

    static async Task<SoftwareBitmap> ToSoftwareBitmap(Bitmap bitmap) {
        using (var memory = new System.IO.MemoryStream()) {
            bitmap.Save(memory, ImageFormat.Png);
            using (var stream = new InMemoryRandomAccessStream()) {
                using (var writer = new DataWriter(stream)) {
                    writer.WriteBytes(memory.ToArray());
                    await writer.StoreAsync().AsTask().ConfigureAwait(false);
                    writer.DetachStream();
                }
                stream.Seek(0);
                BitmapDecoder decoder = await BitmapDecoder.CreateAsync(stream).AsTask().ConfigureAwait(false);
                return await decoder.GetSoftwareBitmapAsync().AsTask().ConfigureAwait(false);
            }
        }
    }

    static Windows.Foundation.Rect OcrLineBounds(OcrLine line) {
        double left = 0, top = 0, right = 0, bottom = 0;
        bool first = true;
        foreach (OcrWord word in line.Words) {
            Windows.Foundation.Rect rect = word.BoundingRect;
            if (first) {
                left = rect.X; top = rect.Y; right = rect.X + rect.Width; bottom = rect.Y + rect.Height;
                first = false;
            } else {
                left = Math.Min(left, rect.X); top = Math.Min(top, rect.Y);
                right = Math.Max(right, rect.X + rect.Width); bottom = Math.Max(bottom, rect.Y + rect.Height);
            }
        }
        return first ? new Windows.Foundation.Rect() : new Windows.Foundation.Rect(left, top, right - left, bottom - top);
    }

    static void AddOcrCandidate(List<Dictionary<string, object>> elements, string text, Windows.Foundation.Rect rect, IntPtr handle, Dictionary<string, object> window, int originX, int originY, string controlType) {
        if (elements.Count >= MaxOcrCandidates) return;
        string clean = CleanText(text, MaxNameChars);
        if (clean.Length == 0 || SensitiveOcrText.IsMatch(clean) || MaskedOcrText.IsMatch(clean)) return;
        double x = originX + rect.X, y = originY + rect.Y, width = rect.Width, height = rect.Height;
        if (Double.IsNaN(x) || Double.IsInfinity(x) || Double.IsNaN(y) || Double.IsInfinity(y) ||
            Double.IsNaN(width) || Double.IsInfinity(width) || Double.IsNaN(height) || Double.IsInfinity(height) ||
            width <= 0 || height <= 0 || Math.Abs(x) > 1000000 || Math.Abs(y) > 1000000) return;
        // A foreground window can still be partly covered by an always-on-top
        // or overlapping window. Never attribute those pixels to the approved
        // window; hit-test the computed center against its root window.
        int centerX = (int)Math.Round(x + width / 2.0, MidpointRounding.AwayFromZero);
        int centerY = (int)Math.Round(y + height / 2.0, MidpointRounding.AwayFromZero);
        if (!IsWindowAtPoint(handle, centerX, centerY)) return;
        elements.Add(new Dictionary<string, object> {
            { "runtime_id", "ocr" },
            { "name", clean },
            { "control_type", controlType },
            { "window_handle", window["handle"] },
            { "rect", new Dictionary<string, object> {
                { "x", x }, { "y", y }, { "width", width }, { "height", height }
            } },
            { "enabled", true }, { "offscreen", false }, { "password", false },
            { "clickable", true }, { "source", "ocr" }
        });
    }

    static async Task<List<Dictionary<string, object>>> RecognizeCore(Bitmap bitmap, IntPtr handle, Dictionary<string, object> window, int originX, int originY) {
        var elements = new List<Dictionary<string, object>>();
        using (SoftwareBitmap software = await ToSoftwareBitmap(bitmap).ConfigureAwait(false)) {
            OcrEngine engine;
            try {
                engine = OcrEngine.TryCreateFromUserProfileLanguages();
            } catch (InvalidOperationException) { engine = null; }
              catch (COMException) { engine = null; }
            if (engine == null)
                throw new QuasnoozeWindows.OsFailure("OCR_UNAVAILABLE", "No local Windows OCR language is available. Accessibility-only search still works; no screenshot was uploaded and nothing was clicked.");
            OcrResult result = await engine.RecognizeAsync(software).AsTask().ConfigureAwait(false);
            int examined = 0;
            foreach (OcrLine line in result.Lines) {
                string lineText = CleanText(line.Text, MaxNameChars);
                bool excluded = lineText.Length == 0 || SensitiveOcrText.IsMatch(lineText) || MaskedOcrText.IsMatch(lineText);
                if (!excluded) AddOcrCandidate(elements, lineText, OcrLineBounds(line), handle, window, originX, originY, "OCR line");
                if (++examined >= MaxOcrWords || elements.Count >= MaxOcrCandidates) { elements.Add(null); break; }
                foreach (OcrWord word in line.Words) {
                    // If a line names a credential field, withhold its value
                    // words too; filtering only the label would leak the value.
                    if (!excluded) AddOcrCandidate(elements, word.Text, word.BoundingRect, handle, window, originX, originY, "OCR text");
                    if (++examined >= MaxOcrWords || elements.Count >= MaxOcrCandidates) { elements.Add(null); break; }
                }
                if (elements.Count > 0 && elements[elements.Count - 1] == null) break;
            }
        }
        return elements;
    }

    static List<Dictionary<string, object>> Recognize(Bitmap bitmap, IntPtr handle, Dictionary<string, object> window, int originX, int originY, out bool truncated) {
        try {
            List<Dictionary<string, object>> elements = Task.Run(async () => await RecognizeCore(bitmap, handle, window, originX, originY).ConfigureAwait(false)).GetAwaiter().GetResult();
            truncated = elements.Count > 0 && elements[elements.Count - 1] == null;
            if (truncated) elements.RemoveAt(elements.Count - 1);
            return elements;
        } catch (QuasnoozeWindows.OsFailure) { throw; }
          catch (TypeLoadException) { throw new QuasnoozeWindows.OsFailure("OCR_UNAVAILABLE", "This Windows build does not expose local OCR. Accessibility-only search still works; no screenshot was uploaded."); }
          catch (TypeInitializationException) { throw new QuasnoozeWindows.OsFailure("OCR_UNAVAILABLE", "Local Windows OCR could not start. Accessibility-only search still works; no screenshot was uploaded."); }
          catch (PlatformNotSupportedException) { throw new QuasnoozeWindows.OsFailure("OCR_UNAVAILABLE", "Local Windows OCR is not supported here. Accessibility-only search still works; no screenshot was uploaded."); }
          catch (COMException e) { throw new QuasnoozeWindows.OsFailure("OCR_FAILED", "Local OCR failed; no screenshot was uploaded and nothing was clicked. " + e.Message); }
          catch (InvalidOperationException e) { throw new QuasnoozeWindows.OsFailure("OCR_FAILED", "Local OCR failed; no screenshot was uploaded and nothing was clicked. " + e.Message); }
          catch (ArgumentException e) { throw new QuasnoozeWindows.OsFailure("OCR_FAILED", "Local OCR rejected the in-memory capture; no screenshot was uploaded and nothing was clicked. " + e.Message); }
          catch (OutOfMemoryException) { throw new QuasnoozeWindows.OsFailure("OCR_BOUNDED", "Local OCR exceeded its memory bound. No screenshot was uploaded and nothing was clicked."); }
    }

    public static Dictionary<string, object> DescribeOcr() {
        IntPtr handle; Dictionary<string, object> window; int originX, originY;
        using (Bitmap bitmap = CaptureForeground(out handle, out window, out originX, out originY)) {
            bool truncated;
            List<Dictionary<string, object>> elements = Recognize(bitmap, handle, window, originX, originY, out truncated);
            return new Dictionary<string, object> {
                { "windows", new List<Dictionary<string, object>> { window } },
                { "elements", elements },
                { "count", (double)elements.Count },
                { "windows_scanned", 1.0 },
                { "truncated", truncated },
                { "source", "ocr" },
                { "capture", "memory-only" },
                { "pixels_uploaded", false }
            };
        }
    }

    static OcrInput Mouse(int dx, int dy, uint flags) {
        return new OcrInput { type = 0, U = new OcrInputUnion { mi = new OcrMouseInput {
            dx = dx, dy = dy, mouseData = 0, dwFlags = flags, time = 0, dwExtraInfo = UIntPtr.Zero
        } } };
    }

    static void ClickOcrPixel(int x, int y, IntPtr expectedWindow) {
        Rectangle screen = SystemInformation.VirtualScreen;
        if (x < screen.Left || y < screen.Top || x >= screen.Right || y >= screen.Bottom)
            throw new QuasnoozeWindows.OsFailure("STALE_TARGET", "The OCR target moved outside the visible desktop. Nothing was clicked.");
        if (!IsWindowAtPoint(expectedWindow, x, y))
            throw new QuasnoozeWindows.OsFailure("WINDOW_CHANGED", "Another window now covers the approved OCR target. Nothing was clicked; search and approve it again.");
        int dx = (int)Math.Round((double)(x - screen.Left) * 65535.0 / Math.Max(1, screen.Width - 1));
        int dy = (int)Math.Round((double)(y - screen.Top) * 65535.0 / Math.Max(1, screen.Height - 1));
        dx = Math.Max(0, Math.Min(65535, dx)); dy = Math.Max(0, Math.Min(65535, dy));
        const uint move = 0x0001 | 0x8000, down = 0x0002 | 0x8000, up = 0x0004 | 0x8000;
        var inputs = new[] { Mouse(dx, dy, move), Mouse(dx, dy, down), Mouse(dx, dy, up) };
        if (SendInput(3, inputs, Marshal.SizeOf(typeof(OcrInput))) != 3)
            throw new QuasnoozeWindows.OsFailure("INVOKE_FAILED", "Windows did not confirm the complete OCR click request. The application's outcome is unknown; inspect it before retrying.");
    }

    public static Dictionary<string, object> ClickOcr(string handleText, string approvedTitle, string approvedProcess, string approvedName, string approvedControlType, string xText, string yText, string widthText, string heightText) {
        IntPtr handle;
        if (!TryHandle(handleText, out handle)) throw new QuasnoozeWindows.OsFailure("BAD_TARGET", "The approved OCR window handle is missing or malformed. Nothing was clicked.");
        if (String.IsNullOrEmpty(approvedName) || approvedName.Length > 200 || String.IsNullOrEmpty(approvedControlType) || approvedControlType.Length > 40)
            throw new QuasnoozeWindows.OsFailure("BAD_TARGET", "The approved OCR target snapshot is incomplete. Nothing was clicked.");
        double x, y, width, height;
        if (!Double.TryParse(xText, NumberStyles.Float, Invariant, out x) || !Double.TryParse(yText, NumberStyles.Float, Invariant, out y) ||
            !Double.TryParse(widthText, NumberStyles.Float, Invariant, out width) || !Double.TryParse(heightText, NumberStyles.Float, Invariant, out height) ||
            Double.IsNaN(x) || Double.IsInfinity(x) || Double.IsNaN(y) || Double.IsInfinity(y) ||
            Double.IsNaN(width) || Double.IsInfinity(width) || Double.IsNaN(height) || Double.IsInfinity(height) ||
            width <= 0 || height <= 0 || Math.Abs(x) > 1000000 || Math.Abs(y) > 1000000 || width > 1000000 || height > 1000000)
            throw new QuasnoozeWindows.OsFailure("BAD_TARGET", "The approved OCR rectangle is invalid. Nothing was clicked.");

        RequireWindow(handle, approvedTitle, approvedProcess);
        IntPtr current; Dictionary<string, object> window; int originX, originY;
        using (Bitmap bitmap = CaptureForeground(out current, out window, out originX, out originY)) {
            if (current != handle)
                throw new QuasnoozeWindows.OsFailure("NOT_FOREGROUND", "The approved OCR window is no longer in front. Nothing was clicked.");
            bool truncated;
            List<Dictionary<string, object>> elements = Recognize(bitmap, current, window, originX, originY, out truncated);
            List<Dictionary<string, object>> matches = elements.Where(e =>
                Convert.ToString(e["name"]) == CleanText(approvedName, MaxNameChars) &&
                Convert.ToString(e["control_type"]) == CleanText(approvedControlType, 40) &&
                SameRect(e, x, y, width, height)).ToList();
            if (matches.Count != 1)
                throw new QuasnoozeWindows.OsFailure("STALE_TARGET", "The approved OCR text or rectangle is no longer an unambiguous current match. Nothing was clicked; search and approve it again.");
            RequireWindow(handle, approvedTitle, approvedProcess);
            if (QuasnoozeWindows.User32.GetForegroundWindow() != handle)
                throw new QuasnoozeWindows.OsFailure("NOT_FOREGROUND", "The approved OCR window changed during revalidation. Nothing was clicked.");
            var rect = (Dictionary<string, object>)matches[0]["rect"];
            int clickX = (int)Math.Round(Convert.ToDouble(rect["x"], Invariant) + Convert.ToDouble(rect["width"], Invariant) / 2.0, MidpointRounding.AwayFromZero);
            int clickY = (int)Math.Round(Convert.ToDouble(rect["y"], Invariant) + Convert.ToDouble(rect["height"], Invariant) / 2.0, MidpointRounding.AwayFromZero);
            ClickOcrPixel(clickX, clickY, handle);
        }
        return new Dictionary<string, object> {
            { "handle", handle.ToInt64().ToString(Invariant) },
            { "title", CleanText(approvedTitle, 200) },
            { "process", CleanText(approvedProcess, 120) },
            { "name", CleanText(approvedName, MaxNameChars) },
            { "control_type", CleanText(approvedControlType, 40) },
            { "action", "ocr-click" },
            { "clicked", true },
            { "verification", "unverified" }
        };
    }

    public static string OcrSelfTest() {
        if (!SensitiveOcrText.IsMatch("Password") || !SensitiveOcrText.IsMatch("credit card") || !MaskedOcrText.IsMatch("\u2022\u2022\u2022\u2022"))
            throw new InvalidOperationException("OCR sensitive-text policy regression");
        var rect = new Dictionary<string, object> {
            { "rect", new Dictionary<string, object> {
                { "x", 10.0 }, { "y", 20.0 }, { "width", 30.0 }, { "height", 40.0 }
            } }
        };
        if (!SameRect(rect, 10, 20, 30, 40) || SameRect(rect, 12, 20, 30, 40))
            throw new InvalidOperationException("OCR rectangle policy regression");
        return "Local OCR sensitive-text and rectangle policies passed. No capture, OCR engine, network or UI was opened.";
    }
}
