// Physical-microphone acceptance capture (issue #161) — the scripted half of
// docs/VOICE-HARDWARE-V1.md. A console session on a real Windows 10/11
// machine: the tester speaks the corpus utterances, System.Speech hears them
// on the Windows default microphone, and the recognized text is written to a
// results JSON that scripts/evaluate-voice-hardware.js scores. Optional
// phases: an ambient wake-word false-accept monitor, and the mute/release +
// screen-reader/reduced-motion checklists.
//
// Boundaries, kept the same as desktop/SpeechDoctor.cs:
//   • a default-No consent dialog appears before the microphone opens;
//   • no audio file is written and nothing is sent over the network;
//   • a recognized transcript is never executed as a command;
//   • this component publishes no percentage — the scorer does that, and it
//     withholds anything under the sample minimum rather than rounding it.
//
// This is a tester-driven acceptance instrument, not part of the resident
// product path: it opens the microphone only while a person is sitting at
// the console answering prompts.
using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Speech.Recognition;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

public static class QuasnoozeVoiceHardware {
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    static readonly string[] Rooms = new[] { "quiet", "kitchen-noise" };
    static readonly string[] MuteChecks = new[] {
        "mute releases recognition",
        "restart starts muted",
        "no recognition during work or speech",
        "quit releases the microphone",
        "page hidden releases the microphone"
    };
    const string WakePhrase = "hey quasnooze";
    const float WakeConfidence = 0.78f;
    const string BootstrapNote = "no physical-microphone acceptance run has been recorded yet — this report is the slot for one. Capture on a Windows 10/11 machine with `npm run desktop:voice-hardware -- --room quiet` (and `--room kitchen-noise --wake 60` for the second room plus the hour of ambient wake monitoring), then re-run `node scripts/evaluate-voice-hardware.js`. Until then every row below says not run: an unperformed acceptance publishes no percentage, not a placeholder one.";

    static string Prompt(string label) {
        Console.Write(label);
        string line = Console.ReadLine();
        return line == null ? "" : line.Trim();
    }

    static Dictionary<string, object> LoadExisting(string outPath) {
        if (!File.Exists(outPath)) return null;
        try {
            return Json.DeserializeObject(File.ReadAllText(outPath)) as Dictionary<string, object>;
        }
        catch (IOException) { return null; }
        catch (UnauthorizedAccessException) { return null; }
        catch (System.Runtime.Serialization.SerializationException) { return null; }
        catch (ArgumentException) { return null; }
        catch (NotSupportedException) { return null; }
    }

    static void Save(string outPath, Dictionary<string, object> results) {
        string dir = Path.GetDirectoryName(outPath);
        if (!String.IsNullOrEmpty(dir) && !Directory.Exists(dir)) Directory.CreateDirectory(dir);
        // Atomic enough for a console tool: write beside the target, then move
        // over it, so an interrupted run never leaves half a results file.
        string tmp = outPath + ".tmp";
        File.WriteAllText(tmp, Json.Serialize(results) + Environment.NewLine);
        if (File.Exists(outPath)) File.Delete(outPath);
        File.Move(tmp, outPath);
    }

    static List<Dictionary<string, object>> ExistingTrials(Dictionary<string, object> existing) {
        var trials = new List<Dictionary<string, object>>();
        if (existing == null) return trials;
        object trialsValue;
        if (!existing.TryGetValue("trials", out trialsValue)) return trials;
        var rows = trialsValue as object[];
        if (rows == null) return trials;
        foreach (var trial in rows.OfType<Dictionary<string, object>>()) {
            trials.Add(trial);
        }
        return trials;
    }

    static Dictionary<string, object> ExistingSection(Dictionary<string, object> existing, string key) {
        object value;
        if (existing != null && existing.TryGetValue(key, out value)) {
            var section = value as Dictionary<string, object>;
            if (section != null) return section;
        }
        return new Dictionary<string, object>();
    }

    /// <summary>
    /// Merge this session's capture into one results document. Re-running a
    /// room replaces that room's trials instead of stacking them; the other
    /// room's trials, the wake monitor and the checklists survive untouched.
    /// </summary>
    static Dictionary<string, object> BuildResults(Dictionary<string, object> existing, Dictionary<string, object> device,
        List<Dictionary<string, object>> trials, Dictionary<string, object> wake, List<Dictionary<string, object>> muteRelease,
        Dictionary<string, object> accessibility) {
        bool performed = trials.Count > 0;
        var results = new Dictionary<string, object>();
        results["kind"] = "quasnooze-voice-hardware";
        results["schemaVersion"] = 1;
        results["corpusVersion"] = 1;
        results["performed"] = performed;
        results["status"] = performed ? "run" : "not-run";
        if (performed) {
            results["note"] = "";
            results["device"] = device;
        } else {
            object note = null;
            if (existing != null) existing.TryGetValue("note", out note);
            results["note"] = note == null || String.IsNullOrEmpty(Convert.ToString(note)) ? BootstrapNote : note;
            results["device"] = null;
        }
        results["trials"] = trials.ToArray();
        results["wakeWord"] = wake;
        results["muteRelease"] = muteRelease.ToArray();
        results["accessibility"] = accessibility;
        return results;
    }

    public static string Run(string corpusPath, string outPath, string room, int wakeMinutes, int limit, string nodeVersion) {
        var envelope = new Dictionary<string, object>();
        envelope["kind"] = "quasnooze-voice-hardware-capture";
        try {
            if (!Rooms.Contains(room ?? "")) throw new InvalidOperationException("-Room must be quiet or kitchen-noise");
            if (String.IsNullOrEmpty(corpusPath) || !File.Exists(corpusPath)) throw new InvalidOperationException("corpus not found: " + corpusPath);
            if (String.IsNullOrEmpty(outPath)) throw new InvalidOperationException("-Out path is required");

            var corpus = Json.DeserializeObject(File.ReadAllText(corpusPath)) as Dictionary<string, object>;
            object rawUtterances = null;
            if (corpus == null || !corpus.TryGetValue("utterances", out rawUtterances)) throw new InvalidOperationException("corpus is not the speech corpus JSON");
            var rows = rawUtterances as object[];
            if (rows == null || rows.Length == 0) throw new InvalidOperationException("corpus has no utterances");
            var utterances = rows.Cast<Dictionary<string, object>>().ToList();
            if (limit > 0 && limit < utterances.Count) utterances = utterances.Take(limit).ToList();

            var infos = SpeechRecognitionEngine.InstalledRecognizers();
            var info = infos.FirstOrDefault(x => x.Culture.Name == "en-IN")
                ?? infos.FirstOrDefault(x => x.Culture.Name == "en-US")
                ?? infos.FirstOrDefault(x => x.Culture.TwoLetterISOLanguageName == "en");
            if (info == null) throw new InvalidOperationException("No English desktop System.Speech recognizer. Install an English speech pack in Windows Settings, then retry. No cloud fallback is used.");

            var existing = LoadExisting(outPath);

            Console.WriteLine("Quasnooze voice hardware acceptance capture");
            Console.WriteLine("Room: " + room + " · recognizer: " + info.Culture.Name + " (" + info.Description + ")");
            Console.WriteLine("No audio file is written, nothing is sent over the network, and no recognized transcript is executed.");
            Console.WriteLine("Results file: " + outPath);
            Console.WriteLine();

            if (MessageBox.Show(
                "Open the Windows default microphone for the Quasnooze hardware acceptance run? You will be asked to speak the corpus utterances one at a time. Recognized text is written to the results JSON you chose; no audio file is saved, nothing is uploaded, and no command is ever executed from a transcript.",
                "Quasnooze hardware acceptance",
                MessageBoxButtons.YesNo, MessageBoxIcon.Information, MessageBoxDefaultButton.Button2) != DialogResult.Yes) {
                envelope["status"] = "consent-declined";
                return Json.Serialize(envelope);
            }

            // ── device, recognizer, room description ─────────────────────
            var device = new Dictionary<string, object>();
            string previousDate = null;
            object rawOldDevice = null;
            if (existing != null && existing.TryGetValue("device", out rawOldDevice)) {
                var oldDevice = rawOldDevice as Dictionary<string, object>;
                object oldDate = null;
                if (oldDevice != null && oldDevice.TryGetValue("date", out oldDate)) previousDate = Convert.ToString(oldDate);
            }
            device["date"] = String.IsNullOrEmpty(previousDate) ? DateTime.Now.ToString("yyyy-MM-dd") : previousDate;
            device["os"] = Environment.OSVersion.VersionString;
            device["osBuild"] = Environment.OSVersion.Version.ToString();
            device["node"] = String.IsNullOrEmpty(nodeVersion) ? "unknown" : nodeVersion;
            var recognizer = new Dictionary<string, object>();
            recognizer["culture"] = info.Culture.Name;
            recognizer["description"] = info.Description;
            device["recognizer"] = recognizer;
            string microphone = Prompt("Microphone (Windows default device name, Enter to accept 'Windows default recording device'): ");
            device["microphone"] = microphone.Length == 0 ? "Windows default recording device" : microphone;
            string conditions = Prompt("Room conditions for '" + room + "' (what the room sounds like): ");
            var rooms = new Dictionary<string, object>();
            object existingDevice = null;
            if (existing != null && existing.TryGetValue("device", out existingDevice)) {
                var oldDevice = existingDevice as Dictionary<string, object>;
                object oldRooms = null;
                if (oldDevice != null && oldDevice.TryGetValue("rooms", out oldRooms)) {
                    var map = oldRooms as Dictionary<string, object>;
                    if (map != null) foreach (var pair in map) rooms[pair.Key] = pair.Value;
                }
            }
            rooms[room] = conditions.Length == 0 ? "not described" : conditions;
            device["rooms"] = rooms;

            // ── speak the corpus, one utterance at a time ────────────────
            var trials = ExistingTrials(existing);
            var thisRunIds = new HashSet<string>(utterances.Select(u => Convert.ToString(u["id"])));
            trials.RemoveAll(t => Convert.ToString(t["room"]) == room && thisRunIds.Contains(Convert.ToString(t["id"])));

            Console.WriteLine();
            Console.WriteLine("Speak " + utterances.Count + " utterance(s). Enter starts the microphone; type skip to leave one unrecorded.");
            int index = 0;
            int recorded = 0;
            foreach (var u in utterances) {
                index++;
                string id = Convert.ToString(u["id"]);
                string reference = Convert.ToString(u["reference"]);
                Console.WriteLine();
                Console.WriteLine("[" + index + "/" + utterances.Count + "] say: " + reference);
                string answer = Prompt("Enter to listen, or type skip: ");
                if (answer.Equals("skip", StringComparison.OrdinalIgnoreCase)) continue;
                string heard = "";
                double confidence = 0;
                try {
                    using (var engine = new SpeechRecognitionEngine(info)) {
                        // The shipped capture grammars: quick commands plus free
                        // dictation — the same path the resident host uses.
                        QuasnoozeCompanion.LoadCaptureGrammars(engine, info.Culture);
                        engine.InitialSilenceTimeout = TimeSpan.FromSeconds(10);
                        engine.BabbleTimeout = TimeSpan.FromSeconds(8);
                        engine.SetInputToDefaultAudioDevice();
                        var result = engine.Recognize(TimeSpan.FromSeconds(15));
                        if (result != null) {
                            heard = result.Text ?? "";
                            confidence = result.Confidence;
                        }
                    }
                } catch (InvalidOperationException e) {
                    Console.WriteLine("  recognizer error: " + e.Message);
                } catch (ArgumentException e) {
                    Console.WriteLine("  recognizer error: " + e.Message);
                } catch (IOException e) {
                    Console.WriteLine("  recognizer error: " + e.Message);
                }
                Console.WriteLine("  heard: " + (heard.Length == 0 ? "(nothing)" : heard) +
                    (confidence > 0 ? "  [confidence " + confidence.ToString("0.000") + "]" : ""));
                var trial = new Dictionary<string, object>();
                trial["id"] = id;
                trial["room"] = room;
                trial["heard"] = heard;
                trial["confidence"] = Math.Round(confidence, 3);
                trials.Add(trial);
                recorded++;
            }

            // ── ambient wake-word false-accept monitor (optional) ────────
            var wake = ExistingSection(existing, "wakeWord");
            if (!wake.ContainsKey("performed")) {
                wake["performed"] = false;
                wake["phrase"] = WakePhrase;
                wake["ambientMinutes"] = 0;
                wake["falseAccepts"] = 0;
                wake["notes"] = "";
            }
            if (wakeMinutes > 0) {
                Console.WriteLine();
                Console.WriteLine("Ambient wake monitor for up to " + wakeMinutes + " minute(s), phrase '" + WakePhrase + "'.");
                Console.WriteLine("Background speech (TV, another person) may be counted as a false accept — that is the point. Only the count is kept; no transcript, no audio. Press any key to stop early.");
                Prompt("Enter to start the ambient monitor: ");
                int falseAccepts = 0;
                double elapsedMinutes;
                using (var engine = new SpeechRecognitionEngine(info)) {
                    var builder = new GrammarBuilder();
                    builder.Culture = info.Culture;
                    builder.Append(new Choices(WakePhrase, "quasnooze"));
                    engine.LoadGrammar(new Grammar(builder));
                    engine.SetInputToDefaultAudioDevice();
                    // Lambdas, like the resident host and SpeechDoctor: the
                    // event-arg types are inferred, never named.
                    engine.SpeechRecognized += (s, e) => {
                        if (e.Result.Confidence >= WakeConfidence) Interlocked.Increment(ref falseAccepts);
                    };
                    using (var completed = new ManualResetEvent(false)) {
                        engine.RecognizeCompleted += (s, e) => completed.Set();
                        engine.RecognizeAsync(RecognizeMode.Multiple);
                        DateTime started = DateTime.UtcNow;
                        // KeyAvailable throws when stdin is not a console; fall
                        // back to running the full duration instead of aborting.
                        bool interactive = true;
                        while ((DateTime.UtcNow - started).TotalMinutes < wakeMinutes) {
                            if (interactive) {
                                try {
                                    if (Console.KeyAvailable) { Console.ReadKey(true); break; }
                                } catch (InvalidOperationException) { interactive = false; }
                            }
                            Thread.Sleep(250);
                        }
                        elapsedMinutes = (DateTime.UtcNow - started).TotalMinutes;
                        engine.RecognizeAsyncCancel();
                        completed.WaitOne(5000);
                    }
                }
                wake["performed"] = true;
                wake["phrase"] = WakePhrase;
                wake["ambientMinutes"] = Math.Round(elapsedMinutes, 1);
                wake["falseAccepts"] = falseAccepts;
                Console.WriteLine("Ambient monitor: " + falseAccepts + " false accept(s) over " + wake["ambientMinutes"] + " minute(s).");
            }

            // ── mute/release and accessibility checklists (optional) ─────
            var muteRelease = new List<Dictionary<string, object>>();
            object rawMuteRelease = null;
            if (existing != null && existing.TryGetValue("muteRelease", out rawMuteRelease)) {
                var rows2 = rawMuteRelease as object[];
                if (rows2 != null) foreach (var entry in rows2.OfType<Dictionary<string, object>>()) {
                    muteRelease.Add(entry);
                }
            }
            var accessibility = ExistingSection(existing, "accessibility");
            string runChecklists = Prompt("Run the mute/release and accessibility checklists now? [y/N]: ");
            if (runChecklists.Equals("y", StringComparison.OrdinalIgnoreCase) || runChecklists.Equals("yes", StringComparison.OrdinalIgnoreCase)) {
                Console.WriteLine("Perform each check against the running product first, then record what actually happened.");
                foreach (string check in MuteChecks) {
                    string result = Prompt("  " + check + " — [p]ass / [f]ail / [n]ot run: ").ToLowerInvariant();
                    string notes = Prompt("    notes (Enter for none): ");
                    string mapped = result == "p" ? "pass" : result == "f" ? "fail" : "not-run";
                    muteRelease.RemoveAll(taken => Convert.ToString(taken["check"]) == check);
                    var record = new Dictionary<string, object>();
                    record["check"] = check;
                    record["result"] = mapped;
                    record["notes"] = notes;
                    muteRelease.Add(record);
                }
                string at = Prompt("  screen reader used for the widget pass (Enter to skip): ");
                string screenResult = Prompt("  screen reader pass — [p]ass / [f]ail / [n]ot run: ").ToLowerInvariant();
                string screenNotes = Prompt("    notes (Enter for none): ");
                var screen = new Dictionary<string, object>();
                screen["result"] = screenResult == "p" ? "pass" : screenResult == "f" ? "fail" : "not-run";
                screen["at"] = at;
                screen["notes"] = screenNotes;
                accessibility["screenReader"] = screen;
                string motionResult = Prompt("  reduced motion pass (OS or in-app preference) — [p]ass / [f]ail / [n]ot run: ").ToLowerInvariant();
                string motionNotes = Prompt("    notes (Enter for none): ");
                var motion = new Dictionary<string, object>();
                motion["result"] = motionResult == "p" ? "pass" : motionResult == "f" ? "fail" : "not-run";
                motion["notes"] = motionNotes;
                accessibility["reducedMotion"] = motion;
            }
            if (!accessibility.ContainsKey("screenReader")) {
                var screen = new Dictionary<string, object>();
                screen["result"] = "not-run";
                screen["at"] = "";
                screen["notes"] = "";
                accessibility["screenReader"] = screen;
            }
            if (!accessibility.ContainsKey("reducedMotion")) {
                var motion = new Dictionary<string, object>();
                motion["result"] = "not-run";
                motion["notes"] = "";
                accessibility["reducedMotion"] = motion;
            }

            var results = BuildResults(existing, device, trials, wake, muteRelease, accessibility);
            Save(outPath, results);

            envelope["status"] = "written";
            envelope["out"] = outPath;
            envelope["room"] = room;
            envelope["recordedThisSession"] = recorded;
            envelope["trialsTotal"] = trials.Count;
            Console.WriteLine();
            Console.WriteLine("Wrote " + trials.Count + " trial(s) total to " + outPath + " (" + recorded + " this session, room " + room + ").");
            Console.WriteLine("Next: score it with `node scripts/evaluate-voice-hardware.js` — conditions under the sample minimum report withheld, never a percentage.");
        } catch (IOException e) {
            envelope["status"] = "failed";
            envelope["error"] = e.Message;
        } catch (UnauthorizedAccessException e) {
            envelope["status"] = "failed";
            envelope["error"] = e.Message;
        } catch (InvalidOperationException e) {
            envelope["status"] = "failed";
            envelope["error"] = e.Message;
        } catch (ArgumentException e) {
            envelope["status"] = "failed";
            envelope["error"] = e.Message;
        } catch {
            throw;
        }
        return Json.Serialize(envelope);
    }
}
