using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

namespace ManGamesSetup
{
    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
            Dictionary<string, string> parsed = ParseArgs(args);
            if (parsed.ContainsKey("silent"))
            {
                string target = Value(parsed, "target", Path.Combine(Environment.CurrentDirectory, "MAN.GAMES WORLD CORE"));
                string mode = parsed.ContainsKey("full") ? "full" : "portable";
                try
                {
                    InstallerEngine.Install(mode, target, Value(parsed, "basezip", ""), Value(parsed, "corezip", ""),
                        delegate(string message, int percent) { Console.WriteLine(percent + "% " + message); });
                    if (!parsed.ContainsKey("no-launch")) Process.Start(Path.Combine(target, "MAN.GAMES WORLD CORE.exe"));
                }
                catch (Exception error)
                {
                    File.WriteAllText(Path.Combine(Path.GetTempPath(), "MAN.GAMES-WORLD-CORE-Setup-error.log"), error.ToString(), Encoding.UTF8);
                    Environment.ExitCode = 1;
                }
                return;
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new SetupForm());
        }

        private static Dictionary<string, string> ParseArgs(string[] args)
        {
            Dictionary<string, string> result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (string raw in args)
            {
                string value = raw.TrimStart('-', '/');
                int equals = value.IndexOf('=');
                if (equals < 0) result[value] = "true";
                else result[value.Substring(0, equals)] = value.Substring(equals + 1).Trim('"');
            }
            return result;
        }

        private static string Value(Dictionary<string, string> values, string key, string fallback)
        {
            string value;
            return values.TryGetValue(key, out value) ? value : fallback;
        }
    }

    internal sealed class SetupForm : Form
    {
        private readonly RadioButton portable = new RadioButton();
        private readonly RadioButton full = new RadioButton();
        private readonly TextBox target = new TextBox();
        private readonly Button browse = new Button();
        private readonly Button install = new Button();
        private readonly ProgressBar progress = new ProgressBar();
        private readonly Label status = new Label();

        internal SetupForm()
        {
            Text = "MAN.GAMES / ЯДРО МИРА — установка";
            ClientSize = new Size(680, 430);
            MinimumSize = new Size(696, 469);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(12, 15, 13);
            ForeColor = Color.White;
            Font = new Font("Segoe UI", 10F);

            Label title = NewLabel("MAN.GAMES / ЯДРО МИРА", 28, 24, 620, 42, 22F, FontStyle.Bold);
            Label lead = NewLabel("Автономное ядро, MAN.AI и голоса будут загружены из GitHub. Выберите способ установки.", 30, 74, 620, 44, 10F, FontStyle.Regular);
            Controls.Add(title);
            Controls.Add(lead);

            portable.Text = "Переносимая версия — папку можно скопировать на флешку";
            portable.Location = new Point(34, 133);
            portable.Size = new Size(600, 28);
            portable.Checked = true;
            portable.CheckedChanged += delegate { if (portable.Checked) SetDefaultTarget(); };
            Controls.Add(portable);

            full.Text = "Полная установка — создать ярлыки на рабочем столе и в меню «Пуск»";
            full.Location = new Point(34, 170);
            full.Size = new Size(600, 28);
            full.CheckedChanged += delegate { if (full.Checked) SetDefaultTarget(); };
            Controls.Add(full);

            Label pathLabel = NewLabel("Папка установки", 34, 217, 300, 24, 9F, FontStyle.Bold);
            Controls.Add(pathLabel);
            target.Location = new Point(34, 244);
            target.Size = new Size(520, 30);
            Controls.Add(target);
            browse.Text = "Обзор…";
            browse.Location = new Point(565, 242);
            browse.Size = new Size(82, 34);
            browse.Click += Browse;
            Controls.Add(browse);

            Label note = NewLabel("Полный комплект загружает около 26 ГБ. На время распаковки рекомендуется 55 ГБ свободного места.", 34, 286, 610, 42, 9F, FontStyle.Regular);
            note.ForeColor = Color.FromArgb(176, 183, 178);
            Controls.Add(note);

            progress.Location = new Point(34, 334);
            progress.Size = new Size(460, 22);
            Controls.Add(progress);
            status.Location = new Point(34, 363);
            status.Size = new Size(460, 42);
            status.Text = "Готово к установке.";
            Controls.Add(status);

            install.Text = "Установить";
            install.Location = new Point(510, 330);
            install.Size = new Size(137, 48);
            install.BackColor = Color.FromArgb(194, 255, 72);
            install.ForeColor = Color.Black;
            install.FlatStyle = FlatStyle.Flat;
            install.Click += BeginInstall;
            Controls.Add(install);

            SetDefaultTarget();
        }

        private Label NewLabel(string text, int x, int y, int width, int height, float size, FontStyle style)
        {
            return new Label { Text = text, Location = new Point(x, y), Size = new Size(width, height), Font = new Font("Segoe UI", size, style) };
        }

        private void SetDefaultTarget()
        {
            target.Text = portable.Checked
                ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "MAN.GAMES WORLD CORE Portable")
                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "MAN.GAMES", "WORLD CORE");
        }

        private void Browse(object sender, EventArgs e)
        {
            using (FolderBrowserDialog dialog = new FolderBrowserDialog())
            {
                dialog.Description = "Выберите папку, внутри которой будет создана папка MAN.GAMES WORLD CORE";
                dialog.SelectedPath = Directory.Exists(target.Text) ? target.Text : Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory);
                if (dialog.ShowDialog(this) == DialogResult.OK) target.Text = Path.Combine(dialog.SelectedPath, "MAN.GAMES WORLD CORE");
            }
        }

        private void BeginInstall(object sender, EventArgs e)
        {
            string selectedTarget = target.Text.Trim();
            if (selectedTarget.Length == 0 || !Path.IsPathRooted(selectedTarget))
            {
                MessageBox.Show(this, "Выберите абсолютный путь установки.", Text, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                return;
            }
            if (Directory.Exists(selectedTarget) && Directory.GetFileSystemEntries(selectedTarget).Length > 0)
            {
                DialogResult answer = MessageBox.Show(this, "Папка уже содержит файлы. Ядро будет обновлено, а PortableData сохранена. Продолжить?", Text, MessageBoxButtons.YesNo, MessageBoxIcon.Question);
                if (answer != DialogResult.Yes) return;
            }

            install.Enabled = false;
            browse.Enabled = false;
            portable.Enabled = false;
            full.Enabled = false;
            string selectedMode = full.Checked ? "full" : "portable";
            Thread worker = new Thread(delegate()
            {
                try
                {
                    InstallerEngine.Install(selectedMode, selectedTarget, "", "", Report);
                    BeginInvoke((MethodInvoker)delegate
                    {
                        progress.Value = 100;
                        status.Text = "Установка завершена.";
                        install.Text = "Запустить";
                        install.Enabled = true;
                        install.Click -= BeginInstall;
                        install.Click += delegate { Process.Start(Path.Combine(selectedTarget, "MAN.GAMES WORLD CORE.exe")); Close(); };
                        MessageBox.Show(this, "MAN.GAMES / ЯДРО МИРА установлено и готово к работе.", Text, MessageBoxButtons.OK, MessageBoxIcon.Information);
                    });
                }
                catch (Exception error)
                {
                    BeginInvoke((MethodInvoker)delegate
                    {
                        status.Text = "Ошибка установки.";
                        install.Enabled = true;
                        browse.Enabled = true;
                        portable.Enabled = true;
                        full.Enabled = true;
                        MessageBox.Show(this, error.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
                    });
                }
            });
            worker.IsBackground = true;
            worker.Start();
        }

        private void Report(string message, int percent)
        {
            BeginInvoke((MethodInvoker)delegate
            {
                status.Text = message;
                progress.Value = Math.Max(0, Math.Min(100, percent));
            });
        }
    }

    internal static class InstallerEngine
    {
        private const string BaseRelease = "https://github.com/ANGRY1Knoby/my-projekt/releases/download/v0.6.0/";
        private const string CoreUrl = "https://github.com/ANGRY1Knoby/my-projekt/releases/download/v0.6.0/MAN.GAMES-WORLD-CORE-v0.11.1-core.zip";
        private const string BaseZipHash = "A9A27F7640A03EC8B6DC82E934452C969C22706A2607EA5FA47CE2BEB967E7BE";
        private const string CoreZipHash = "__CORE_SHA256__";
        private static readonly string[] PartHashes = {
            "512483AEFF1E6A62350CC4B78C2DF257FB431F76B88A15A8DAA00A220C4ECBEB",
            "57C70ABE0F70600B7605A0864181BC23470F5C09DB46F6CB059C2B7F0FD851F1",
            "C44E68BEE8813BEBDD7B086C33396F42C3BE4ABF6BA75B97DF0AC1C90A1A86BB",
            "CD3549EF36EB2F1B01CB685CA84909240D64630C221BEC703614170B879EAC09",
            "71BDB72D875D357C8CFDBA241FFDF42C9FB847BA4F1D5C13D2BE86641D27FB6D",
            "B0E6931A29A856C28977A04178594BA57CA43C1478A2A40D922FF99DD254F3B5",
            "9500522B313E34B4B78326D5563A3F7FF820097C28357468DAC8170EE08CE1F0",
            "B3BF24D993ADC5200B57FC7548CF531262120BF88A2539AC06ECF086B695EC6A",
            "1C2C4DB147EADA31F3DA6C55BD817DDB3AB7773D635A14FB6570AF192223BA6B",
            "7A45E61DC4E6D44B1D6201EF4FFB57A245A4C488EE8D08F0543BF6AEB69B3FC6",
            "2E64ED2FF7D965FEF4EB736344FF1A7367352A77FD45384C604621814C419BF6",
            "EA43BDF75E8407596994E950063F64538AC272E8EF8D1EC6B55EDC5E3BD29391",
            "F81C0AD921790E492FCC12F2184090FDB42D994794DBECFFA8ED4EC39C0420A2"
        };

        internal static void Install(string mode, string target, string localBaseZip, string localCoreZip, Action<string, int> report)
        {
            target = Path.GetFullPath(target);
            string parent = Directory.GetParent(target).FullName;
            Directory.CreateDirectory(parent);
            string work = target + ".setup-work";
            string backup = target + ".previous";
            SafeDeleteDirectory(work);
            SafeDeleteDirectory(backup);
            Directory.CreateDirectory(work);

            try
            {
                string baseZip = localBaseZip;
                if (baseZip.Length == 0) baseZip = DownloadBase(work, report);
                report("Проверка автономного комплекта…", 58);
                VerifyHash(baseZip, BaseZipHash);

                string coreZip = localCoreZip;
                if (coreZip.Length == 0)
                {
                    coreZip = Path.Combine(work, "core.zip");
                    Download(CoreUrl, coreZip, delegate(long current, long total)
                    {
                        int value = total > 0 ? 58 + (int)(current * 7 / total) : 60;
                        report("Загрузка нового ядра…", value);
                    });
                }
                VerifyHash(coreZip, CoreZipHash);

                string baseExtract = Path.Combine(work, "base");
                string final = Path.Combine(work, "final");
                Directory.CreateDirectory(baseExtract);
                Directory.CreateDirectory(final);
                report("Распаковка автономных компонентов…", 67);
                ExtractArchive(baseZip, baseExtract);
                string legacyRoot = FindLegacyRoot(baseExtract);
                Directory.Move(Path.Combine(legacyRoot, "PortableAI"), Path.Combine(final, "PortableAI"));

                report("Установка нового программного ядра…", 82);
                ExtractArchive(coreZip, final);
                PruneAndAliasModel(Path.Combine(final, "PortableAI", "Ollama", "models"));
                CleanupPortableAi(Path.Combine(final, "PortableAI"));
                PreservePortableData(target, final);
                File.WriteAllText(Path.Combine(final, "runtime-config.json"), "{\r\n  \"portable\": " + (mode == "portable" ? "true" : "false") + "\r\n}\r\n", new UTF8Encoding(false));

                report("Переключение на новую версию…", 94);
                if (Directory.Exists(target)) Directory.Move(target, backup);
                Directory.Move(final, target);
                SafeDeleteDirectory(backup);
                if (mode == "full") CreateShortcuts(target);
                report("Готово.", 100);
            }
            catch
            {
                if (!Directory.Exists(target) && Directory.Exists(backup)) Directory.Move(backup, target);
                throw;
            }
            finally
            {
                SafeDeleteDirectory(work);
            }
        }

        private static string DownloadBase(string work, Action<string, int> report)
        {
            string parts = Path.Combine(work, "parts");
            Directory.CreateDirectory(parts);
            for (int index = 0; index < PartHashes.Length; index++)
            {
                string name = "MYTHOS-Story-Director-0.6.0-portable-win64.zip.part" + (index + 1).ToString("00");
                string path = Path.Combine(parts, name);
                int partNumber = index + 1;
                Download(BaseRelease + name, path, delegate(long current, long total)
                {
                    int value = (int)(((index + (total > 0 ? (double)current / total : 0)) / PartHashes.Length) * 55);
                    report("Загрузка автономного комплекта: часть " + partNumber + " из " + PartHashes.Length, value);
                });
                VerifyHash(path, PartHashes[index]);
            }

            string combined = Path.Combine(work, "base.zip");
            using (FileStream output = File.Create(combined))
            {
                for (int index = 0; index < PartHashes.Length; index++)
                {
                    string name = "MYTHOS-Story-Director-0.6.0-portable-win64.zip.part" + (index + 1).ToString("00");
                    using (FileStream input = File.OpenRead(Path.Combine(parts, name))) input.CopyTo(output, 1024 * 1024);
                }
            }
            return combined;
        }

        private static void Download(string url, string output, Action<long, long> progress)
        {
            HttpWebRequest request = (HttpWebRequest)WebRequest.Create(url);
            request.AllowAutoRedirect = true;
            request.UserAgent = "MAN.GAMES-WORLD-CORE-Setup/0.11.1";
            request.Timeout = 30000;
            request.ReadWriteTimeout = 30000;
            using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
            using (Stream input = response.GetResponseStream())
            using (FileStream file = File.Create(output))
            {
                byte[] buffer = new byte[1024 * 1024];
                long received = 0;
                int read;
                while ((read = input.Read(buffer, 0, buffer.Length)) > 0)
                {
                    file.Write(buffer, 0, read);
                    received += read;
                    progress(received, response.ContentLength);
                }
            }
        }

        private static void VerifyHash(string path, string expected)
        {
            using (SHA256 sha = SHA256.Create())
            using (FileStream stream = File.OpenRead(path))
            {
                string actual = BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "");
                if (!actual.Equals(expected, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("Контрольная сумма не совпала: " + Path.GetFileName(path));
            }
        }

        private static string FindLegacyRoot(string extraction)
        {
            foreach (string directory in Directory.GetDirectories(extraction))
            {
                if (Directory.Exists(Path.Combine(directory, "PortableAI"))) return directory;
            }
            throw new InvalidDataException("В автономном комплекте не найдена папка PortableAI.");
        }

        private static void ExtractArchive(string archive, string destination)
        {
            ProcessStartInfo info = new ProcessStartInfo();
            info.FileName = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.System), "tar.exe");
            info.Arguments = "-xf \"" + archive + "\" -C \"" + destination + "\"";
            info.UseShellExecute = false;
            info.CreateNoWindow = true;
            using (Process process = Process.Start(info))
            {
                process.WaitForExit();
                if (process.ExitCode != 0) throw new InvalidDataException("Не удалось распаковать " + Path.GetFileName(archive) + ".");
            }
        }

        private static void PruneAndAliasModel(string models)
        {
            string source = Path.Combine(models, "manifests", "registry.ollama.ai", "library", "qwen3", "14b");
            if (!File.Exists(source)) throw new InvalidDataException("В комплекте не найдена модель MAN.AI.");
            string manifest = File.ReadAllText(source, Encoding.UTF8);
            HashSet<string> required = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (Match match in Regex.Matches(manifest, "\"digest\"\\s*:\\s*\"(sha256:[0-9a-f]+)\"", RegexOptions.IgnoreCase))
                required.Add(match.Groups[1].Value.Replace(':', '-'));
            string manifests = Path.Combine(models, "manifests");
            SafeDeleteDirectory(manifests);
            string alias = Path.Combine(manifests, "registry.ollama.ai", "library", "man-ai", "latest");
            Directory.CreateDirectory(Path.GetDirectoryName(alias));
            File.WriteAllText(alias, manifest, new UTF8Encoding(false));
            string blobs = Path.Combine(models, "blobs");
            foreach (string blob in Directory.GetFiles(blobs))
            {
                if (!required.Contains(Path.GetFileName(blob))) File.Delete(blob);
            }
            foreach (string name in required)
            {
                if (!File.Exists(Path.Combine(blobs, name))) throw new InvalidDataException("Повреждён комплект MAN.AI: отсутствует " + name);
            }
        }

        private static void PreservePortableData(string current, string final)
        {
            string destination = Path.Combine(final, "PortableData");
            Directory.CreateDirectory(destination);
            string source = Path.Combine(current, "PortableData");
            if (Directory.Exists(source)) CopyDirectory(source, destination, true);
        }

        private static void CleanupPortableAi(string portableAi)
        {
            string[] removableDirectories = {
                Path.Combine(portableAi, "CosyVoice", "__pycache__"),
                Path.Combine(portableAi, "Silero", "__pycache__"),
                Path.Combine(portableAi, "CosyVoice", "repository", ".git"),
                Path.Combine(portableAi, "CosyVoice", "repository", ".github"),
                Path.Combine(portableAi, "CosyVoice", "repository", "docker"),
                Path.Combine(portableAi, "CosyVoice", "repository", "examples"),
                Path.Combine(portableAi, "Python", ".temp"),
                Path.Combine(portableAi, "Python", "cpython-3.10-windows-x86_64-none")
            };
            foreach (string directory in removableDirectories) SafeDeleteDirectory(directory);

            string output = Path.Combine(portableAi, "CosyVoice", "output");
            if (Directory.Exists(output))
            {
                foreach (string wav in Directory.GetFiles(output, "*.wav")) File.Delete(wav);
            }
            string sileroOutput = Path.Combine(portableAi, "Silero", "output");
            if (Directory.Exists(sileroOutput))
            {
                foreach (string wav in Directory.GetFiles(sileroOutput, "*.wav")) File.Delete(wav);
            }

            string ollama = Path.Combine(portableAi, "Ollama");
            string[] obsoleteOllamaFiles = { "app.ico", "ollama app.exe", "unins000.dat", "unins000.exe", "unins000.msg" };
            foreach (string name in obsoleteOllamaFiles)
            {
                string file = Path.Combine(ollama, name);
                if (File.Exists(file)) File.Delete(file);
            }
        }

        private static void CopyDirectory(string source, string target, bool overwrite)
        {
            Directory.CreateDirectory(target);
            foreach (string file in Directory.GetFiles(source)) File.Copy(file, Path.Combine(target, Path.GetFileName(file)), overwrite);
            foreach (string directory in Directory.GetDirectories(source)) CopyDirectory(directory, Path.Combine(target, Path.GetFileName(directory)), overwrite);
        }

        private static void CreateShortcuts(string target)
        {
            string exe = Path.Combine(target, "MAN.GAMES WORLD CORE.exe");
            string content = "[InternetShortcut]\r\nURL=file:///" + exe.Replace("\\", "/").Replace(" ", "%20") + "\r\nIconFile=" + exe + "\r\nIconIndex=0\r\n";
            string desktop = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "MAN.GAMES ЯДРО МИРА.url");
            string menu = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "MAN.GAMES");
            Directory.CreateDirectory(menu);
            File.WriteAllText(desktop, content, Encoding.Default);
            File.WriteAllText(Path.Combine(menu, "ЯДРО МИРА.url"), content, Encoding.Default);
        }

        private static void SafeDeleteDirectory(string path)
        {
            if (!Directory.Exists(path)) return;
            Directory.Delete(path, true);
        }
    }
}
