'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn } = require('child_process');

const MOD_FOLDER = 'MYTHOS-Story-Director';
const PACKAGE_ID = 'mythos.storydirector.rimworld';
const ASSEMBLY_NAME = 'MythosStoryDirector';

async function detectRimWorld() {
  const candidates = [];
  for (const drive of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
    candidates.push(`${drive}:\\SteamLibrary\\steamapps\\common\\RimWorld`);
  }
  candidates.push('C:\\Program Files (x86)\\Steam\\steamapps\\common\\RimWorld');
  candidates.push('C:\\Program Files\\Steam\\steamapps\\common\\RimWorld');
  for (const candidate of candidates) {
    if (await exists(path.join(candidate, 'RimWorldWin64.exe'))) {
      return {
        found: true,
        gamePath: candidate,
        modsPath: path.join(candidate, 'Mods'),
        version: await readRimWorldVersion(candidate),
      };
    }
  }
  return { found: false, gamePath: '', modsPath: '', version: '' };
}

async function installRimWorldMod(inputPath, bridgeUrl) {
  const gamePath = await resolveGamePath(inputPath);
  if (!gamePath) throw httpError(400, 'Не найдена установленная RimWorld. Укажите папку с RimWorldWin64.exe или Mods.');
  const modsRoot = path.join(gamePath, 'Mods');
  const managedDir = path.join(gamePath, 'RimWorldWin64_Data', 'Managed');
  if (!await exists(path.join(managedDir, 'Assembly-CSharp.dll'))) throw httpError(400, 'Не найдены библиотеки RimWorldWin64_Data/Managed.');

  const modRoot = path.join(modsRoot, MOD_FOLDER);
  const assemblyDir = path.join(modRoot, '1.6', 'Assemblies');
  const sourceDir = path.join(modRoot, 'Source');
  await Promise.all([
    fsp.mkdir(path.join(modRoot, 'About'), { recursive: true }),
    fsp.mkdir(assemblyDir, { recursive: true }),
    fsp.mkdir(sourceDir, { recursive: true }),
  ]);

  await Promise.all([
    fsp.writeFile(path.join(modRoot, 'About', 'About.xml'), aboutXml(), 'utf8'),
    fsp.writeFile(path.join(modRoot, 'LoadFolders.xml'), loadFoldersXml(), 'utf8'),
    fsp.writeFile(path.join(sourceDir, `${ASSEMBLY_NAME}.cs`), bridgeSource(bridgeUrl), 'utf8'),
    fsp.writeFile(path.join(sourceDir, `${ASSEMBLY_NAME}.csproj`), projectFile(managedDir), 'utf8'),
    fsp.writeFile(path.join(modRoot, 'mythos-bridge.json'), `${JSON.stringify({ packageId: PACKAGE_ID, bridgeUrl, protocol: 4, installedAt: new Date().toISOString() }, null, 2)}\n`, 'utf8'),
    fsp.writeFile(path.join(modRoot, 'README.txt'), readme(bridgeUrl), 'utf8'),
  ]);

  const compiler = await findCompiler();
  if (!compiler) throw httpError(500, 'Исходники мода созданы, но системный компилятор C# не найден.');
  const build = await buildWithCsc(sourceDir, assemblyDir, managedDir, compiler);
  const visible = await validateMod(modRoot);
  const active = await isPackageActive(PACKAGE_ID);
  return {
    ok: build.success && visible,
    game: 'RimWorld',
    gamePath,
    modPath: modRoot,
    packageId: PACKAGE_ID,
    displayName: 'MAN.GAMES / ЯДРО МИРА',
    visible,
    active,
    bridgeUrl,
    build,
    nextStep: 'Перезапустите RimWorld, откройте Mods и включите новый мод «MAN.GAMES / ЯДРО МИРА».',
  };
}

async function statusRimWorld() {
  const detected = await detectRimWorld();
  if (!detected.found) return detected;
  const modPath = path.join(detected.modsPath, MOD_FOLDER);
  return {
    ...detected,
    modPath,
    installed: await validateMod(modPath),
    active: await isPackageActive(PACKAGE_ID),
    packageId: PACKAGE_ID,
  };
}

async function resolveGamePath(inputPath) {
  const raw = String(inputPath || '').replace(/^"|"$/g, '').trim();
  if (!raw) return (await detectRimWorld()).gamePath;
  const resolved = path.resolve(raw);
  const candidates = [resolved];
  if (path.basename(resolved).toLowerCase() === 'mods') candidates.push(path.dirname(resolved));
  if (resolved.toLowerCase().includes(`${path.sep}mods${path.sep}`)) candidates.push(resolved.slice(0, resolved.toLowerCase().indexOf(`${path.sep}mods${path.sep}`)));
  for (const candidate of candidates) {
    if (await exists(path.join(candidate, 'RimWorldWin64.exe'))) return candidate;
  }
  return '';
}

async function readRimWorldVersion(gamePath) {
  try { return (await fsp.readFile(path.join(gamePath, 'Version.txt'), 'utf8')).trim(); } catch { return '1.6'; }
}

async function validateMod(modRoot) {
  return exists(path.join(modRoot, 'About', 'About.xml'))
    && exists(path.join(modRoot, '1.6', 'Assemblies', `${ASSEMBLY_NAME}.dll`));
}

async function isPackageActive(packageId) {
  const localLow = process.env.USERPROFILE
    ? path.join(process.env.USERPROFILE, 'AppData', 'LocalLow', 'Ludeon Studios', 'RimWorld by Ludeon Studios', 'Config', 'ModsConfig.xml')
    : '';
  if (!localLow || !await exists(localLow)) return false;
  try {
    const xml = await fsp.readFile(localLow, 'utf8');
    return new RegExp(`<li>\\s*${escapeRegExp(packageId)}\\s*</li>`, 'i').test(xml);
  } catch { return false; }
}

async function findCompiler() {
  const windowsRoot = process.env.SystemRoot || 'C:\\Windows';
  const candidates = [
    path.join(windowsRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(windowsRoot, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  for (const candidate of candidates) if (await exists(candidate)) return candidate;
  return '';
}

function buildWithCsc(sourceDir, assemblyDir, managedDir, compiler) {
  return new Promise((resolve) => {
    const source = path.join(sourceDir, `${ASSEMBLY_NAME}.cs`);
    const output = path.join(assemblyDir, `${ASSEMBLY_NAME}.dll`);
    const references = ['Assembly-CSharp.dll', 'UnityEngine.dll', 'UnityEngine.CoreModule.dll']
      .map((name) => path.join(managedDir, name)).filter(fs.existsSync);
    const args = ['/target:library', '/nologo', '/optimize+', `/out:${output}`, ...references.map((reference) => `/reference:${reference}`), source];
    const child = spawn(compiler, args, { cwd: sourceDir, windowsHide: true });
    let log = '';
    child.stdout.on('data', (chunk) => { log += chunk.toString(); });
    child.stderr.on('data', (chunk) => { log += chunk.toString(); });
    child.on('error', (error) => resolve({ attempted: true, success: false, message: error.message }));
    child.on('exit', (code) => {
      const success = code === 0 && fs.existsSync(output);
      const tail = log.trim().split(/\r?\n/).slice(-6).join(' ');
      resolve({ attempted: true, success, message: success ? 'Новая DLL собрана в структуре RimWorld 1.6.' : (tail || `Компилятор завершился с кодом ${code}`) });
    });
  });
}

function aboutXml() {
  return `<?xml version="1.0" encoding="utf-8"?>
<ModMetaData>
  <name>MAN.GAMES / ЯДРО МИРА</name>
  <author>MAN.GAMES</author>
  <packageId>${PACKAGE_ID}</packageId>
  <supportedVersions><li>1.6</li></supportedVersions>
  <description>Самостоятельный мост между RimWorld и настольным ИИ-директором MAN.GAMES / ЯДРО МИРА. Передаёт локальную телеметрию колонии, получает повествование и запускает только разрешённые игровые инциденты.</description>
</ModMetaData>`;
}

function loadFoldersXml() {
  return `<?xml version="1.0" encoding="utf-8"?>
<loadFolders>
  <v1.6><li>1.6</li></v1.6>
</loadFolders>`;
}

function projectFile(managedDir) {
  const root = escapeXml(managedDir);
  return `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>net472</TargetFramework><LangVersion>latest</LangVersion><AssemblyName>${ASSEMBLY_NAME}</AssemblyName><RootNamespace>MythosStoryDirector</RootNamespace></PropertyGroup>
  <ItemGroup>
    <Reference Include="Assembly-CSharp"><HintPath>${root}\\Assembly-CSharp.dll</HintPath><Private>false</Private></Reference>
    <Reference Include="UnityEngine"><HintPath>${root}\\UnityEngine.dll</HintPath><Private>false</Private></Reference>
    <Reference Include="UnityEngine.CoreModule"><HintPath>${root}\\UnityEngine.CoreModule.dll</HintPath><Private>false</Private></Reference>
  </ItemGroup>
</Project>`;
}

function bridgeSource(bridgeUrl) {
  const url = String(bridgeUrl).replace(/"/g, '');
  return `using System;
using System.Collections;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using RimWorld;
using Verse;

namespace MythosStoryDirector
{
    public sealed class MythosMod : Mod
    {
        public MythosMod(ModContentPack content) : base(content)
        {
            try
            {
                Type application = Type.GetType("UnityEngine.Application, UnityEngine.CoreModule");
                PropertyInfo runInBackground = application == null ? null : application.GetProperty("runInBackground", BindingFlags.Public | BindingFlags.Static);
                if (runInBackground != null) runInBackground.SetValue(null, true, null);
            }
            catch { }
            Log.Message("[MYTHOS] Story Director подключён и продолжит работу, когда окно игры свёрнуто.");
        }
    }

    public sealed class MythosGameComponent : GameComponent
    {
        private const int EventPollTicks = 120;
        private const int FullSnapshotTicks = 900;
        private readonly object responseLock = new object();
        private readonly HashSet<string> seenGameEvents = new HashSet<string>();
        private readonly Dictionary<int, PawnSnapshot> previousPawns = new Dictionary<int, PawnSnapshot>();
        private int lastTick = -999999;
        private int lastEventPollTick = -999999;
        private int lastFullSnapshotTick = -999999;
        private bool requestInFlight;
        private string pendingResponse;
        private string sessionId = Guid.NewGuid().ToString("N");
        private bool baselinePending = true;

        public MythosGameComponent(Game game) { }

        public override void StartedNewGame() { ResetSession(); }
        public override void LoadedGame() { ResetSession(); }

        private void ResetSession()
        {
            sessionId = Guid.NewGuid().ToString("N");
            seenGameEvents.Clear();
            previousPawns.Clear();
            baselinePending = true;
            lastTick = -999999;
            lastEventPollTick = -999999;
            lastFullSnapshotTick = -999999;
            Log.Message("[MYTHOS] Текущий мир будет проанализирован без озвучивания старых событий.");
        }

        public override void GameComponentTick()
        {
            base.GameComponentTick();
            ProcessPendingResponse();
            if (Find.CurrentMap == null || Find.TickManager == null || requestInFlight) return;
            int tick = Find.TickManager.TicksGame;
            if (tick < lastTick) ResetSession();
            lastTick = tick;
            bool fullSnapshotDue = baselinePending || tick - lastFullSnapshotTick >= FullSnapshotTicks;
            if (!fullSnapshotDue && tick - lastEventPollTick < EventPollTicks) return;
            lastEventPollTick = tick;
            if (!fullSnapshotDue)
            {
                List<string> liveEvents = CollectNewEvents(false, tick);
                if (liveEvents.Count == 0) return;
                requestInFlight = true;
                string eventSnapshot = BuildEventSnapshot(Find.CurrentMap, tick, liveEvents);
                ThreadPool.QueueUserWorkItem(delegate { SendSnapshot(eventSnapshot); });
                return;
            }
            lastFullSnapshotTick = tick;
            requestInFlight = true;
            string phase = baselinePending ? "baseline" : "live";
            string snapshot = BuildSnapshot(Find.CurrentMap, phase, tick);
            baselinePending = false;
            ThreadPool.QueueUserWorkItem(delegate { SendSnapshot(snapshot); });
        }

        private void SendSnapshot(string json)
        {
            string responseBody = null;
            try
            {
                byte[] bytes = Encoding.UTF8.GetBytes(json);
                HttpWebRequest request = (HttpWebRequest)WebRequest.Create("${url}/api/game/telemetry");
                request.Method = "POST"; request.ContentType = "application/json"; request.Timeout = 45000; request.ContentLength = bytes.Length;
                using (Stream stream = request.GetRequestStream()) stream.Write(bytes, 0, bytes.Length);
                using (WebResponse response = request.GetResponse())
                using (StreamReader reader = new StreamReader(response.GetResponseStream())) responseBody = reader.ReadToEnd();
            }
            catch (Exception error) { Log.Warning("[MYTHOS] Ядро недоступно: " + error.Message); }
            lock (responseLock) { pendingResponse = responseBody; requestInFlight = false; }
        }

        private void ProcessPendingResponse()
        {
            string body = null;
            lock (responseLock) { if (pendingResponse == null) return; body = pendingResponse; pendingResponse = null; }
            string narration = ReadJsonString(body, "narration");
            if (string.IsNullOrEmpty(narration)) return;
            Messages.Message("ЯДРО МИРА: " + narration, MessageTypeDefOf.NeutralEvent, false);
            string incidentName = ReadJsonString(body, "incidentDef");
            string weatherName = ReadJsonString(body, "weatherDef");
            bool shouldFire = Regex.IsMatch(body, "\\\"shouldFire\\\"\\\\s*:\\\\s*true", RegexOptions.IgnoreCase);
            if (!shouldFire || Find.CurrentMap == null) return;
            if (!String.IsNullOrEmpty(weatherName) && weatherName != "None")
            {
                WeatherDef weather = DefDatabase<WeatherDef>.GetNamedSilentFail(weatherName);
                if (weather != null) Find.CurrentMap.weatherManager.TransitionTo(weather);
                else Log.Warning("[MYTHOS] Неизвестный WeatherDef: " + weatherName);
            }
            if (incidentName == "None") return;
            IncidentDef incident = DefDatabase<IncidentDef>.GetNamedSilentFail(incidentName);
            if (incident == null) { Log.Warning("[MYTHOS] Неизвестный IncidentDef: " + incidentName); return; }
            IncidentParms parms = StorytellerUtility.DefaultParmsNow(incident.category, Find.CurrentMap);
            int points = ReadJsonInt(body, "points"); if (points > 0) parms.points = points;
            if (!incident.Worker.TryExecute(parms)) Log.Warning("[MYTHOS] Инцидент не удалось запустить: " + incidentName);
        }

        private sealed class HealthConditionSnapshot
        {
            public string Key;
            public string Label;
            public string Part;
            public bool Missing;
            public bool Injury;
        }

        private sealed class ThoughtSnapshot
        {
            public string Key;
            public string Label;
            public int OtherPawnId;
            public string OtherPawnName;
        }

        private sealed class PawnSnapshot
        {
            public int Id;
            public string Name;
            public int Mood;
            public int Food;
            public int Rest;
            public string Job;
            public int JobTargetId;
            public string JobTargetName;
            public string MentalState;
            public bool Downed;
            public bool Bleeding;
            public string MedicalWorker;
            public Dictionary<string, HealthConditionSnapshot> Conditions = new Dictionary<string, HealthConditionSnapshot>();
            public Dictionary<string, string> DirectRelations = new Dictionary<string, string>();
            public Dictionary<int, int> Opinions = new Dictionary<int, int>();
            public Dictionary<int, string> OtherNames = new Dictionary<int, string>();
            public Dictionary<string, ThoughtSnapshot> Thoughts = new Dictionary<string, ThoughtSnapshot>();
            public List<string> RelationshipSummary = new List<string>();
        }

        private string BuildEventSnapshot(Map map, int tick, List<string> events)
        {
            string colony = Faction.OfPlayer == null ? "Колония" : Faction.OfPlayer.Name;
            string world = Find.World != null && Find.World.info != null ? Find.World.info.name : colony;
            string saveId = "rimworld:" + world + "|map:" + map.uniqueID;
            return "{\\\"game\\\":\\\"RimWorld\\\",\\\"saveId\\\":\\\"" + JsonEscape(saveId) + "\\\",\\\"sessionId\\\":\\\"" + sessionId +
                "\\\",\\\"phase\\\":\\\"live\\\",\\\"partial\\\":true,\\\"gameTick\\\":" + tick + ",\\\"events\\\":[" +
                String.Join(",", events.ToArray()) + "],\\\"telemetry\\\":{\\\"gameTick\\\":" + tick + "}}";
        }

        private string BuildSnapshot(Map map, string phase, int tick)
        {
            int colonists = map.mapPawns.FreeColonistsCount, injuries = 0, hostiles = 0, moodCount = 0;
            int prisoners = 0, animals = 0, downed = 0, mentalBreakRisks = 0;
            float moodTotal = 0f;
            List<string> colonistJson = new List<string>();
            List<Pawn> colonistPawns = new List<Pawn>();
            Dictionary<int, PawnSnapshot> currentPawns = new Dictionary<int, PawnSnapshot>();
            foreach (Pawn pawn in map.mapPawns.FreeColonists) colonistPawns.Add(pawn);
            foreach (Pawn pawn in colonistPawns)
            {
                PawnSnapshot state = CapturePawn(map, pawn, colonistPawns);
                currentPawns[state.Id] = state;
                moodTotal += state.Mood; moodCount++;
                bool injured = state.Bleeding;
                foreach (HealthConditionSnapshot condition in state.Conditions.Values) if (condition.Injury || condition.Missing) { injured = true; break; }
                if (injured) injuries++;
                if (state.Downed) downed++;
                if (state.Mood < 30) mentalBreakRisks++;
                string health = state.Downed ? "Без сознания" : (state.Bleeding ? "Кровотечение" : (state.Conditions.Count > 0 ? "Есть состояния здоровья" : "Стабильно"));
                List<string> conditions = new List<string>();
                foreach (HealthConditionSnapshot condition in state.Conditions.Values)
                {
                    conditions.Add(condition.Label + (String.IsNullOrEmpty(condition.Part) ? "" : " — " + condition.Part));
                    if (conditions.Count >= 12) break;
                }
                colonistJson.Add("{\\\"id\\\":\\\"" + state.Id + "\\\",\\\"name\\\":\\\"" + JsonEscape(state.Name) + "\\\",\\\"mood\\\":" + state.Mood +
                    ",\\\"food\\\":" + state.Food + ",\\\"rest\\\":" + state.Rest + ",\\\"health\\\":\\\"" + JsonEscape(health) +
                    "\\\",\\\"job\\\":\\\"" + JsonEscape(state.Job) + "\\\",\\\"mentalState\\\":\\\"" + JsonEscape(state.MentalState) +
                    "\\\",\\\"downed\\\":" + (state.Downed ? "true" : "false") + ",\\\"medicalWorker\\\":\\\"" + JsonEscape(state.MedicalWorker) +
                    "\\\",\\\"conditions\\\":[" + JsonStringArray(conditions) + "],\\\"relationships\\\":[" + JsonStringArray(state.RelationshipSummary) +
                    "],\\\"relationshipDetails\\\":[" + RelationshipDetailsJson(state) + "]}");
            }
            foreach (Pawn pawn in map.mapPawns.AllPawnsSpawned)
            {
                if (pawn.HostileTo(Faction.OfPlayer) && !pawn.Downed) hostiles++;
                if (pawn.IsPrisonerOfColony) prisoners++;
                if (pawn.RaceProps != null && pawn.RaceProps.Animal && pawn.Faction == Faction.OfPlayer) animals++;
            }
            int mood = moodCount == 0 ? 55 : (int)Math.Round(moodTotal / moodCount);
            string colony = Faction.OfPlayer == null ? "Колония" : Faction.OfPlayer.Name;
            string world = Find.World != null && Find.World.info != null ? Find.World.info.name : colony;
            string saveId = "rimworld:" + world + "|map:" + map.uniqueID;
            double nutrition = ReadNumber(map.resourceCounter, "TotalHumanEdibleNutrition", colonists * 11.2);
            int foodDays = colonists == 0 ? 0 : Math.Max(0, (int)Math.Round(nutrition / (colonists * 1.6)));
            int pressure = Math.Max(0, Math.Min(100, (100 - mood) / 2 + hostiles * 15 + injuries * 5 + (foodDays < 4 ? 20 : 0)));
            string biome = map.Biome == null ? "" : map.Biome.label;
            int temperature = (int)Math.Round(map.mapTemperature.OutdoorTemp);
            bool baseline = phase == "baseline";
            List<string> newEvents = CollectNewEvents(baseline, tick);
            AppendPawnStateEvents(currentPawns, baseline, tick, newEvents);
            previousPawns.Clear();
            foreach (KeyValuePair<int, PawnSnapshot> pair in currentPawns) previousPawns[pair.Key] = pair.Value;
            return "{\\\"game\\\":\\\"RimWorld\\\",\\\"saveId\\\":\\\"" + JsonEscape(saveId) + "\\\",\\\"sessionId\\\":\\\"" + sessionId +
                "\\\",\\\"phase\\\":\\\"" + phase + "\\\",\\\"gameTick\\\":" + tick + ",\\\"events\\\":[" + String.Join(",", newEvents.ToArray()) + "],\\\"telemetry\\\":{" +
                "\\\"colonyName\\\":\\\"" + JsonEscape(colony) + "\\\"," +
                "\\\"colonists\\\":" + colonists + ",\\\"mood\\\":" + mood + "," +
                "\\\"wealth\\\":" + Math.Round(map.wealthWatcher.WealthTotal) + ",\\\"foodDays\\\":" + foodDays + "," +
                "\\\"injuries\\\":" + injuries + ",\\\"threats\\\":" + hostiles + "," +
                "\\\"prisoners\\\":" + prisoners + ",\\\"animals\\\":" + animals + ",\\\"downed\\\":" + downed + "," +
                "\\\"mentalBreakRisks\\\":" + mentalBreakRisks + ",\\\"temperature\\\":" + temperature + "," +
                "\\\"biome\\\":\\\"" + JsonEscape(biome) + "\\\",\\\"mapName\\\":\\\"" + JsonEscape(world) + "\\\"," +
                "\\\"gameTick\\\":" + tick + ",\\\"colonistDetails\\\":[" + String.Join(",", colonistJson.ToArray()) + "]," +
                "\\\"season\\\":\\\"" + JsonEscape(GenLocalDate.Season(map).LabelCap()) + "\\\",\\\"storytellerPressure\\\":" + pressure + "}}";
        }

        private List<string> CollectNewEvents(bool baseline, int tick)
        {
            List<string> result = new List<string>();
            try { AppendPlayLogEvents(baseline, tick, result); } catch (Exception error) { Log.Warning("[MYTHOS] Не удалось прочитать журнал персонажей: " + error.Message); }
            try { AppendEvents(ReadEnumerable(Find.LetterStack, "LettersListForReading", "letters"), "letter", baseline, tick, result); } catch { }
            try { AppendEvents(ReadStaticEnumerable(typeof(Messages), "Messages", "liveMessages"), "message", baseline, tick, result); } catch { }
            return result;
        }

        private void AppendPlayLogEvents(bool baseline, int tick, List<string> result)
        {
            if (Find.PlayLog == null || Find.PlayLog.AllEntries == null) return;
            List<LogEntry> entries = Find.PlayLog.AllEntries;
            for (int index = entries.Count - 1; index >= 0; index--)
            {
                LogEntry entry = entries[index];
                if (entry == null || entry.GetType().Name.IndexOf("Interaction", StringComparison.OrdinalIgnoreCase) < 0) continue;
                string key = "playlog:" + entry.LogID;
                bool isNew = seenGameEvents.Add(key);
                if (baseline || !isNew) continue;
                List<string> actors = new List<string>();
                Pawn initiator = ReadMember(entry, "initiator", "Initiator") as Pawn;
                Pawn recipient = ReadMember(entry, "recipient", "Recipient") as Pawn;
                Pawn pointOfView = initiator;
                bool concernsColony = (initiator != null && (initiator.Faction == Faction.OfPlayer || initiator.IsPrisonerOfColony))
                    || (recipient != null && (recipient.Faction == Faction.OfPlayer || recipient.IsPrisonerOfColony));
                if (initiator != null) actors.Add(initiator.LabelShortCap);
                if (recipient != null && !actors.Contains(recipient.LabelShortCap)) actors.Add(recipient.LabelShortCap);
                foreach (Thing concern in entry.GetConcerns())
                {
                    Pawn pawn = concern as Pawn;
                    if (pawn == null) continue;
                    if (!actors.Contains(pawn.LabelShortCap)) actors.Add(pawn.LabelShortCap);
                    if (pointOfView == null) pointOfView = pawn;
                    if (pawn.Faction == Faction.OfPlayer || pawn.IsPrisonerOfColony) concernsColony = true;
                }
                if (!concernsColony || pointOfView == null || actors.Count == 0) continue;
                string text = entry.ToGameStringFromPOV(pointOfView, false);
                if (String.IsNullOrWhiteSpace(text)) text = entry.ToString();
                object interactionDef = ReadMember(entry, "intDef");
                string label = ReadText(interactionDef, "LabelCap", "label", "defName");
                if (String.IsNullOrWhiteSpace(label)) label = "Разговор персонажей";
                int relatedId = recipient == null ? 0 : recipient.thingIDNumber;
                string speaker = initiator == null ? actors[0] : initiator.LabelShortCap;
                string listener = recipient == null ? (actors.Count > 1 ? actors[1] : "") : recipient.LabelShortCap;
                if (!String.IsNullOrEmpty(listener))
                    text = speaker + " говорит " + listener + ". Тема: " + label + ". Запись игрового журнала: " + text;
                else
                    text = speaker + " говорит на тему «" + label + "». Запись игрового журнала: " + text;
                result.Add(GameEventJson(key, "dialogue", label, text, entry.Tick > 0 ? entry.Tick : tick, actors.ToArray(), "info", pointOfView.thingIDNumber, relatedId, "rimworld-playlog", speaker, listener, label));
            }
        }

        private void AppendEvents(IEnumerable items, string type, bool baseline, int tick, List<string> result)
        {
            if (items == null) return;
            foreach (object item in items)
            {
                if (item == null) continue;
                string label = ReadText(item, "Label", "label", "LabelCap");
                string text = ReadText(item, "Text", "text");
                if (String.IsNullOrWhiteSpace(text)) text = label;
                if (text.StartsWith("MYTHOS:", StringComparison.OrdinalIgnoreCase) || label.StartsWith("MYTHOS:", StringComparison.OrdinalIgnoreCase)
                    || text.StartsWith("ЯДРО МИРА:", StringComparison.OrdinalIgnoreCase) || label.StartsWith("ЯДРО МИРА:", StringComparison.OrdinalIgnoreCase)) continue;
                string key = type + ":" + RuntimeHelpers.GetHashCode(item) + ":" + label + ":" + text;
                bool isNew = seenGameEvents.Add(key);
                if (!baseline && isNew && !String.IsNullOrWhiteSpace(text))
                    result.Add("{\\\"id\\\":\\\"" + JsonEscape(key) + "\\\",\\\"type\\\":\\\"" + type + "\\\",\\\"label\\\":\\\"" + JsonEscape(label) +
                        "\\\",\\\"text\\\":\\\"" + JsonEscape(text) + "\\\",\\\"tick\\\":" + tick + ",\\\"actors\\\":[],\\\"severity\\\":\\\"info\\\",\\\"source\\\":\\\"rimworld-message\\\"}");
            }
        }

        private PawnSnapshot CapturePawn(Map map, Pawn pawn, List<Pawn> colonists)
        {
            PawnSnapshot state = new PawnSnapshot();
            state.Id = pawn.thingIDNumber;
            state.Name = pawn.LabelShortCap;
            state.Mood = NeedPercent(pawn, "mood", 55);
            state.Food = NeedPercent(pawn, "food", 70);
            state.Rest = NeedPercent(pawn, "rest", 70);
            state.Downed = pawn.Downed;
            state.Bleeding = pawn.health != null && pawn.health.hediffSet.BleedRateTotal > 0f;
            state.Job = pawn.CurJobDef == null ? "Нет задачи" : pawn.CurJobDef.label;
            Pawn jobTarget = FindJobTargetPawn(pawn.CurJob);
            state.JobTargetId = jobTarget == null ? 0 : jobTarget.thingIDNumber;
            state.JobTargetName = jobTarget == null ? "" : jobTarget.LabelShortCap;
            state.MentalState = pawn.MentalStateDef == null ? "" : pawn.MentalStateDef.label;
            state.MedicalWorker = FindMedicalWorker(map, pawn);
            if (pawn.health != null)
            {
                foreach (Hediff hediff in pawn.health.hediffSet.hediffs)
                {
                    string defName = hediff.def == null ? hediff.GetType().Name : hediff.def.defName;
                    string part = hediff.Part == null ? "" : ReadText(hediff.Part, "Label", "LabelCap");
                    string key = defName + "|" + part;
                    HealthConditionSnapshot condition = new HealthConditionSnapshot();
                    condition.Key = key;
                    condition.Label = hediff.LabelCap;
                    condition.Part = part;
                    string className = hediff.GetType().Name;
                    condition.Missing = className.IndexOf("MissingPart", StringComparison.OrdinalIgnoreCase) >= 0;
                    condition.Injury = className.IndexOf("Injury", StringComparison.OrdinalIgnoreCase) >= 0;
                    state.Conditions[key] = condition;
                }
            }
            try
            {
                object moodNeed = ReadMember(pawn.needs, "mood");
                object thoughtHandler = ReadMember(moodNeed, "thoughts");
                object memoryHandler = ReadMember(thoughtHandler, "memories");
                IEnumerable memories = ReadEnumerable(memoryHandler, "Memories", "memories");
                if (memories != null) foreach (object thought in memories)
                {
                    object thoughtDef = ReadMember(thought, "def");
                    string defName = ReadText(thoughtDef, "defName");
                    string label = ReadText(thought, "LabelCap", "Label", "label");
                    if (String.IsNullOrWhiteSpace(label)) label = ReadText(thoughtDef, "label", "LabelCap");
                    if (String.IsNullOrWhiteSpace(label)) continue;
                    Pawn otherPawn = ReadMember(thought, "otherPawn", "OtherPawn") as Pawn;
                    int otherId = otherPawn == null ? 0 : otherPawn.thingIDNumber;
                    string key = defName + "|" + otherId + "|" + label;
                    ThoughtSnapshot memory = new ThoughtSnapshot();
                    memory.Key = key;
                    memory.Label = label;
                    memory.OtherPawnId = otherId;
                    memory.OtherPawnName = otherPawn == null ? "" : otherPawn.LabelShortCap;
                    state.Thoughts[key] = memory;
                    if (state.Thoughts.Count >= 24) break;
                }
            }
            catch { }
            try
            {
                IEnumerable directRelations = ReadEnumerable(pawn.relations, "DirectRelations", "directRelations");
                if (directRelations != null) foreach (object relation in directRelations)
                {
                    Pawn other = ReadMember(relation, "otherPawn") as Pawn;
                    object relationDef = ReadMember(relation, "def");
                    if (other == null || relationDef == null) continue;
                    string defName = ReadText(relationDef, "defName");
                    string label = ReadText(relationDef, "label", "LabelCap");
                    string relationKey = defName + "|" + other.thingIDNumber;
                    string display = label + " — " + other.LabelShortCap;
                    state.DirectRelations[relationKey] = display;
                    if (state.RelationshipSummary.Count < 8) state.RelationshipSummary.Add(display);
                }
            }
            catch { }
            foreach (Pawn other in colonists)
            {
                if (other == pawn) continue;
                int opinion = 0;
                try { if (pawn.relations != null) opinion = pawn.relations.OpinionOf(other); } catch { }
                state.Opinions[other.thingIDNumber] = opinion;
                state.OtherNames[other.thingIDNumber] = other.LabelShortCap;
                if (Math.Abs(opinion) >= 20 && state.RelationshipSummary.Count < 12)
                    state.RelationshipSummary.Add((opinion > 0 ? "доверяет " : "не любит ") + other.LabelShortCap + " (" + opinion + ")");
            }
            return state;
        }

        private void AppendPawnStateEvents(Dictionary<int, PawnSnapshot> current, bool baseline, int tick, List<string> result)
        {
            if (baseline || previousPawns.Count == 0) return;
            foreach (PawnSnapshot state in current.Values)
            {
                PawnSnapshot previous;
                if (!previousPawns.TryGetValue(state.Id, out previous))
                {
                    result.Add(GameEventJson("pawn-arrival:" + state.Id + ":" + tick, "social-relation", "Новый житель", state.Name + " теперь среди жителей поселения.", tick, new string[] { state.Name }, "info", state.Id, 0));
                    continue;
                }
                foreach (HealthConditionSnapshot condition in state.Conditions.Values)
                {
                    if (previous.Conditions.ContainsKey(condition.Key)) continue;
                    bool criticalPart = condition.Missing || ContainsAny(condition.Part, "глаз", "eye", "мозг", "brain", "сердц", "heart");
                    string type = condition.Missing || condition.Injury ? "medical-incident" : "health-condition";
                    string label = condition.Missing ? "Потеря части тела" : (condition.Injury ? "Новая травма" : "Новое заболевание или состояние");
                    string text = condition.Missing
                        ? "У " + state.Name + " теперь отсутствует " + (String.IsNullOrEmpty(condition.Part) ? condition.Label : condition.Part) + "."
                        : state.Name + ": " + condition.Label + (String.IsNullOrEmpty(condition.Part) ? "." : " — " + condition.Part + ".");
                    List<string> actors = new List<string>(); actors.Add(state.Name);
                    if (!String.IsNullOrEmpty(state.MedicalWorker))
                    {
                        actors.Add(state.MedicalWorker);
                        text += " В момент изменения медицинскую помощь оказывал " + state.MedicalWorker + ".";
                    }
                    result.Add(GameEventJson("health:" + state.Id + ":" + condition.Key + ":" + tick, type, label, text, tick, actors.ToArray(), criticalPart ? "critical" : "warning", state.Id, 0));
                }
                foreach (HealthConditionSnapshot condition in previous.Conditions.Values)
                {
                    if (state.Conditions.ContainsKey(condition.Key)) continue;
                    string text = "У " + state.Name + " больше не отмечается состояние: " + condition.Label + (String.IsNullOrEmpty(condition.Part) ? "." : " — " + condition.Part + ".");
                    result.Add(GameEventJson("recovery:" + state.Id + ":" + condition.Key + ":" + tick, "health-condition", "Изменение здоровья", text, tick, new string[] { state.Name }, "info", state.Id, 0));
                }
                if (state.Downed != previous.Downed)
                {
                    string text = state.Downed ? state.Name + " потерял сознание и не может действовать." : state.Name + " снова пришёл в сознание.";
                    result.Add(GameEventJson("downed:" + state.Id + ":" + tick, "pawn-downed", state.Downed ? "Житель без сознания" : "Житель очнулся", text, tick, new string[] { state.Name }, state.Downed ? "critical" : "info", state.Id, 0));
                }
                if (!String.Equals(state.MentalState, previous.MentalState, StringComparison.Ordinal))
                {
                    string text = String.IsNullOrEmpty(state.MentalState) ? state.Name + " вышел из особого психического состояния." : state.Name + " находится в состоянии: " + state.MentalState + ".";
                    result.Add(GameEventJson("mental:" + state.Id + ":" + tick, "mental-state", "Психическое состояние", text, tick, new string[] { state.Name }, String.IsNullOrEmpty(state.MentalState) ? "info" : "warning", state.Id, 0));
                }
                int newThoughts = 0;
                foreach (ThoughtSnapshot thought in state.Thoughts.Values)
                {
                    if (previous.Thoughts.ContainsKey(thought.Key) || newThoughts >= 2 || result.Count >= 12) continue;
                    List<string> thoughtActors = new List<string>(); thoughtActors.Add(state.Name);
                    string thoughtText = state.Name + " думает: " + thought.Label + ".";
                    if (!String.IsNullOrEmpty(thought.OtherPawnName))
                    {
                        thoughtActors.Add(thought.OtherPawnName);
                        thoughtText += " Эта мысль связана с " + thought.OtherPawnName + ".";
                    }
                    result.Add(GameEventJson("thought:" + state.Id + ":" + thought.Key + ":" + tick, "thought", thought.Label, thoughtText, tick,
                        thoughtActors.ToArray(), "info", state.Id, thought.OtherPawnId, "rimworld-thought-memory", state.Name, thought.OtherPawnName, thought.Label));
                    newThoughts++;
                }
                if (!String.Equals(state.Job, previous.Job, StringComparison.Ordinal) && IsNarrativeJob(state.Job) && result.Count < 12)
                {
                    List<string> jobActors = new List<string>(); jobActors.Add(state.Name);
                    string jobText = state.Name + " начал действие: " + state.Job + ".";
                    if (!String.IsNullOrEmpty(state.JobTargetName))
                    {
                        jobActors.Add(state.JobTargetName);
                        jobText = state.Name + " начал действие «" + state.Job + "», связанное с " + state.JobTargetName + ".";
                    }
                    result.Add(GameEventJson("job:" + state.Id + ":" + state.Job + ":" + tick, "life-event", "Новое действие", jobText, tick,
                        jobActors.ToArray(), "info", state.Id, state.JobTargetId, "rimworld-job", "", "", state.Job));
                }
                foreach (KeyValuePair<string, string> relation in state.DirectRelations)
                {
                    if (previous.DirectRelations.ContainsKey(relation.Key)) continue;
                    int otherId = RelationOtherId(relation.Key);
                    string otherName = state.OtherNames.ContainsKey(otherId) ? state.OtherNames[otherId] : "другой житель";
                    result.Add(GameEventJson("relation-add:" + state.Id + ":" + relation.Key + ":" + tick, "social-relation", "Новая связь", state.Name + ": " + relation.Value + ".", tick, new string[] { state.Name, otherName }, "info", state.Id, otherId));
                }
                foreach (KeyValuePair<string, string> relation in previous.DirectRelations)
                {
                    if (state.DirectRelations.ContainsKey(relation.Key)) continue;
                    int otherId = RelationOtherId(relation.Key);
                    string otherName = previous.OtherNames.ContainsKey(otherId) ? previous.OtherNames[otherId] : "другой житель";
                    result.Add(GameEventJson("relation-remove:" + state.Id + ":" + relation.Key + ":" + tick, "social-relation", "Связь изменилась", "Для " + state.Name + " завершилась связь: " + relation.Value + ".", tick, new string[] { state.Name, otherName }, "warning", state.Id, otherId));
                }
                foreach (KeyValuePair<int, int> opinion in state.Opinions)
                {
                    int oldOpinion;
                    if (!previous.Opinions.TryGetValue(opinion.Key, out oldOpinion)) continue;
                    int delta = opinion.Value - oldOpinion;
                    bool crossed = (oldOpinion < 0 && opinion.Value >= 0) || (oldOpinion >= 0 && opinion.Value < 0) || (oldOpinion > -20 && opinion.Value <= -20) || (oldOpinion < 20 && opinion.Value >= 20);
                    if (Math.Abs(delta) < 25 || !crossed) continue;
                    string otherName = state.OtherNames.ContainsKey(opinion.Key) ? state.OtherNames[opinion.Key] : "другому жителю";
                    string text = "Отношение " + state.Name + " к " + otherName + " резко изменилось: " + oldOpinion + " → " + opinion.Value + ".";
                    result.Add(GameEventJson("opinion:" + state.Id + ":" + opinion.Key + ":" + tick, "social-shift", "Перелом в отношениях", text, tick, new string[] { state.Name, otherName }, opinion.Value < 0 ? "warning" : "info", state.Id, opinion.Key));
                }
            }
        }

        private static string FindMedicalWorker(Map map, Pawn patient)
        {
            foreach (Pawn worker in map.mapPawns.FreeColonists)
            {
                if (worker == patient || worker.CurJobDef == null || worker.CurJob == null) continue;
                string job = worker.CurJobDef.defName == null ? "" : worker.CurJobDef.defName.ToLowerInvariant();
                if (job.IndexOf("tend") < 0 && job.IndexOf("surgery") < 0 && job.IndexOf("operate") < 0 && job.IndexOf("dobill") < 0) continue;
                if (JobTargetsPawn(worker.CurJob, patient)) return worker.LabelShortCap;
            }
            return "";
        }

        private static bool JobTargetsPawn(object job, Pawn patient)
        {
            foreach (string targetName in new string[] { "targetA", "targetB", "targetC" })
            {
                object target = ReadMember(job, targetName);
                object pawn = ReadMember(target, "Pawn", "Thing");
                if (Object.ReferenceEquals(pawn, patient)) return true;
            }
            return false;
        }

        private static Pawn FindJobTargetPawn(object job)
        {
            if (job == null) return null;
            foreach (string targetName in new string[] { "targetA", "targetB", "targetC" })
            {
                object target = ReadMember(job, targetName);
                Pawn pawn = ReadMember(target, "Pawn", "Thing") as Pawn;
                if (pawn != null) return pawn;
            }
            return null;
        }

        private static bool IsNarrativeJob(string job)
        {
            return ContainsAny(job, "леч", "операц", "спас", "несет", "перенос", "пожар", "охот", "исслед", "готов", "стро", "ремонт",
                "tend", "surgery", "rescue", "carry", "fire", "hunt", "research", "cook", "construct", "repair");
        }

        private static string GameEventJson(string id, string type, string label, string text, int tick, string[] actors, string severity, int subjectId, int relatedId)
        {
            return GameEventJson(id, type, label, text, tick, actors, severity, subjectId, relatedId, "rimworld-pawn-diff");
        }

        private static string GameEventJson(string id, string type, string label, string text, int tick, string[] actors, string severity, int subjectId, int relatedId, string source)
        {
            return GameEventJson(id, type, label, text, tick, actors, severity, subjectId, relatedId, source, "", "", label);
        }

        private static string GameEventJson(string id, string type, string label, string text, int tick, string[] actors, string severity, int subjectId, int relatedId, string source, string speaker, string listener, string topic)
        {
            List<string> actorList = new List<string>(actors ?? new string[0]);
            return "{\\\"id\\\":\\\"" + JsonEscape(id) + "\\\",\\\"type\\\":\\\"" + JsonEscape(type) + "\\\",\\\"label\\\":\\\"" + JsonEscape(label) +
                "\\\",\\\"text\\\":\\\"" + JsonEscape(text) + "\\\",\\\"tick\\\":" + tick + ",\\\"actors\\\":[" + JsonStringArray(actorList) +
                "],\\\"severity\\\":\\\"" + severity + "\\\",\\\"source\\\":\\\"" + JsonEscape(source) + "\\\",\\\"subjectId\\\":\\\"" + subjectId +
                "\\\",\\\"relatedPawnId\\\":\\\"" + (relatedId == 0 ? "" : relatedId.ToString()) + "\\\",\\\"speaker\\\":\\\"" + JsonEscape(speaker) +
                "\\\",\\\"listener\\\":\\\"" + JsonEscape(listener) + "\\\",\\\"topic\\\":\\\"" + JsonEscape(topic) + "\\\"}";
        }

        private static string JsonStringArray(List<string> values)
        {
            List<string> result = new List<string>();
            foreach (string value in values) result.Add("\\\"" + JsonEscape(value) + "\\\"");
            return String.Join(",", result.ToArray());
        }

        private static string RelationshipDetailsJson(PawnSnapshot state)
        {
            List<string> result = new List<string>();
            foreach (KeyValuePair<int, int> opinion in state.Opinions)
            {
                List<string> direct = new List<string>();
                foreach (KeyValuePair<string, string> relation in state.DirectRelations)
                    if (RelationOtherId(relation.Key) == opinion.Key) direct.Add(relation.Value);
                string otherName = state.OtherNames.ContainsKey(opinion.Key) ? state.OtherNames[opinion.Key] : "Другой житель";
                result.Add("{\\\"targetId\\\":\\\"" + opinion.Key + "\\\",\\\"targetName\\\":\\\"" + JsonEscape(otherName) +
                    "\\\",\\\"opinion\\\":" + opinion.Value + ",\\\"relation\\\":\\\"" + JsonEscape(String.Join(", ", direct.ToArray())) + "\\\"}");
            }
            return String.Join(",", result.ToArray());
        }

        private static int RelationOtherId(string key)
        {
            int separator = key.LastIndexOf('|'); int value;
            return separator >= 0 && Int32.TryParse(key.Substring(separator + 1), out value) ? value : 0;
        }

        private static bool ContainsAny(string value, params string[] needles)
        {
            string source = (value ?? "").ToLowerInvariant();
            foreach (string needle in needles) if (source.IndexOf(needle.ToLowerInvariant()) >= 0) return true;
            return false;
        }

        private static int NeedPercent(Pawn pawn, string name, int fallback)
        {
            if (pawn == null || pawn.needs == null) return fallback;
            object need = ReadMember(pawn.needs, name);
            object level = ReadMember(need, "CurLevelPercentage");
            double value;
            return level != null && Double.TryParse(level.ToString(), out value) ? (int)Math.Round(value * 100) : fallback;
        }

        private static IEnumerable ReadEnumerable(object source, params string[] names)
        {
            return ReadMember(source, names) as IEnumerable;
        }

        private static IEnumerable ReadStaticEnumerable(Type type, params string[] names)
        {
            foreach (string name in names)
            {
                PropertyInfo property = type.GetProperty(name, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static);
                if (property != null) return property.GetValue(null, null) as IEnumerable;
                FieldInfo field = type.GetField(name, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Static);
                if (field != null) return field.GetValue(null) as IEnumerable;
            }
            return null;
        }

        private static object ReadMember(object source, params string[] names)
        {
            if (source == null) return null;
            Type type = source.GetType();
            foreach (string name in names)
            {
                PropertyInfo property = type.GetProperty(name, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance);
                if (property != null) return property.GetValue(source, null);
                FieldInfo field = type.GetField(name, BindingFlags.Public | BindingFlags.NonPublic | BindingFlags.Instance);
                if (field != null) return field.GetValue(source);
            }
            return null;
        }

        private static string ReadText(object source, params string[] names)
        {
            object value = ReadMember(source, names);
            return value == null ? "" : value.ToString();
        }

        private static double ReadNumber(object source, string name, double fallback)
        {
            object value = ReadMember(source, name); double number;
            return value != null && Double.TryParse(value.ToString(), out number) ? number : fallback;
        }

        private static string ReadJsonString(string json, string key)
        {
            Match match = Regex.Match(json ?? "", "\\\"" + Regex.Escape(key) + "\\\"\\\\s*:\\\\s*\\\"((?:\\\\\\\\.|[^\\\"\\\\\\\\])*)\\\"");
            return match.Success ? Regex.Unescape(match.Groups[1].Value) : "";
        }
        private static int ReadJsonInt(string json, string key)
        {
            Match match = Regex.Match(json ?? "", "\\\"" + Regex.Escape(key) + "\\\"\\\\s*:\\\\s*(\\\\d+)"); int value;
            return match.Success && int.TryParse(match.Groups[1].Value, out value) ? value : 0;
        }
        private static string JsonEscape(string value) { return (value ?? "").Replace("\\\\", "\\\\\\\\").Replace("\\\"", "\\\\\\\"").Replace("\\r", "\\\\r").Replace("\\n", "\\\\n").Replace("\\t", "\\\\t"); }
    }
}`;
}

function readme(bridgeUrl) {
  return `MAN.GAMES / ЯДРО МИРА\r\n\r\nЭто новый самостоятельный мод.\r\nЯдро: ${bridgeUrl}\r\n\r\n1. Запустите настольное приложение MAN.GAMES / ЯДРО МИРА.\r\n2. Перезапустите RimWorld.\r\n3. В меню Mods найдите «MAN.GAMES / ЯДРО МИРА» и включите его.\r\n4. Загрузите сохранение. Первый снимок только фиксирует текущее состояние и границу старых событий — он не озвучивается.\r\n5. Дальше мод передаёт подробную живую сводку и только новые письма/сообщения на локальный адрес ядра.\r\n`;
}

function escapeXml(value) { return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function escapeRegExp(value) { return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
async function exists(filePath) { try { await fsp.access(filePath); return true; } catch { return false; } }
function httpError(statusCode, message) { const error = new Error(message); error.statusCode = statusCode; return error; }

module.exports = { detectRimWorld, installRimWorldMod, statusRimWorld, bridgeSource, buildWithCsc, findCompiler, PACKAGE_ID, MOD_FOLDER };
