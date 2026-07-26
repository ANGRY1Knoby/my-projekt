'use strict';

const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn, execFile } = require('child_process');
const { ProjectStore, DEFAULT_TELEMETRY } = require('./lib/project-store');
const { VoiceManager } = require('./lib/voice-manager');
const { detectRimWorld, installRimWorldMod: installStandaloneRimWorldMod, statusRimWorld } = require('./lib/rimworld-integration');
const { NorlandAdapter } = require('./lib/norland-adapter');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || '127.0.0.1';
const MAX_BODY = 1024 * 1024;
const GAME_WATCHDOG_INTERVAL_MS = 1_500;
const GAME_PROCESS_NAMES = {
  rimworld: ['RimWorldWin64.exe', 'RimWorld.exe'],
  norland: ['Norland.exe', 'Norland-Win64-Shipping.exe'],
};

loadEnvFile(path.join(ROOT, '.env.local'));
loadEnvFile(path.join(ROOT, '.env'));
if (process.env.MYTHOS_ENV_FILE) loadEnvFile(path.resolve(process.env.MYTHOS_ENV_FILE));

const projectStore = new ProjectStore({ root: process.env.MYTHOS_DATA_DIR || path.join(ROOT, 'WorldProjects') });
const projectReady = projectStore.init();
const voiceManager = new VoiceManager({ store: projectStore, appRoot: ROOT, legacyRoot: process.env.MYTHOS_VOICE_ASSETS });
const OLLAMA_BASE_URL = String(process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
const MAN_AI_MODEL = process.env.OLLAMA_MODEL || 'man-ai:latest';
let norlandNarrationInFlight = false;
let narrationWorkerRunning = false;
let pendingNarration = null;
let gameWatchdogRunning = false;
const norlandAdapter = new NorlandAdapter({ onObservations: handleNorlandObservations });
const liveGameSessions = new Map();
const pendingGameDecisions = new Map();
const directorJobs = new Map();
const pendingDirectorContexts = new Map();

const DIRECTOR_INCIDENTS = [
  'None', 'TraderCaravanArrival', 'ResourcePodCrash', 'WandererJoin', 'RaidEnemy', 'ManhunterPack', 'RefugeePodCrash',
  'HeatWave', 'ColdSnap', 'Flashstorm', 'SolarFlare', 'Eclipse', 'ToxicFallout', 'PsychicDrone', 'AnimalInsanitySingle',
];
const DIRECTOR_WEATHER = ['None', 'Clear', 'Rain', 'RainyThunderstorm', 'DryThunderstorm', 'Fog', 'SnowGentle', 'SnowHard'];
const MANUAL_EVENT_PRESETS = {
  trader: { label: 'Торговец', incidentDef: 'TraderCaravanArrival', weatherDef: 'None', prompt: 'Пусть к поселению направится торговец или торговый караван.' },
  raid: { label: 'Нападение', incidentDef: 'RaidEnemy', weatherDef: 'None', prompt: 'Организуй соразмерное текущему состоянию нападение.' },
  manhunter: { label: 'Бешеные звери', incidentDef: 'ManhunterPack', weatherDef: 'None', prompt: 'К поселению приближаются обезумевшие звери.' },
  drought: { label: 'Жара / засуха', incidentDef: 'HeatWave', weatherDef: 'Clear', prompt: 'Начинается жара и засушливый период, который испытывает запасы поселения.' },
  rain: { label: 'Дождь', incidentDef: 'None', weatherDef: 'Rain', prompt: 'Над поселением начинается продолжительный дождь.' },
  storm: { label: 'Буря', incidentDef: 'None', weatherDef: 'RainyThunderstorm', prompt: 'К поселению подходит сильная гроза и буря.' },
  wanderer: { label: 'Странник', incidentDef: 'WandererJoin', weatherDef: 'None', prompt: 'К поселению выходит странник с причиной искать здесь новый дом.' },
  resources: { label: 'Ресурсы', incidentDef: 'ResourcePodCrash', weatherDef: 'None', prompt: 'Поселение получает неожиданный шанс пополнить ресурсы.' },
};

const runtime = {
  startedAt: new Date().toISOString(),
  lastTelemetryAt: null,
  connectedGame: null,
  telemetry: { ...DEFAULT_TELEMETRY },
  history: [],
  liveState: { connected: false, phase: 'waiting', game: '', lastSeenAt: null, sessionId: '' },
};

const gameCatalog = [
  {
    id: 'norland',
    name: 'Norland',
    genre: 'Средневековая сюжетная стратегия',
    status: 'ready',
    version: 'наблюдатель журналов и сохранений',
    description: 'Без внедрения в игру наблюдает новые записи и изменения сохранений, выделяет события и реплики для живой хроники.',
  },
  {
    id: 'rimworld',
    name: 'RimWorld',
    genre: 'Колониальный симулятор',
    status: 'ready',
    version: '1.4–1.6',
    description: 'Готовый C#-мост передаёт состояние колонии и исполняет безопасные инциденты.',
  },
  {
    id: 'song-of-syx',
    name: 'Songs of Syx',
    genre: 'Город-государство',
    status: 'planned',
    version: 'адаптер планируется',
    description: 'Профиль протокола подготовлен; потребуется привязка к API модов игры.',
  },
  {
    id: 'project-zomboid',
    name: 'Project Zomboid',
    genre: 'История выживания',
    status: 'planned',
    version: 'адаптер планируется',
    description: 'Будущий Lua-мост для событий мира и дневника выживших.',
  },
];

const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.wav': 'audio/wav',
};

const server = http.createServer(async (req, res) => {
  try {
    await projectReady;
    const url = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);

    if (url.pathname === '/api/health' && req.method === 'GET') {
      const ollama = await getOllamaStatus();
      return json(res, 200, {
        ok: true,
        service: 'MAN.GAMES / ЯДРО МИРА',
        desktop: Boolean(process.env.MYTHOS_DESKTOP),
        aiConfigured: ollama.available || Boolean(process.env.OPENAI_API_KEY),
        provider: ollama.available ? 'ollama' : (process.env.OPENAI_API_KEY ? 'openai' : 'offline'),
        model: ollama.available ? MAN_AI_MODEL : (process.env.OPENAI_MODEL || 'offline-director'),
        providers: { ollama, openai: { available: Boolean(process.env.OPENAI_API_KEY) } },
        uptimeSeconds: Math.round(process.uptime()),
      });
    }

    if (url.pathname === '/api/catalog' && req.method === 'GET') {
      return json(res, 200, { games: gameCatalog });
    }

    if (url.pathname === '/api/storage' && req.method === 'GET') {
      return json(res, 200, await projectStore.storageStats(url.searchParams.get('projectId') || undefined));
    }

    if (url.pathname === '/api/storage/cache/clear' && req.method === 'POST') {
      await voiceManager.clearTransient();
      return json(res, 200, { ok: true, ...(await projectStore.clearTemporaryCache()) });
    }

    if (url.pathname === '/api/storage/history/reset' && req.method === 'POST') {
      const input = await readJson(req);
      if (input.confirmation !== 'RESET_CURRENT_HISTORY') return json(res, 400, { error: 'Сброс истории не подтверждён.' });
      const project = await projectStore.get(input.projectId || undefined);
      await voiceManager.clearTransient();
      const resetProject = await projectStore.resetHistory(project.id);
      for (const [key, session] of liveGameSessions.entries()) {
        if (session.projectId === project.id) liveGameSessions.delete(key);
      }
      runtime.telemetry = resetProject.state.telemetry;
      runtime.history = [];
      runtime.lastTelemetryAt = null;
      runtime.connectedGame = null;
      runtime.liveState = { connected: false, phase: 'waiting', game: '', lastSeenAt: null, sessionId: '' };
      return json(res, 200, { ok: true, project: resetProject, storage: await projectStore.storageStats(project.id) });
    }

    if (url.pathname === '/api/state' && req.method === 'GET') {
      const project = await projectStore.get();
      const history = await projectStore.recentEvents(30);
      const worldEvents = await projectStore.recentGameEvents(100);
      runtime.telemetry = project.state?.telemetry || runtime.telemetry;
      runtime.history = history;
      const lastSeenAt = project.state?.lastTelemetryAt || runtime.lastTelemetryAt;
      const activeSession = findActiveProjectSession(project.id);
      const norlandLive = String(runtime.connectedGame || '').toLowerCase().includes('norland')
        && Boolean(norlandAdapter.status()?.running);
      runtime.liveState = {
        connected: Boolean(activeSession || norlandLive),
        phase: activeSession ? 'live' : (norlandLive ? 'live' : 'waiting'),
        game: activeSession?.game || (norlandLive ? 'Norland' : ''),
        lastSeenAt: activeSession ? new Date(activeSession.lastSeenAt).toISOString() : (norlandLive ? lastSeenAt : null),
        sessionId: activeSession?.sessionId || (norlandLive ? 'norland-observer' : ''),
        baselineAt: project.state?.live?.baselineAt || null,
      };
      return json(res, 200, {
        ...runtime,
        telemetry: runtime.liveState.connected ? runtime.telemetry : null,
        history,
        worldEvents,
        project,
        analytics: buildGameAnalytics(project, worldEvents, runtime.liveState),
        aiConfigured: (await getOllamaStatus()).available || Boolean(process.env.OPENAI_API_KEY),
      });
    }

    if (url.pathname === '/api/projects' && req.method === 'GET') {
      return json(res, 200, await projectStore.list());
    }

    if (url.pathname === '/api/projects' && req.method === 'POST') {
      const input = await readJson(req);
      const project = await projectStore.create(input.name);
      runtime.telemetry = project.state.telemetry;
      runtime.history = [];
      return json(res, 201, { project, ...(await projectStore.list()) });
    }

    if (url.pathname === '/api/projects/select' && req.method === 'POST') {
      const input = await readJson(req);
      const project = await projectStore.select(String(input.projectId || ''));
      runtime.telemetry = project.state.telemetry;
      runtime.history = await projectStore.recentEvents(30, project.id);
      return json(res, 200, { project });
    }

    if (url.pathname === '/api/projects/settings' && req.method === 'PATCH') {
      const input = await readJson(req);
      return json(res, 200, { project: await projectStore.updateSettings(input.settings || input) });
    }

    if (url.pathname === '/api/projects/chronicle' && req.method === 'GET') {
      const project = await projectStore.get(url.searchParams.get('projectId') || undefined);
      return json(res, 200, { projectId: project.id, path: project.chroniclePath, content: await projectStore.chronicle(project.id) });
    }

    if (url.pathname === '/api/director/decide' && req.method === 'POST') {
      const input = await readJson(req);
      const project = await projectStore.get();
      const connected = Boolean(findActiveProjectSession(project.id))
        || (String(runtime.connectedGame || '').toLowerCase().includes('norland') && Boolean(norlandAdapter.status()?.running));
      if (!connected || !project.state?.telemetry) return json(res, 409, { error: 'Игра не подключена. Состояние нельзя вводить вручную — запустите мир и дождитесь отметки LIVE.' });
      const telemetry = sanitizeTelemetry(project.state.telemetry);
      const manual = sanitizeManualEvent(input);
      const game = String(project.state?.live?.game || runtime.connectedGame || project.game || '');
      const preferences = preferencesFromSettings(project.settings, {
        ...(input.preferences || {}),
        manualRequest: manual.prompt,
        requestedIncident: manual.incidentDef,
        requestedWeather: manual.weatherDef,
        observationOnly: game.toLowerCase().includes('norland'),
      });
      const memory = await projectStore.context(12, project.id);
      memory.manualRequest = manual;
      memory.currentColonists = telemetry.colonistDetails;
      const decision = await createDirectorDecision(telemetry, preferences, input.useAi !== false, memory);
      applyManualDirective(decision, manual, game);
      await rememberDecision(decision, telemetry, input.source || 'manual-request', project.id);
      const queuedForGame = !preferences.observationOnly && (decision.shouldFire || decision.weatherDef !== 'None');
      if (queuedForGame) pendingGameDecisions.set(project.id, decision);
      return json(res, 200, { decision, queuedForGame });
    }

    if (url.pathname === '/api/game/telemetry' && req.method === 'POST') {
      const input = await readJson(req);
      const game = String(input.game || 'RimWorld').slice(0, 80);
      const saveId = String(input.saveId || '').slice(0, 500);
      const sessionId = String(input.sessionId || 'legacy-session').slice(0, 100);
      const events = sanitizeGameEvents(input.events);
      const incomingTelemetry = input.telemetry || input;
      const telemetryPreview = sanitizeTelemetry({ ...incomingTelemetry, recentGameEvents: [], gameTick: input.gameTick });
      const boundProject = await projectStore.resolveForSave(game, saveId, telemetryPreview.colonyName);
      const telemetryBase = input.partial ? (boundProject.state?.telemetry || runtime.telemetry || {}) : {};
      let telemetry = sanitizeTelemetry({ ...telemetryBase, ...incomingTelemetry, recentGameEvents: [], gameTick: input.gameTick });
      const sessionKey = `${game.toLowerCase()}|${saveId}|${sessionId}`;
      const previousSession = liveGameSessions.get(sessionKey);
      const baseline = input.phase === 'baseline' || !previousSession;
      const recentEvents = baseline ? [] : [...new Map([...(previousSession?.events || []), ...events].map((event) => [event.id, event])).values()].slice(-20);
      telemetry = sanitizeTelemetry({ ...telemetryBase, ...incomingTelemetry, recentGameEvents: recentEvents, gameTick: input.gameTick });
      if (!baseline && events.length) await projectStore.recordGameEvents(events, game, boundProject.id);
      liveGameSessions.set(sessionKey, {
        lastSeenAt: Date.now(),
        projectId: boundProject.id,
        sessionId,
        sessionKey,
        game,
        saveId,
        events: recentEvents,
        telemetry,
      });
      runtime.telemetry = telemetry;
      runtime.lastTelemetryAt = new Date().toISOString();
      runtime.connectedGame = game;
      runtime.liveState = { connected: true, phase: baseline ? 'baseline' : 'live', game, lastSeenAt: runtime.lastTelemetryAt, sessionId };
      const gate = await projectStore.shouldDirect(telemetry, boundProject.id, { baseline, events });
      await projectStore.recordTelemetry(telemetry, boundProject.id, { sessionId, phase: baseline ? 'baseline' : 'live', gameTick: input.gameTick, game });
      const currentProject = await projectStore.get(boundProject.id);
      const pendingDecision = pendingGameDecisions.get(boundProject.id);
      if (pendingDecision) {
        pendingGameDecisions.delete(boundProject.id);
        return json(res, 200, { ok: true, decision: pendingDecision, phase: 'live', manual: true, activeStyle: currentProject.settings.directorStyle || currentProject.settings.voiceStyle });
      }
      if (!gate.should) return json(res, 200, {
        ok: true,
        decision: null,
        waiting: gate.reason,
        phase: baseline ? 'baseline' : 'live',
        activeStyle: currentProject.settings.directorStyle || currentProject.settings.voiceStyle,
      });
      const preferences = preferencesFromSettings(currentProject.settings, input.preferences || {});
      const scheduled = scheduleDirectorJob({
        projectId: boundProject.id,
        telemetry,
        preferences,
        useAi: input.useAi !== false,
        events,
        source: events.length ? 'rimworld-live-event' : 'rimworld-current-state',
        sessionKey,
        game,
      });
      return json(res, 200, {
        ok: true,
        decision: null,
        processing: scheduled,
        waiting: scheduled ? 'director-processing' : 'director-already-processing',
        phase: 'live',
        activeStyle: preferences.style,
      });
    }

    if (url.pathname === '/api/game/disconnect' && req.method === 'POST') {
      const input = await readJson(req);
      const disconnected = await disconnectGameSessions({
        game: cleanText(input.game, runtime.connectedGame || 'RimWorld', 80),
        sessionId: cleanText(input.sessionId, '', 100),
        reason: cleanText(input.reason, 'bridge-disconnect', 80),
      });
      return json(res, 200, { ok: true, disconnected });
    }

    if (url.pathname === '/api/voice/catalog' && req.method === 'GET') {
      return json(res, 200, await voiceManager.catalog());
    }

    if (url.pathname === '/api/voice/synthesize' && req.method === 'POST') {
      const input = await readJson(req);
      const result = await voiceManager.synthesize(input.text, input);
      if (input.playOnServer) voiceManager.play(projectStore.audioPath(result.fileName, input.projectId));
      return json(res, 200, result);
    }

    if (url.pathname.startsWith('/api/audio/') && req.method === 'GET') {
      const [, , , projectId, fileName] = url.pathname.split('/');
      return serveAudio(projectId, fileName, res);
    }

    if (url.pathname === '/api/integrations/detect' && req.method === 'GET') {
      const detectedNorland = await norlandAdapter.detect();
      const norlandState = norlandAdapter.status();
      return json(res, 200, {
        rimworld: await statusRimWorld(),
        norland: {
          ...detectedNorland,
          ...norlandState,
          gamePath: norlandState.gamePath || detectedNorland.gamePath,
          dataPath: norlandState.dataPath || detectedNorland.dataPath,
        },
      });
    }

    if (url.pathname === '/api/integrations/norland/start' && req.method === 'POST') {
      const input = await readJson(req);
      const status = await norlandAdapter.start(input);
      const project = status.saveId ? await projectStore.resolveForSave('Norland', status.saveId, status.worldName || 'Norland') : await projectStore.get();
      return json(res, 200, { ...status, project });
    }

    if (url.pathname === '/api/integrations/norland/stop' && req.method === 'POST') {
      return json(res, 200, norlandAdapter.stop());
    }

    if (url.pathname === '/api/mod/install' && req.method === 'POST') {
      const input = await readJson(req);
      const gameId = String(input.gameId || '');
      const gamePath = String(input.gamePath || '').trim();
      const bridgeUrl = normalizeBridgeUrl(input.bridgeUrl);
      if (gameId === 'norland') {
        const status = await norlandAdapter.start({ gamePath, dataPath: input.dataPath });
        const project = status.saveId ? await projectStore.resolveForSave('Norland', status.saveId, status.worldName || 'Norland') : await projectStore.get();
        return json(res, 200, { ...status, project });
      }
      if (gameId !== 'rimworld') return json(res, 409, { error: 'Для этой игры адаптер пока не готов.' });
      const result = await installStandaloneRimWorldMod(gamePath, bridgeUrl);
      return json(res, 200, result);
    }

    if (url.pathname.startsWith('/api/')) {
      return json(res, 404, { error: 'API endpoint not found' });
    }

    return serveStatic(url.pathname, res);
  } catch (error) {
    const status = Number(error.statusCode || 500);
    const safeMessage = status >= 500 ? 'Внутренняя ошибка ядра.' : error.message;
    console.error(`[${new Date().toISOString()}]`, error.message);
    return json(res, status, { error: safeMessage, detail: status >= 500 ? error.message : undefined });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`MAN.GAMES / ЯДРО МИРА запущено: http://${HOST}:${PORT}`);
  console.log('ИИ: MAN.AI → OpenAI → автономный режиссёр');
  console.log(`Проекты поселений: ${projectStore.root}`);
});

const gameWatchdogTimer = setInterval(() => {
  checkGameConnections().catch((error) => console.warn(`Контроль связи с игрой: ${error.message}`));
}, GAME_WATCHDOG_INTERVAL_MS);
gameWatchdogTimer.unref?.();

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => {
    clearInterval(gameWatchdogTimer);
    voiceManager.close();
    norlandAdapter.stop?.();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1500).unref();
  });
}

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!match || process.env[match[1]]) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[match[1]] = value;
  }
}

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': 'http://127.0.0.1:4173',
  });
  res.end(body);
}

async function readJson(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (Buffer.byteLength(raw) > MAX_BODY) {
      const error = new Error('Слишком большой пакет телеметрии.');
      error.statusCode = 413;
      throw error;
    }
  }
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    const error = new Error('Некорректный JSON.');
    error.statusCode = 400;
    throw error;
  }
}

async function serveStatic(requestPath, res) {
  const normalized = requestPath === '/' ? '/index.html' : requestPath;
  const filePath = path.resolve(PUBLIC_DIR, `.${normalized}`);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  try {
    const data = await fsp.readFile(filePath);
    res.writeHead(200, {
      'Content-Type': mimeTypes[path.extname(filePath)] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
    });
    res.end(data);
  } catch (error) {
    if (error.code === 'ENOENT') {
      const index = await fsp.readFile(path.join(PUBLIC_DIR, 'index.html'));
      res.writeHead(200, { 'Content-Type': mimeTypes['.html'] });
      return res.end(index);
    }
    throw error;
  }
}

async function serveAudio(projectId, fileName, res) {
  const project = await projectStore.get(decodeURIComponent(projectId || ''));
  const audioPath = projectStore.audioPath(decodeURIComponent(fileName || ''), project.id);
  if (!await exists(audioPath)) {
    res.writeHead(404);
    return res.end('Audio not found');
  }
  const stat = await fsp.stat(audioPath);
  res.writeHead(200, {
    'Content-Type': 'audio/wav',
    'Content-Length': stat.size,
    'Cache-Control': 'no-store',
  });
  let cleanupScheduled = false;
  const cleanup = () => {
    if (cleanupScheduled) return;
    cleanupScheduled = true;
    const timer = setTimeout(() => { voiceManager.releaseAudio(audioPath).catch(() => {}); }, 750);
    timer.unref?.();
  };
  res.once('finish', cleanup);
  res.once('close', cleanup);
  fs.createReadStream(audioPath).pipe(res);
}

let ollamaStatusCache = { checkedAt: 0, value: { available: false, models: [] } };
async function getOllamaStatus() {
  if (Date.now() - ollamaStatusCache.checkedAt < 10_000) return ollamaStatusCache.value;
  try {
    const response = await fetch(`${OLLAMA_BASE_URL}/api/tags`, { signal: AbortSignal.timeout(1500) });
    const result = await response.json();
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const value = { available: true, models: (result.models || []).map((item) => item.name).filter(Boolean) };
    ollamaStatusCache = { checkedAt: Date.now(), value };
    return value;
  } catch {
    const value = { available: false, models: [] };
    ollamaStatusCache = { checkedAt: Date.now(), value };
    return value;
  }
}

async function maybeNarrateDecision(decision, projectId, options = {}) {
  if (!decision?.narration) return null;
  if (options.socialOnly && !isTrustedSocialObservation(decision.observedEvent)) return null;
  const item = { decision, projectId, options };
  if (!await isNarrationContextActive(item)) return null;
  pendingNarration = item;
  if (narrationWorkerRunning) return { queued: true, replacedOlderPending: true };
  narrationWorkerRunning = true;
  let lastResult = null;
  try {
    while (pendingNarration) {
      const item = pendingNarration;
      pendingNarration = null;
      const project = await projectStore.get(item.projectId);
      if (!project.settings.autoNarrate) continue;
      if (!await isNarrationContextActive(item)) continue;
      lastResult = await voiceManager.synthesize(item.decision.narration, {
        projectId: project.id,
        ...project.settings,
        latencyMode: 'realtime',
      });
      const audioPath = projectStore.audioPath(lastResult.fileName, project.id);
      if (!await isNarrationContextActive(item)) {
        await voiceManager.releaseAudio(audioPath);
        lastResult = null;
        continue;
      }
      voiceManager.play(audioPath);
    }
    return lastResult;
  } finally {
    narrationWorkerRunning = false;
    if (pendingNarration) {
      const next = pendingNarration;
      pendingNarration = null;
      maybeNarrateDecision(next.decision, next.projectId, next.options).catch((error) => console.warn(`Озвучка очереди: ${error.message}`));
    }
  }
}

function findActiveProjectSession(projectId) {
  return [...liveGameSessions.values()]
    .filter((session) => session.projectId === projectId)
    .sort((left, right) => Number(right.lastSeenAt || 0) - Number(left.lastSeenAt || 0))[0] || null;
}

function isLiveDirectorContext(context) {
  if (!context?.sessionKey) return true;
  const session = liveGameSessions.get(context.sessionKey);
  return Boolean(session && session.projectId === context.projectId && session.game === context.game);
}

async function isNarrationContextActive(item) {
  if (!item?.options?.requireLiveSession) return true;
  const context = {
    projectId: item.projectId,
    sessionKey: item.options.sessionKey,
    game: item.options.game,
  };
  if (!isLiveDirectorContext(context)) return false;
  return isGameProcessRunning(item.options.game);
}

function gameProcessNames(game) {
  const normalized = String(game || '').toLowerCase();
  if (normalized.includes('rimworld')) return GAME_PROCESS_NAMES.rimworld;
  if (normalized.includes('norland')) return GAME_PROCESS_NAMES.norland;
  return [];
}

async function isGameProcessRunning(game) {
  if (process.env.MYTHOS_DISABLE_GAME_PROCESS_WATCHDOG === '1' || process.platform !== 'win32') return true;
  const names = gameProcessNames(game);
  if (!names.length) return true;
  let receivedDefinitiveAnswer = false;
  for (const name of names) {
    const exists = await tasklistHasProcess(name);
    if (exists === true) return true;
    if (exists === false) receivedDefinitiveAnswer = true;
  }
  return !receivedDefinitiveAnswer;
}

function tasklistHasProcess(executableName) {
  return new Promise((resolve) => {
    execFile('tasklist.exe', ['/FI', `IMAGENAME eq ${executableName}`, '/FO', 'CSV', '/NH'], {
      windowsHide: true,
      encoding: 'utf8',
      timeout: 2_500,
    }, (error, stdout) => {
      if (error) return resolve(null);
      return resolve(String(stdout || '').toLowerCase().includes(String(executableName).toLowerCase()));
    });
  });
}

async function disconnectGameSessions({ game, sessionId = '', reason = 'game-disconnected' } = {}) {
  const normalizedGame = String(game || '').toLowerCase();
  const affectedProjects = new Set();
  let disconnected = 0;
  for (const [key, session] of liveGameSessions.entries()) {
    if (normalizedGame && String(session.game || '').toLowerCase() !== normalizedGame) continue;
    if (sessionId && session.sessionId !== sessionId) continue;
    liveGameSessions.delete(key);
    affectedProjects.add(session.projectId);
    disconnected += 1;
  }
  if (!disconnected) return 0;
  for (const projectId of affectedProjects) {
    pendingGameDecisions.delete(projectId);
    pendingDirectorContexts.delete(projectId);
  }
  if (pendingNarration && affectedProjects.has(pendingNarration.projectId)) pendingNarration = null;
  if (!runtime.connectedGame || String(runtime.connectedGame).toLowerCase() === normalizedGame) {
    runtime.connectedGame = null;
    runtime.lastTelemetryAt = null;
    runtime.liveState = {
      connected: false,
      phase: 'waiting',
      game: '',
      lastSeenAt: null,
      sessionId: '',
      disconnectReason: reason,
    };
  }
  await voiceManager.clearTransient();
  return disconnected;
}

async function checkGameConnections() {
  if (gameWatchdogRunning || process.env.MYTHOS_DISABLE_GAME_PROCESS_WATCHDOG === '1') return;
  gameWatchdogRunning = true;
  try {
    const games = [...new Set([...liveGameSessions.values()].map((session) => session.game).filter(Boolean))];
    for (const game of games) {
      if (!await isGameProcessRunning(game)) {
        await disconnectGameSessions({ game, reason: 'game-process-exited' });
      }
    }
  } finally {
    gameWatchdogRunning = false;
  }
}

function scheduleDirectorJob({ projectId, telemetry, preferences, useAi, events, source, sessionKey, game }) {
  if (directorJobs.has(projectId)) {
    const previous = pendingDirectorContexts.get(projectId);
    const mergedEvents = [...new Map([
      ...((previous?.events || []).map((event) => [event.id, event])),
      ...((events || []).map((event) => [event.id, event])),
    ]).values()].slice(-20);
    pendingDirectorContexts.set(projectId, {
      projectId,
      telemetry,
      preferences,
      useAi,
      events: mergedEvents,
      source: events?.length ? source : (previous?.source || source),
      sessionKey,
      game,
    });
    return false;
  }
  const context = { projectId, telemetry, preferences, useAi, events, source, sessionKey, game };
  const job = (async () => {
    if (!isLiveDirectorContext(context)) return;
    const memory = await projectStore.context(12, projectId);
    memory.currentGameEvents = events;
    memory.currentColonists = telemetry.colonistDetails;
    const decision = await createDirectorDecision(telemetry, preferences, useAi, memory);
    if (!isLiveDirectorContext(context)) return;
    await rememberDecision(decision, telemetry, source, projectId);
    const confirmedSocial = isTrustedSocialObservation(decision.observedEvent);
    if ((decision.shouldFire || decision.weatherDef !== 'None' || confirmedSocial) && !pendingGameDecisions.has(projectId)) {
      pendingGameDecisions.set(projectId, decision);
    }
    await maybeNarrateDecision(decision, projectId, {
      socialOnly: true,
      requireLiveSession: true,
      sessionKey,
      game,
    });
  })()
    .catch((error) => console.warn(`Фоновый ИИ-директор: ${error.message}`))
    .finally(() => {
      directorJobs.delete(projectId);
      const pending = pendingDirectorContexts.get(projectId);
      if (pending) {
        pendingDirectorContexts.delete(projectId);
        scheduleDirectorJob(pending);
      }
    });
  directorJobs.set(projectId, job);
  return true;
}

async function handleNorlandObservations(observations) {
  await projectReady;
  const identity = observations.find((item) => item.saveId) || norlandAdapter.status();
  if (identity.saveId) await projectStore.resolveForSave('Norland', identity.saveId, identity.worldName || 'Norland');
  const saved = await projectStore.recordObservations(observations, 'Norland');
  const currentEvents = saved.map((item, index) => ({
      id: `norland:${item.at || Date.now()}:${index}:${item.type}`,
      type: item.type || 'world-state',
      label: item.type === 'dialogue' ? 'Разговор персонажей' : (item.type === 'social-relation' ? 'Отношения персонажей' : (item.type === 'life-event' ? 'Событие из жизни' : 'Событие Norland')),
      text: item.text,
      tick: 0,
      source: item.source || 'log',
      actors: item.actors || [],
      severity: 'info',
      at: item.at,
    }));
  if (currentEvents.length) await projectStore.recordGameEvents(currentEvents, 'Norland');
  if (!saved.length || norlandNarrationInFlight) return;
  norlandNarrationInFlight = true;
  try {
    const project = await projectStore.get();
    const telemetry = sanitizeTelemetry({
      ...(project.state?.telemetry || runtime.telemetry),
      colonyName: project.name,
      season: 'Наблюдение Norland',
      storytellerPressure: Math.min(100, 35 + saved.length * 5),
    });
    runtime.connectedGame = 'Norland';
    runtime.lastTelemetryAt = new Date().toISOString();
    await projectStore.recordTelemetry(telemetry, project.id, { sessionId: 'norland-observer', phase: 'live', game: 'Norland' });
    const preferences = sanitizePreferences({
      provider: 'auto',
    ollamaModel: MAN_AI_MODEL,
      style: project.settings.voiceStyle,
      tension: telemetry.storytellerPressure,
      mercy: 50,
      observationOnly: true,
    });
    const memory = await projectStore.context();
    memory.currentGameEvents = currentEvents;
    memory.currentColonists = telemetry.colonistDetails;
    const decision = await createDirectorDecision(telemetry, preferences, true, memory);
    decision.incidentDef = 'None';
    decision.weatherDef = 'None';
    decision.shouldFire = false;
    decision.points = 0;
    await rememberDecision(decision, telemetry, 'norland-observer');
    await maybeNarrateDecision(decision);
  } catch (error) {
    console.warn(`Norland-наблюдатель: ${error.message}`);
  } finally {
    norlandNarrationInFlight = false;
  }
}

function sanitizeTelemetry(value) {
  const source = value && typeof value === 'object' ? value : {};
  return {
    colonyName: cleanText(source.colonyName, 'Безымянная колония', 80),
    colonists: clampNumber(source.colonists, 0, 500, 5),
    mood: clampNumber(source.mood, 0, 100, 55),
    wealth: clampNumber(source.wealth, 0, 1_000_000_000, 50000),
    foodDays: clampNumber(source.foodDays, 0, 10000, 7),
    injuries: clampNumber(source.injuries, 0, 500, 0),
    threats: clampNumber(source.threats, 0, 100, 0),
    season: cleanText(source.season, 'Неизвестный сезон', 60),
    storytellerPressure: clampNumber(source.storytellerPressure, 0, 100, 50),
    temperature: clampNumber(source.temperature, -150, 150, 0),
    prisoners: clampNumber(source.prisoners, 0, 500, 0),
    animals: clampNumber(source.animals, 0, 2000, 0),
    downed: clampNumber(source.downed, 0, 500, 0),
    mentalBreakRisks: clampNumber(source.mentalBreakRisks, 0, 500, 0),
    mapName: cleanText(source.mapName, '', 100),
    biome: cleanText(source.biome, '', 100),
    gameTick: clampNumber(source.gameTick, 0, Number.MAX_SAFE_INTEGER, 0),
    colonistDetails: sanitizeColonists(source.colonistDetails),
    recentGameEvents: sanitizeGameEvents(source.recentGameEvents),
  };
}

function sanitizePreferences(value) {
  const allowedStyles = ['frontier-noir', 'dynasty-drama', 'political-fantasy', 'arctic-horror', 'epic-chronicle', 'space-opera', 'grim-survival', 'absurd-cosmos'];
  const allowedModels = ['gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna'];
  return {
    style: allowedStyles.includes(value.style) ? value.style : 'frontier-noir',
    reference: cleanText(value.reference, '', 120),
    tension: clampNumber(value.tension, 0, 100, 58),
    mercy: clampNumber(value.mercy, 0, 100, 42),
    model: allowedModels.includes(value.model) ? value.model : (process.env.OPENAI_MODEL || 'gpt-5.6-sol'),
    provider: ['auto', 'ollama', 'openai', 'offline'].includes(value.provider) ? value.provider : 'auto',
    ollamaModel: cleanText(value.ollamaModel, MAN_AI_MODEL, 100),
    observationOnly: Boolean(value.observationOnly),
    manualRequest: cleanText(value.manualRequest, '', 700),
    requestedIncident: DIRECTOR_INCIDENTS.includes(value.requestedIncident) ? value.requestedIncident : 'None',
    requestedWeather: DIRECTOR_WEATHER.includes(value.requestedWeather) ? value.requestedWeather : 'None',
  };
}

function sanitizeManualEvent(input = {}) {
  const presetId = cleanText(input.preset, '', 40);
  const preset = MANUAL_EVENT_PRESETS[presetId] || null;
  const custom = cleanText(input.request, '', 700);
  const prompt = [preset?.prompt, custom].filter(Boolean).join(' Уточнение игрока: ')
    || 'Создай уместный повествовательный такт, не подменяя состояние колонии.';
  return {
    preset: presetId,
    label: preset?.label || 'Собственный запрос',
    prompt,
    incidentDef: preset?.incidentDef || 'None',
    weatherDef: preset?.weatherDef || 'None',
  };
}

function applyManualDirective(decision, manual, game) {
  if (String(game || '').toLowerCase().includes('norland')) {
    decision.incidentDef = 'None';
    decision.weatherDef = 'None';
    decision.shouldFire = false;
    decision.points = 0;
    return decision;
  }
  if (manual.incidentDef !== 'None') decision.incidentDef = manual.incidentDef;
  if (manual.weatherDef !== 'None') decision.weatherDef = manual.weatherDef;
  decision.shouldFire = decision.incidentDef !== 'None' || decision.weatherDef !== 'None';
  return decision;
}

function preferencesFromSettings(settings = {}, overrides = {}) {
  return sanitizePreferences({
    style: settings.directorStyle || settings.voiceStyle,
    tension: settings.directorTension,
    mercy: settings.directorMercy,
    provider: settings.aiProvider,
    ollamaModel: settings.ollamaModel,
    model: settings.openaiModel,
    ...overrides,
  });
}

function storyStyleDescription(style) {
  return ({
    'frontier-noir': 'мрачный фронтир, сухая человечность, короткие кинематографичные фразы и скрытая надежда.',
    'dynasty-drama': 'семейная драма о долге, доверии, наследии и последствиях решений.',
    'political-fantasy': 'оригинальная суровая политическая фэнтези-сага об интригах, верности и цене власти.',
    'arctic-horror': 'тревожная изоляция, тишина и неизвестная угроза без натуралистичной жестокости.',
    'epic-chronicle': 'широкая эпическая летопись судьбы поселения и поступков его жителей.',
    'space-opera': 'масштабная космическая драма об экспедиции, неизвестности и стойкости людей.',
    'grim-survival': 'жёсткая практичная драма выживания, моральных компромиссов и редкой надежды.',
    'absurd-cosmos': 'тёплая абсурдная фантастика, ирония и странность мира.',
  })[style] || 'мрачная хроника фронтира.';
}

function sanitizeGameEvents(value) {
  return (Array.isArray(value) ? value : []).slice(-20).map((item) => ({
    id: cleanText(item?.id, `game-event-${Date.now().toString(36)}`, 120),
    type: cleanText(item?.type, 'event', 40),
    label: cleanText(item?.label, 'Событие', 160),
    text: cleanText(item?.text, item?.label || '', 1000),
    tick: clampNumber(item?.tick, 0, Number.MAX_SAFE_INTEGER, 0),
    actors: (Array.isArray(item?.actors) ? item.actors : []).slice(0, 8).map((actor) => cleanText(actor, '', 80)).filter(Boolean),
    severity: ['info', 'warning', 'critical'].includes(item?.severity) ? item.severity : 'info',
    source: cleanText(item?.source, 'rimworld-mod', 100),
    subjectId: cleanText(item?.subjectId, '', 80),
    relatedPawnId: cleanText(item?.relatedPawnId, '', 80),
    speaker: cleanText(item?.speaker, '', 80),
    listener: cleanText(item?.listener, '', 80),
    topic: cleanText(item?.topic, item?.label || '', 160),
    at: cleanText(item?.at, '', 60) || undefined,
  })).filter((item) => item.text);
}

function sanitizeColonists(value) {
  return (Array.isArray(value) ? value : []).slice(0, 80).map((pawn) => ({
    id: cleanText(String(pawn?.id || pawn?.name || ''), 'pawn', 80),
    name: cleanText(pawn?.name, 'Поселенец', 80),
    mood: clampNumber(pawn?.mood, 0, 100, 50),
    food: clampNumber(pawn?.food, 0, 100, 50),
    rest: clampNumber(pawn?.rest, 0, 100, 50),
    health: cleanText(pawn?.health, 'Стабильно', 120),
    job: cleanText(pawn?.job, 'Нет задачи', 120),
    mentalState: cleanText(pawn?.mentalState, '', 120),
    downed: Boolean(pawn?.downed),
    conditions: (Array.isArray(pawn?.conditions) ? pawn.conditions : []).slice(0, 12).map((item) => cleanText(item, '', 120)).filter(Boolean),
    relationships: (Array.isArray(pawn?.relationships) ? pawn.relationships : []).slice(0, 12).map((item) => cleanText(item, '', 160)).filter(Boolean),
    relationshipDetails: (Array.isArray(pawn?.relationshipDetails) ? pawn.relationshipDetails : []).slice(0, 80).map((relation) => ({
      targetId: cleanText(String(relation?.targetId || relation?.targetName || ''), '', 80),
      targetName: cleanText(relation?.targetName, 'Другой житель', 80),
      opinion: clampNumber(relation?.opinion, -100, 100, 0),
      relation: cleanText(relation?.relation, '', 160),
    })).filter((relation) => relation.targetId || relation.targetName),
    medicalWorker: cleanText(pawn?.medicalWorker, '', 80),
  }));
}

function buildGameAnalytics(project, worldEvents = [], liveState = {}) {
  const state = project?.state || {};
  const telemetry = state.telemetry || {};
  const game = String(liveState.game || project?.game || '').trim();
  const gameKey = game.toLowerCase();
  const telemetryAvailable = Boolean(state.lastTelemetryAt);
  const trend = (Array.isArray(state.telemetryTrend) ? state.telemetryTrend : []).slice(-120).map((sample) => ({
    at: cleanText(sample?.at, '', 60),
    gameTick: clampNumber(sample?.gameTick, 0, Number.MAX_SAFE_INTEGER, 0),
    wealth: clampNumber(sample?.wealth, 0, 1_000_000_000, 0),
    colonists: clampNumber(sample?.colonists, 0, 500, 0),
    foodDays: clampNumber(sample?.foodDays, 0, 10_000, 0),
    mood: clampNumber(sample?.mood, 0, 100, 0),
    injuries: clampNumber(sample?.injuries, 0, 500, 0),
    threats: clampNumber(sample?.threats, 0, 100, 0),
  }));
  const first = trend[0] || null;
  const last = trend[trend.length - 1] || null;
  const wealthDelta = first && last ? last.wealth - first.wealth : 0;
  const wealthPercent = first?.wealth > 0 ? wealthDelta / first.wealth * 100 : 0;
  const colonists = Array.isArray(telemetry.colonistDetails) ? telemetry.colonistDetails : [];
  const nodes = new Map();
  const nameToId = new Map();
  for (const pawn of colonists) {
    const id = String(pawn.id || pawn.name || `pawn-${nodes.size + 1}`);
    const node = { id, name: pawn.name || 'Поселенец', mood: Number(pawn.mood || 0), health: pawn.health || '', observed: false, mentions: 0 };
    nodes.set(id, node);
    nameToId.set(String(node.name).toLowerCase(), id);
  }
  const edgeMap = new Map();
  for (const pawn of colonists) {
    const sourceId = String(pawn.id || pawn.name || '');
    for (const relation of pawn.relationshipDetails || []) {
      const targetId = String(relation.targetId || nameToId.get(String(relation.targetName || '').toLowerCase()) || relation.targetName || '');
      if (!sourceId || !targetId || sourceId === targetId) continue;
      if (!nodes.has(targetId)) nodes.set(targetId, { id: targetId, name: relation.targetName || 'Другой житель', mood: 0, health: '', observed: true, mentions: 0 });
      const ids = [sourceId, targetId].sort();
      const key = ids.join('|');
      const edge = edgeMap.get(key) || { id: key, source: ids[0], target: ids[1], opinions: [], relations: [], observations: 0 };
      edge.opinions.push(Number(relation.opinion || 0));
      if (relation.relation && !edge.relations.includes(relation.relation)) edge.relations.push(relation.relation);
      edgeMap.set(key, edge);
    }
  }
  const events = (Array.isArray(worldEvents) ? worldEvents : []).filter((event) => event?.text);
  const lifeTypes = new Set(['health-condition', 'medical-incident', 'pawn-downed', 'mental-state', 'social-relation', 'social-shift', 'dialogue', 'thought', 'life-event']);
  const npcEvents = events.filter((event) => lifeTypes.has(event.type) || (event.actors || []).length);
  const breakdown = { health: 0, social: 0, dialogue: 0, life: 0, mental: 0 };
  for (const event of npcEvents) {
    if (['health-condition', 'medical-incident', 'pawn-downed'].includes(event.type)) breakdown.health += 1;
    else if (['mental-state', 'thought'].includes(event.type)) breakdown.mental += 1;
    else if (event.type === 'dialogue') breakdown.dialogue += 1;
    else if (event.type === 'life-event') breakdown.life += 1;
    else if (['social-relation', 'social-shift'].includes(event.type)) breakdown.social += 1;
    const actorIds = [...new Set((event.actors || []).map((name) => {
      const normalized = String(name || '').trim();
      if (!normalized) return '';
      const known = nameToId.get(normalized.toLowerCase());
      if (known) return known;
      const id = `actor:${normalized.toLowerCase()}`;
      if (!nodes.has(id)) nodes.set(id, { id, name: normalized, mood: 0, health: '', observed: true, mentions: 0 });
      nameToId.set(normalized.toLowerCase(), id);
      return id;
    }).filter(Boolean))];
    for (const id of actorIds) nodes.get(id).mentions += 1;
    if ((gameKey.includes('norland') || !colonists.length) && actorIds.length >= 2) {
      const ids = actorIds.slice(0, 2).sort();
      const key = ids.join('|');
      const edge = edgeMap.get(key) || { id: key, source: ids[0], target: ids[1], opinions: [], relations: [], observations: 0 };
      edge.opinions.push(inferObservedOpinion(event));
      edge.observations += 1;
      if (event.label && !edge.relations.includes(event.label)) edge.relations.push(event.label);
      edgeMap.set(key, edge);
    }
  }
  const edges = [...edgeMap.values()].map((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    opinion: edge.opinions.length ? Math.round(edge.opinions.reduce((sum, value) => sum + value, 0) / edge.opinions.length) : 0,
    relation: edge.relations.slice(0, 3).join(' · '),
    observations: edge.observations,
  }));
  const opinionValues = edges.map((edge) => edge.opinion);
  const averageOpinion = opinionValues.length ? Math.round(opinionValues.reduce((sum, value) => sum + value, 0) / opinionValues.length) : 0;
  const population = Math.max(0, Number(telemetry.colonists || colonists.length || 0));
  const healthIndex = telemetryAvailable && population
    ? Math.max(0, Math.round(100 - Number(telemetry.injuries || 0) / population * 24 - Number(telemetry.downed || 0) / population * 35 - Number(telemetry.mentalBreakRisks || 0) / population * 12))
    : 0;
  return {
    game,
    available: telemetryAvailable || events.length > 0,
    updatedAt: state.lastTelemetryAt || events[0]?.at || null,
    trend,
    economy: {
      available: telemetryAvailable && gameKey.includes('rimworld') && trend.length > 0,
      wealth: last?.wealth ?? Number(telemetry.wealth || 0),
      wealthDelta,
      wealthPercent: Math.round(wealthPercent * 10) / 10,
      populationDelta: first && last ? last.colonists - first.colonists : 0,
      foodDelta: first && last ? last.foodDays - first.foodDays : 0,
      moodDelta: first && last ? last.mood - first.mood : 0,
      windowStartAt: first?.at || null,
    },
    colony: {
      population,
      foodDays: Number(telemetry.foodDays || 0),
      mood: Number(telemetry.mood || 0),
      healthIndex,
      injuries: Number(telemetry.injuries || 0),
      threats: Number(telemetry.threats || 0),
    },
    relationships: {
      exact: colonists.some((pawn) => (pawn.relationshipDetails || []).length),
      nodes: [...nodes.values()].slice(0, 40),
      edges: edges.slice(0, 160),
      averageOpinion,
      positive: edges.filter((edge) => edge.opinion >= 20).length,
      negative: edges.filter((edge) => edge.opinion <= -20).length,
    },
    npcLife: { total: npcEvents.length, breakdown, events: npcEvents.slice(0, 40) },
    coverage: gameKey.includes('norland')
      ? 'Наблюдаемые логи и новые строки сохранения; экономика и точные числовые мнения недоступны без API игры.'
      : 'Живой мод-мост: состояние колонии, здоровье, занятия и точные мнения жителей.',
  };
}

function inferObservedOpinion(event) {
  const text = `${event?.label || ''} ${event?.text || ''}`.toLowerCase();
  if (/люб|друж|помир|помог|свадьб|женил|friend|love|married|help/.test(text)) return 45;
  if (/ненави|поссор|предал|враг|убил|казн|hate|betray|enemy|killed/.test(text)) return -45;
  return event?.severity === 'critical' ? -30 : (event?.severity === 'warning' ? -15 : 0);
}

async function createDirectorDecision(telemetry, preferences, useAi, memory = {}) {
  const observedEvents = Array.isArray(memory.currentGameEvents)
    ? memory.currentGameEvents.filter((event) => event?.text)
    : [];
  const ground = (decision) => (!preferences.manualRequest && observedEvents.length
    ? groundObservedDecision(decision, telemetry, preferences, observedEvents, memory)
    : decision);
  const errors = [];
  if (useAi && ['auto', 'ollama'].includes(preferences.provider)) {
    try {
      const ollama = await getOllamaStatus();
      if (!ollama.available) throw new Error('локальное ядро MAN.AI не отвечает');
      return ground(await requestOllamaDecision(telemetry, preferences, memory, ollama.models));
    } catch (error) {
      errors.push(`Ollama: ${error.message}`);
      console.warn(`Ollama недоступен: ${error.message}`);
    }
  }
  if (useAi && ['auto', 'openai'].includes(preferences.provider) && process.env.OPENAI_API_KEY) {
    try {
      return ground(await requestOpenAIDecision(telemetry, preferences, memory));
    } catch (error) {
      errors.push(`OpenAI: ${error.message}`);
      console.warn(`OpenAI недоступен: ${error.message}`);
    }
  }
  const fallback = !preferences.manualRequest && observedEvents.length
    ? createObservedFactDecision(telemetry, preferences, observedEvents, memory)
    : createFallbackDecision(telemetry, preferences, memory);
  if (preferences.observationOnly) {
    fallback.incidentDef = 'None';
    fallback.weatherDef = 'None';
    fallback.shouldFire = false;
  }
  if (errors.length) {
    fallback.provider = 'offline-fallback';
    fallback.providerWarning = errors.join(' · ');
  }
  return fallback;
}

function createObservedFactDecision(telemetry, preferences, events, memory = {}) {
  const primary = selectPrimaryObservedEvent(events);
  const roles = eventRoles(primary);
  const actors = roles.actors;
  const narration = buildObservedNarration(primary, telemetry, preferences, events, memory);
  const social = ['dialogue', 'social-relation', 'social-shift', 'life-event'].includes(primary.type) || actors.length > 1;
  return {
    ...normalizeDecision({
    eventId: `observed-${primary.id || Date.now().toString(36)}`,
    title: observedEventTitle(primary, roles),
    category: social ? 'social' : (primary.severity === 'critical' ? 'disaster' : 'mystery'),
    incidentDef: 'None',
    weatherDef: 'None',
    severity: primary.severity === 'critical' ? 8 : (primary.severity === 'warning' ? 5 : 3),
    delaySeconds: 0,
    narration,
    rationale: `Свежий факт из ${primary.source || 'игрового журнала'} связан с состоянием участников и недавней памятью мира. Возможная реплика является художественной реконструкцией, а не новым игровым фактом.`,
    shouldFire: false,
    points: 0,
    }, 'observed-fact'),
    observedEvent: observedEventMetadata(primary),
  };
}

const NARRATION_CLICHES = [
  'На краю мира даже короткий эпизод становится частью общей памяти',
  'Именно из таких встреч складывается личная история поселения',
  'Так ещё одна точная строка вошла в летопись поселения',
  'Этот человеческий эпизод стал частью общей хроники экспедиции',
];

function groundObservedDecision(decision, telemetry, preferences, events, memory) {
  const primary = selectPrimaryObservedEvent(events);
  const roles = eventRoles(primary);
  const trustedSocial = isTrustedSocialObservation(primary);
  let narration = trustedSocial
    ? buildObservedNarration(primary, telemetry, preferences, events, memory)
    : removeNarrationCliches(cleanText(decision?.narration, '', 1200));
  const requiredNames = primary.type === 'dialogue'
    ? [roles.speaker, roles.listener].filter(Boolean)
    : roles.actors.slice(0, 2);
  const topic = cleanText(primary.topic || primary.label, '', 160);
  const missingName = requiredNames.some((name) => !includesText(narration, name));
  const missingTopic = primary.type === 'dialogue' && topic && !includesTopic(narration, topic);
  let rolePrefixed = false;
  if (!narration || narration.length < 60) {
    narration = buildObservedNarration(primary, telemetry, preferences, events, memory);
  } else if (missingName || missingTopic) {
    narration = `${eventRoleLead(primary, roles)} ${narration}`;
    rolePrefixed = true;
  }
  const relatedContext = findRelevantContext(primary, events, memory, roles);
  if (primary.type === 'dialogue' && relatedContext && !mentionsContext(narration, relatedContext, roles)) {
    narration = `${rolePrefixed ? '' : `${eventRoleLead(primary, roles)} `}Недавний факт, который влияет на этот разговор: ${trimSentence(relatedContext.text, 240)} ${narration}`;
  }
  narration = removeNarrationCliches(narration);
  if (isRepeatedNarration(narration, memory?.recentEvents)) {
    narration = buildObservedNarration(primary, telemetry, preferences, events, memory);
  }
  return {
    ...decision,
    title: observedEventTitle(primary, roles),
    category: ['dialogue', 'social-relation', 'social-shift', 'life-event', 'thought'].includes(primary.type)
      ? 'social'
      : (primary.severity === 'critical' ? 'disaster' : decision.category),
    incidentDef: 'None',
    weatherDef: 'None',
    shouldFire: false,
    points: 0,
    delaySeconds: 0,
    narration: cleanText(narration, buildObservedNarration(primary, telemetry, preferences, events, memory), 1200),
    observedEvent: observedEventMetadata(primary),
    rationale: cleanText(
      `${decision?.rationale || ''} Рассказ привязан к свежему событию ${primary.id || primary.type}; имена и роли участников проверены ядром.`,
      'Рассказ привязан к свежему игровому факту; имена и роли участников проверены ядром.',
      600,
    ),
  };
}

function buildObservedNarration(primary, telemetry, preferences, events, memory) {
  const roles = eventRoles(primary);
  const context = findRelevantContext(primary, events, memory, roles);
  const resident = findResidentContext(telemetry, roles.speaker || roles.actors[0]);
  if (primary.type === 'dialogue') {
    return buildVerifiedSocialNarration(primary, roles, context, preferences.style);
  }

  if (primary.type === 'thought') {
    const actor = roles.speaker || roles.actors[0] || 'Один из жителей';
    const topic = cleanText(primary.topic || primary.label, 'происходящем', 150);
    const contextLine = context ? ` Недавний факт всё ещё рядом: ${trimSentence(context.text, 240)}` : '';
    return `${actor} думает о том, что в журнале названо «${topic}».${contextLine} ${styleReflection(preferences.style, resident, telemetry)}`;
  }

  const fact = ensureActorNames(primary.text, roles.actors);
  const contextLine = context ? ` Это отзывается в недавнем событии: ${trimSentence(context.text, 240)}` : '';
  return `${fact}${contextLine} ${styleReflection(preferences.style, resident, telemetry)}`;
}

function selectPrimaryObservedEvent(events) {
  const verifiedSocialEvents = (events || []).filter(isTrustedSocialObservation);
  if (verifiedSocialEvents.length) {
    return verifiedSocialEvents.reduce((latest, event) => (
      Number(event?.tick || 0) >= Number(latest?.tick || 0) ? event : latest
    ));
  }
  const priorities = {
    dialogue: 90,
    'medical-incident': 80,
    'pawn-downed': 78,
    thought: 70,
    'mental-state': 68,
    'social-shift': 64,
    'social-relation': 62,
    'life-event': 58,
    'health-condition': 55,
    letter: 40,
    message: 30,
  };
  return (events || []).reduce((best, event) => {
    if (!best) return event;
    const tickDelta = Number(event?.tick || 0) - Number(best?.tick || 0);
    if (tickDelta !== 0) return tickDelta > 0 ? event : best;
    const eventPriority = (priorities[event?.type] || 0) + (event?.severity === 'critical' ? 8 : (event?.severity === 'warning' ? 3 : 0));
    const bestPriority = (priorities[best?.type] || 0) + (best?.severity === 'critical' ? 8 : (best?.severity === 'warning' ? 3 : 0));
    return eventPriority >= bestPriority ? event : best;
  }, null);
}

function isTrustedSocialObservation(event) {
  return event?.type === 'dialogue'
    && String(event?.source || '').toLowerCase() === 'rimworld-playlog'
    && Boolean(cleanText(event?.speaker, '', 80))
    && Boolean(cleanText(event?.topic || event?.label, '', 160));
}

function observedEventMetadata(event) {
  return {
    id: cleanText(event?.id, '', 120),
    type: cleanText(event?.type, '', 40),
    source: cleanText(event?.source, '', 100),
    tick: clampNumber(event?.tick, 0, Number.MAX_SAFE_INTEGER, 0),
    speaker: cleanText(event?.speaker, '', 80),
    listener: cleanText(event?.listener, '', 80),
    topic: cleanText(event?.topic || event?.label, '', 160),
  };
}

function buildVerifiedSocialNarration(primary, roles, context, style) {
  const speaker = roles.speaker || roles.actors[0] || 'Персонаж';
  const listener = roles.listener || roles.actors.find((actor) => actor !== speaker) || '';
  const topic = cleanText(primary?.topic || primary?.label, 'разговор', 160);
  const currentFact = listener
    ? `${speaker}: собеседник — ${listener}; тема — «${topic}».`
    : `${speaker}: тема — «${topic}».`;
  if (!context) return currentFact;
  const previousFact = trimSentence(context.text, 230).replace(/[.!?…]+$/u, '');
  const link = ({
    'political-fantasy': `На фоне недавнего факта — ${previousFact} — тема доверия приобретает особый вес.`,
    'dynasty-drama': `На фоне недавнего факта — ${previousFact} — этот разговор звучит более лично.`,
    'grim-survival': `На фоне недавнего факта — ${previousFact} — разговор касается не только слов, но и общей стойкости.`,
    'absurd-cosmos': `На фоне недавнего факта — ${previousFact} — обычная тема получает неожиданно серьёзный оттенок.`,
  })[style] || `Этот разговор связан с недавним подтверждённым событием: ${previousFact}.`;
  return `${currentFact} ${link}`;
}

function eventRoles(event) {
  const actors = [...new Set([
    cleanText(event?.speaker, '', 80),
    cleanText(event?.listener, '', 80),
    ...(Array.isArray(event?.actors) ? event.actors.map((actor) => cleanText(actor, '', 80)) : []),
  ].filter(Boolean))];
  const speaker = cleanText(event?.speaker, event?.type === 'dialogue' ? actors[0] : '', 80);
  const listener = cleanText(event?.listener, event?.type === 'dialogue' ? actors.find((actor) => actor !== speaker) || '' : '', 80);
  return { actors, speaker, listener };
}

function eventRoleLead(event, roles = eventRoles(event)) {
  const topic = cleanText(event?.topic || event?.label, 'последних событиях', 160);
  if (event?.type === 'dialogue' && roles.speaker && roles.listener) {
    return `${roles.speaker} начинает разговор; собеседник — ${roles.listener}. Тема — «${topic}».`;
  }
  if (event?.type === 'dialogue' && roles.speaker) {
    return `${roles.speaker} вслух говорит на тему «${topic}».`;
  }
  if (roles.actors.length >= 2) return `${roles.actors[0]} и ${roles.actors[1]} оказываются в центре события «${topic}».`;
  if (roles.actors.length === 1) return `${roles.actors[0]}: ${topic}.`;
  return `${topic}.`;
}

function observedEventTitle(event, roles = eventRoles(event)) {
  const label = cleanText(event?.label || event?.topic, 'Событие персонажей', 100);
  if (event?.type === 'dialogue' && roles.speaker && roles.listener) return `${roles.speaker} → ${roles.listener}: ${label}`;
  if (roles.actors[0]) return `${roles.actors[0]}: ${label}`;
  return label;
}

function findRelevantContext(primary, currentEvents, memory, roles) {
  const currentIds = new Set((currentEvents || []).map((event) => String(event?.id || '')).filter(Boolean));
  const candidates = [
    ...(currentEvents || []).filter((event) => event !== primary && event?.text),
    ...((memory?.worldEvents || []).filter((event) => event?.text && !currentIds.has(String(event.id || '')))),
  ];
  let best = null;
  let bestScore = -1;
  for (const event of candidates.slice(0, 50)) {
    if (Number(event?.tick || 0) > Number(primary?.tick || 0) && Number(primary?.tick || 0) > 0) continue;
    const haystack = `${event.label || ''} ${event.text || ''} ${(event.actors || []).join(' ')}`.toLocaleLowerCase('ru');
    const actorMatches = roles.actors.filter((actor) => actor && haystack.includes(actor.toLocaleLowerCase('ru'))).length;
    if (roles.actors.length && actorMatches === 0) continue;
    let score = ['medical-incident', 'health-condition', 'pawn-downed', 'mental-state'].includes(event.type) ? 5 : 1;
    score += actorMatches * 8;
    if (event.severity === 'critical') score += 3;
    if (event.type === primary.type) score += 1;
    if (score > bestScore) { best = event; bestScore = score; }
  }
  return best;
}

function findResidentContext(telemetry, name) {
  const normalized = String(name || '').toLocaleLowerCase('ru');
  return (telemetry?.colonistDetails || []).find((pawn) => String(pawn?.name || '').toLocaleLowerCase('ru') === normalized) || null;
}

function residentContextLine(resident, telemetry) {
  if (resident?.conditions?.length) return `${resident.name} всё ещё живёт с последствиями: ${resident.conditions.slice(0, 2).join(', ')}.`;
  if (Number(resident?.food) < 35) return `${resident.name} говорит на пустой желудок, а запасов еды примерно на ${Number(telemetry?.foodDays || 0)} дней.`;
  if (Number(resident?.rest) < 35) return `${resident.name} почти не отдыхал, поэтому слова звучат острее обычного.`;
  if (Number(resident?.mood) < 35) return `${resident.name} сейчас на грани, и обычная болтовня легко становится серьёзной.`;
  if (Number(telemetry?.foodDays) < 4) return `В поселении остаётся еды примерно на ${Number(telemetry?.foodDays || 0)} дня, и это слышно даже в обычных разговорах.`;
  return `Среднее настроение поселения сейчас ${Number(telemetry?.mood || 0)}%, поэтому даже обычный разговор показывает, насколько люди доверяют друг другу.`;
}

function styleReflection(style, resident, telemetry) {
  const needs = residentContextLine(resident, telemetry);
  const options = ({
    'frontier-noir': ['На фронтире последствия поступка обычно говорят громче самого поступка.', 'Здесь мелочей нет: каждая слабость однажды становится чьей-то обязанностью.'],
    'dynasty-drama': ['Теперь близким придётся решить, станет ли это поводом для заботы или новой обиды.', 'Так личное состояние одного человека меняет равновесие всей семьи поселения.'],
    'political-fantasy': ['В поселении даже частная слабость быстро превращается в вопрос доверия и долга.', 'Тот, кто первым протянет руку, получит больше, чем благодарность: он получит верность.'],
    'arctic-horror': ['В тишине такие перемены замечают раньше, чем осмеливаются назвать.', 'Поселение продолжает жить, но теперь в его привычном шуме слышится новая пауза.'],
    'epic-chronicle': ['Летопись запомнит не только случившееся, но и то, кто принял на себя последствия.', 'Именно ответ жителей определит, каким станет следующий день поселения.'],
    'space-opera': ['Для маленькой экспедиции состояние одного человека меняет расчёт всех остальных.', 'Теперь экипажу придётся перестроить не только работу, но и доверие.'],
    'grim-survival': ['Теперь остальным придётся закрыть образовавшуюся брешь и продолжать работу.', 'В выживании сочувствие ценно только тогда, когда превращается в действие.'],
    'absurd-cosmos': ['Поселение, как обычно, сделало вид, что всё под контролем; журнал событий тактично промолчал.', 'Мир снова выдал проблему без инструкции, зато с полной комплектацией последствий.'],
  })[style] || [];
  return stableChoice(`${resident?.name || ''}|${telemetry?.gameTick || ''}|${style}`, options.length ? options : [needs]);
}

function ensureActorNames(text, actors) {
  let result = cleanText(text, 'В игре зафиксировано новое событие.', 900);
  const missing = (actors || []).filter((actor) => !includesText(result, actor));
  if (missing.length) result = `${missing.join(' и ')}: ${result}`;
  return result;
}

function removeNarrationCliches(value) {
  let result = String(value || '');
  for (const phrase of NARRATION_CLICHES) result = result.replace(new RegExp(escapeRegExp(phrase), 'giu'), '');
  return result.replace(/\s+/g, ' ').replace(/^[\s,.;:—-]+/u, '').trim();
}

function includesText(text, value) {
  return String(text || '').toLocaleLowerCase('ru').includes(String(value || '').toLocaleLowerCase('ru'));
}

function includesTopic(text, topic) {
  const words = String(topic || '').toLocaleLowerCase('ru').match(/[а-яёa-z]{4,}/giu) || [];
  return !words.length || words.some((word) => includesText(text, word));
}

function mentionsContext(narration, context, roles) {
  const ignored = new Set([
    ...roles.actors.flatMap((name) => (String(name).toLocaleLowerCase('ru').match(/[а-яёa-z]{3,}/giu) || [])),
    'теперь', 'сейчас', 'который', 'которая', 'поселение', 'помощь', 'момент', 'событие',
  ]);
  const keywords = (`${context?.label || ''} ${context?.text || ''}`.toLocaleLowerCase('ru').match(/[а-яёa-z]{4,}/giu) || [])
    .filter((word) => !ignored.has(word));
  return keywords.length ? keywords.some((word) => includesText(narration, word)) : true;
}

function isRepeatedNarration(narration, recentEvents) {
  const current = narrationWordSet(narration);
  if (current.size < 6) return false;
  for (const event of (recentEvents || []).slice(0, 8)) {
    const previous = narrationWordSet(event?.narration);
    if (previous.size < 6) continue;
    let overlap = 0;
    for (const word of current) if (previous.has(word)) overlap += 1;
    const similarity = overlap / Math.max(1, Math.min(current.size, previous.size));
    if (similarity >= 0.72) return true;
  }
  return false;
}

function narrationWordSet(value) {
  return new Set((String(value || '').toLocaleLowerCase('ru').match(/[а-яёa-z]{4,}/giu) || []).filter((word) => !['который', 'которая', 'поселение', 'поселения', 'сейчас', 'теперь'].includes(word)));
}

function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function trimSentence(value, limit) {
  const text = cleanText(value, '', limit);
  return /[.!?…]$/.test(text) ? text : `${text}.`;
}

function stableChoice(seed, values) {
  return values[Math.abs(hashCode(String(seed || ''))) % values.length];
}

async function requestOpenAIDecision(telemetry, preferences, memory = {}) {
  const styleProfiles = {
    'frontier-noir': 'мрачный фронтир, сухая человечность, короткие кинематографичные фразы, скрытая надежда',
    'dynasty-drama': 'престижная семейная драма, власть, долг, последствия решений, размеренная речь',
    'political-fantasy': 'суровая политическая фэнтези-сага: борьба домов, верность, предательство и цена власти; полностью оригинальные персонажи и реплики',
    'arctic-horror': 'изоляция, тревожная тишина, космический ужас без натуралистичной жестокости',
    'epic-chronicle': 'эпическая хроника, судьба поселения, ясные образы и благородная интонация',
    'space-opera': 'масштабная космическая драма, долг экспедиции, неизвестность и тихое восхищение человеческой стойкостью',
    'grim-survival': 'жёсткая драма выживания, практичный язык, моральные компромиссы и редкие моменты надежды',
    'absurd-cosmos': 'абсурдная научная фантастика, ирония, странность мира, тёплый юмор',
  };
  const allowedIncidents = DIRECTOR_INCIDENTS;
  const allowedWeather = DIRECTOR_WEATHER;
  const referenceHint = preferences.reference
    ? `Пользователь указал референс «${preferences.reference}». Извлеки только общие жанровые признаки; не копируй узнаваемые реплики, персонажей и голос актёра.`
    : 'Используй только заданный оригинальный жанровый профиль.';

  const systemPrompt = [
    'Ты — ИИ-директор событий симулятора колонии. Принимай одно сбалансированное решение из текущего состояния мира.',
    'Сохраняй причинно-следственную связь, чередуй напряжение и передышку, не наказывай игрока серией неизбежных катастроф.',
    'При загрузке сохранения текущий снимок является контекстом, а не новым событием. Никогда не пересказывай старые письма или события как происходящие сейчас.',
    'Если memory.currentGameEvents непуст, рассказывай именно об этих новых событиях. Прошлая хроника нужна только для причин и последствий.',
    'Для health-condition, medical-incident, pawn-downed, mental-state, social-relation и social-shift называй участников и конкретное изменение. Не придумывай виновного в травме: отделяй факт от предположения.',
    'Диалоги, дружба, вражда, любовь, болезнь, лечение, рождение, смерть, работа и личные переломы NPC — не фон. Если такой свежий факт есть, сделай его главным предметом narration и свяжи с жизнью поселения.',
    'Для dialogue неизменяемый источник факта — только запись source=rimworld-playlog из вкладки «Социум». Начинай narration строго с «speaker:». Используй только указанные speaker, listener и topic.',
    'Для thought и life-event обязательно назови самого персонажа и цель действия, если она указана в actors. Не заменяй имена словами «поселенец» или «один из жителей».',
    'Не сочиняй прямую речь, новые действия, мотивы, травмы, отношения или намерения. Разрешена только одна короткая стилистическая связка текущего события с уже зафиксированным прошлым worldEvent, в котором участвует тот же NPC.',
    'Не используй фразы «На краю мира даже короткий эпизод становится частью общей памяти», «ещё одна строка летописи» и другие универсальные концовки. Каждая реплика должна содержать конкретный предмет разговора.',
    preferences.observationOnly ? 'Ты описываешь Norland: incidentDef и weatherDef всегда None, shouldFire всегда false.' : `Разрешённые incidentDef: ${allowedIncidents.join(', ')}. Разрешённые weatherDef: ${allowedWeather.join(', ')}. None означает отсутствие соответствующего действия.`,
    preferences.manualRequest ? `Это отдельный запрос игрока: «${preferences.manualRequest}». Впиши его в причинно-следственную линию текущего мира; не переписывай телеметрию и не выдавай запрос за уже произошедший факт.` : '',
    preferences.requestedIncident !== 'None' ? `Для этого запроса верни incidentDef=${preferences.requestedIncident}.` : '',
    preferences.requestedWeather !== 'None' ? `Для этого запроса верни weatherDef=${preferences.requestedWeather}.` : '',
    'Нарратив должен быть оригинальным, на русском языке, 1–2 коротких предложения. Не имитируй конкретного актёра или живого человека.',
    'rationale — краткое техническое объяснение для панели директора, а narration — текст для озвучки игроку.',
    referenceHint,
  ].join('\n');

  const requestBody = {
    model: preferences.model,
    store: false,
    reasoning: { effort: 'low' },
    input: [
      { role: 'developer', content: [{ type: 'input_text', text: systemPrompt }] },
      {
        role: 'user',
        content: [{
          type: 'input_text',
          text: JSON.stringify({
            telemetry,
            memory,
            direction: {
              tension: preferences.tension,
              mercy: preferences.mercy,
              style: styleProfiles[preferences.style],
            },
          }),
        }],
      },
    ],
    text: {
      verbosity: 'low',
      format: {
        type: 'json_schema',
        name: 'world_director_decision',
        strict: true,
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['eventId', 'title', 'category', 'incidentDef', 'weatherDef', 'severity', 'delaySeconds', 'narration', 'rationale', 'shouldFire', 'points'],
          properties: {
            eventId: { type: 'string' },
            title: { type: 'string' },
            category: { type: 'string', enum: ['relief', 'social', 'mystery', 'threat', 'disaster'] },
            incidentDef: { type: 'string', enum: allowedIncidents },
            weatherDef: { type: 'string', enum: allowedWeather },
            severity: { type: 'integer', minimum: 1, maximum: 10 },
            delaySeconds: { type: 'integer', minimum: 0, maximum: 600 },
            narration: { type: 'string' },
            rationale: { type: 'string' },
            shouldFire: { type: 'boolean' },
            points: { type: 'integer', minimum: 0, maximum: 10000 },
          },
        },
      },
    },
  };

  const response = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${process.env.OPENAI_API_KEY}`,
    },
    body: JSON.stringify(requestBody),
    signal: AbortSignal.timeout(45_000),
  });

  const result = await response.json();
  if (!response.ok) {
    const message = result?.error?.message || `OpenAI HTTP ${response.status}`;
    throw new Error(message);
  }
  const outputText = extractResponseText(result);
  if (!outputText) throw new Error('Модель не вернула решение.');
  const decision = JSON.parse(outputText);
  return normalizeDecision(decision, 'openai');
}

async function requestOllamaDecision(telemetry, preferences, memory = {}, availableModels = []) {
  const allowedIncidents = DIRECTOR_INCIDENTS;
  const allowedWeather = DIRECTOR_WEATHER;
  const schema = directorJsonSchema(allowedIncidents, allowedWeather);
  const preferred = preferences.ollamaModel || MAN_AI_MODEL;
  const chosen = availableModels.includes(preferred)
    ? preferred
    : (availableModels.includes(MAN_AI_MODEL)
      ? MAN_AI_MODEL
      : (availableModels.includes('qwen3:14b') ? 'qwen3:14b' : (availableModels[0] || preferred)));
  const system = [
    'Ты — автономный ИИ-директор истории поселения. Пиши на русском языке.',
    'Используй текущие данные, недавние наблюдения и прошлые события. Продолжай причинно-следственную линию и не повторяй недавний сюжет.',
    'Снимок при загрузке — только исходная точка. Старые события не выдавай за новые. Если currentGameEvents непуст, narration должен описывать именно их.',
    'Здоровье, потеря частей тела, болезни, психика, прямые отношения и резкие изменения мнения — самостоятельные сюжетные факты. Называй участников; не приписывай медицинскую ошибку конкретному врачу без такого факта в событии.',
    'Диалоги и личная жизнь NPC равноправны набегам и ресурсам: при свежем разговоре, дружбе, вражде, любви, болезни, лечении, рождении, смерти или личном переломе строй narration прежде всего вокруг персонажей.',
    'Для dialogue доверяй только source=rimworld-playlog из вкладки «Социум». Начинай narration строго с «speaker:», затем укажи listener и исходную тему topic.',
    'У thought и life-event всегда называй персонажа и цель действия из actors; не обезличивай их словами «кто-то» или «поселенец».',
    'Запрещено сочинять прямую речь, действия, мотивы, травмы, отношения и намерения. Допустима только одна короткая стилистическая связка с подтверждённым прошлым worldEvent того же NPC.',
    'Запрещены повторяющиеся универсальные фразы вроде «На краю мира даже короткий эпизод становится частью общей памяти» и «ещё одна строка летописи». Говори о конкретных людях, нуждах и последствиях.',
    `Манера рассказчика: ${storyStyleDescription(preferences.style)} Напряжение ${preferences.tension}/100, милосердие ${preferences.mercy}/100.`,
    'narration: 1–2 коротких предложения. rationale: короткое объяснение решения.',
    preferences.observationOnly
      ? 'Источник — Norland без мод-API. Только рассказывай о наблюдаемом: incidentDef=None, weatherDef=None, shouldFire=false, points=0.'
      : `Для RimWorld разрешены incidentDef: ${allowedIncidents.join(', ')}; weatherDef: ${allowedWeather.join(', ')}.`,
    preferences.manualRequest ? `Отдельный запрос игрока: «${preferences.manualRequest}». Впиши его в сюжет текущего мира, не меняя входную телеметрию и не называя его уже случившимся до исполнения.` : '',
    preferences.requestedIncident !== 'None' ? `Для этого запроса установи incidentDef=${preferences.requestedIncident}.` : '',
    preferences.requestedWeather !== 'None' ? `Для этого запроса установи weatherDef=${preferences.requestedWeather}.` : '',
    preferences.reference ? `Жанровый ориентир: ${preferences.reference}. Бери только общие признаки и не имитируй конкретного актёра.` : '',
    `Верни JSON точно по схеме: ${JSON.stringify(schema)}`,
  ].filter(Boolean).join('\n');
  const response = await fetch(`${OLLAMA_BASE_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: chosen,
      stream: false,
      think: false,
      format: schema,
      options: { temperature: 0.55, num_ctx: 4096, num_batch: 128, num_predict: 500 },
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: JSON.stringify({ telemetry, direction: preferences, memory }) },
      ],
    }),
    signal: AbortSignal.timeout(120_000),
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || `Ollama HTTP ${response.status}`);
  const content = result?.message?.content || result.response;
  if (!content) throw new Error('локальная модель не вернула решение');
  const parsed = typeof content === 'string' ? JSON.parse(content) : content;
  return normalizeDecision(parsed, `ollama/${chosen}`);
}

function directorJsonSchema(allowedIncidents, allowedWeather = DIRECTOR_WEATHER) {
  return {
    type: 'object', additionalProperties: false,
    required: ['eventId', 'title', 'category', 'incidentDef', 'weatherDef', 'severity', 'delaySeconds', 'narration', 'rationale', 'shouldFire', 'points'],
    properties: {
      eventId: { type: 'string' }, title: { type: 'string' },
      category: { type: 'string', enum: ['relief', 'social', 'mystery', 'threat', 'disaster'] },
      incidentDef: { type: 'string', enum: allowedIncidents }, weatherDef: { type: 'string', enum: allowedWeather }, severity: { type: 'integer', minimum: 1, maximum: 10 },
      delaySeconds: { type: 'integer', minimum: 0, maximum: 600 }, narration: { type: 'string' }, rationale: { type: 'string' },
      shouldFire: { type: 'boolean' }, points: { type: 'integer', minimum: 0, maximum: 10000 },
    },
  };
}

function extractResponseText(result) {
  if (typeof result.output_text === 'string') return result.output_text;
  for (const item of result.output || []) {
    for (const content of item.content || []) {
      if (content.type === 'output_text' && typeof content.text === 'string') return content.text;
    }
  }
  return '';
}

function createFallbackDecision(telemetry, preferences, memory = {}) {
  if (preferences.manualRequest) {
    const incidentDef = DIRECTOR_INCIDENTS.includes(preferences.requestedIncident) ? preferences.requestedIncident : 'None';
    const weatherDef = DIRECTOR_WEATHER.includes(preferences.requestedWeather) ? preferences.requestedWeather : 'None';
    const title = manualEventTitle(incidentDef, weatherDef);
    return normalizeDecision({
      eventId: `manual-${Date.now().toString(36)}`,
      title,
      category: ['RaidEnemy', 'ManhunterPack', 'HeatWave', 'ToxicFallout'].includes(incidentDef) ? 'threat' : (incidentDef === 'TraderCaravanArrival' || incidentDef === 'WandererJoin' ? 'social' : 'mystery'),
      incidentDef,
      weatherDef,
      severity: incidentDef === 'RaidEnemy' ? 7 : (incidentDef === 'ManhunterPack' || incidentDef === 'HeatWave' ? 5 : 3),
      delaySeconds: 0,
      narration: offlineManualNarration(title, telemetry, preferences.style, preferences.manualRequest),
      rationale: 'Запрос игрока согласован с живым снимком колонии и поставлен в очередь игровому мосту; входные показатели не изменялись.',
      shouldFire: incidentDef !== 'None' || weatherDef !== 'None',
      points: incidentDef === 'RaidEnemy' ? Math.round(telemetry.colonists * 110 + telemetry.wealth / 2200) : 0,
    }, 'offline');
  }
  const currentFacts = Array.isArray(memory.currentGameEvents) ? memory.currentGameEvents.filter((item) => item?.text).slice(-3) : [];
  if (currentFacts.length) {
    const primary = currentFacts[currentFacts.length - 1];
    const combined = currentFacts.map((item) => item.text).join(' ');
    const actors = [...new Set(currentFacts.flatMap((item) => item.actors || []))].join(' и ');
    const factNarration = offlineFactNarration(combined, telemetry, preferences.style, actors);
    return normalizeDecision({
      eventId: `fact-${primary.id || Date.now().toString(36)}`,
      title: primary.label || 'Новое событие мира',
      category: ['social-relation', 'social-shift', 'dialogue', 'life-event'].includes(primary.type) ? 'social' : (primary.severity === 'critical' ? 'disaster' : 'mystery'),
      incidentDef: 'None',
      severity: primary.severity === 'critical' ? 8 : (primary.severity === 'warning' ? 5 : 3),
      delaySeconds: 0,
      narration: factNarration,
      rationale: `Зафиксировано новое событие типа ${primary.type || 'event'}; рассказ привязан к текущему игровому факту и не создаёт дополнительный инцидент.`,
      shouldFire: false,
      points: 0,
    }, 'offline');
  }
  const pressure = (100 - telemetry.mood) * 0.32 + telemetry.threats * 8 + telemetry.injuries * 4 + (telemetry.foodDays < 5 ? 22 : 0);
  const desiredThreat = preferences.tension * 0.58 - preferences.mercy * 0.28;
  const seed = hashCode(JSON.stringify(telemetry) + Math.floor(Date.now() / 60000));
  const choice = Math.abs(seed) % 3;
  let template;

  if (pressure > 48 || desiredThreat < 10) {
    template = [
      { title: 'Торговцы у границы', category: 'relief', incidentDef: 'TraderCaravanArrival', severity: 2, points: 0 },
      { title: 'Подарок с орбиты', category: 'relief', incidentDef: 'ResourcePodCrash', severity: 3, points: 0 },
      { title: 'Чужак у костра', category: 'social', incidentDef: 'WandererJoin', severity: 3, points: 0 },
    ][choice];
  } else if (desiredThreat > 38 && telemetry.mood > 48) {
    template = [
      { title: 'Пыль на горизонте', category: 'threat', incidentDef: 'RaidEnemy', severity: 7, points: Math.round(telemetry.colonists * 120 + telemetry.wealth / 1800) },
      { title: 'Вой за периметром', category: 'threat', incidentDef: 'ManhunterPack', severity: 6, points: Math.round(telemetry.colonists * 90) },
      { title: 'Сигнал падения', category: 'mystery', incidentDef: 'RefugeePodCrash', severity: 5, points: 0 },
    ][choice];
  } else {
    template = [
      { title: 'Минута перед ветром', category: 'mystery', incidentDef: 'None', severity: 2, points: 0 },
      { title: 'След в верхних слоях', category: 'mystery', incidentDef: 'ResourcePodCrash', severity: 3, points: 0 },
      { title: 'Гости без знамён', category: 'social', incidentDef: 'TraderCaravanArrival', severity: 3, points: 0 },
    ][choice];
  }

  const narration = offlineNarration(template, telemetry, preferences.style);
  return normalizeDecision({
    ...template,
    eventId: `offline-${Date.now().toString(36)}`,
    delaySeconds: template.category === 'threat' ? 20 : 5,
    narration,
    rationale: `Давление колонии ${Math.round(pressure)}/100; целевое напряжение ${Math.round(desiredThreat)}. Выбран ${template.category === 'threat' ? 'контролируемый вызов' : 'такт восстановления или развития'}.`,
    shouldFire: template.incidentDef !== 'None',
  }, 'offline');
}

function manualEventTitle(incidentDef, weatherDef) {
  return ({
    TraderCaravanArrival: 'Гости на старой дороге', RaidEnemy: 'Чужие знамёна на горизонте', ManhunterPack: 'Звери потеряли страх',
    HeatWave: 'Земля перестала отдавать прохладу', WandererJoin: 'Странник у ворот', ResourcePodCrash: 'Подарок с небес',
  })[incidentDef] || ({ Rain: 'Дождь над поселением', RainyThunderstorm: 'Небо собирает долги', DryThunderstorm: 'Сухая буря' })[weatherDef] || 'Новый поворот';
}

function offlineManualNarration(title, telemetry, style, request) {
  const colony = telemetry.colonyName || 'поселением';
  if (style === 'political-fantasy') return `В ${colony} даже погода и случайные гости становятся частью борьбы за влияние. ${title} — новый ход мира, и цену его определят те, кто первым поймёт последствия.`;
  if (style === 'dynasty-drama') return `Слухи о ${colony} уже живут собственной жизнью. ${title} приходит не случайно: прошлые решения поселения наконец нашли дорогу обратно.`;
  if (style === 'grim-survival') return `${title}. В ${colony} это не отвлечённая история, а новая задача, которую придётся встретить с тем, что есть под рукой.`;
  return `История ${colony} дошла дальше его стен. ${title} становится продолжением уже принятых решений, а не случайной строкой журнала.`;
}

function offlineFactNarration(fact, telemetry, style, actors) {
  const subject = actors ? `История ${actors} стала частью общей летописи. ` : '';
  const frames = {
    'political-fantasy': `В ${telemetry.colonyName} даже плоть, страх и привязанность имеют политический вес. ${fact} ${subject}Теперь прежние клятвы будут звучать иначе.`,
    'dynasty-drama': `В ${telemetry.colonyName} случилось то, что изменит отношения между людьми. ${fact} ${subject}Последствия этого дня ещё вернутся к ним.`,
    'arctic-horror': `Тишина ${telemetry.colonyName} запомнила новый звук. ${fact} ${subject}Никто не знает, что придёт следом.`,
    'grim-survival': `${fact} ${subject}В ${telemetry.colonyName} это не легенда, а новый факт, с которым придётся жить.`,
  };
  return frames[style] || `${fact} ${subject}Так ${telemetry.colonyName} получила ещё одну живую строку своей истории.`;
}

function offlineNarration(event, telemetry, style) {
  const colony = telemetry.colonyName;
  const lines = {
    'frontier-noir': `Над ${colony} снова сгущается пыль, и горизонт хранит свои намерения. ${event.title} — ещё одна строка в счёте, который фронтир предъявит позже.`,
    'dynasty-drama': `В ${colony} каждое решение оставляет наследство. ${event.title}: испытание не только запасов, но и того, кому здесь доверяют будущее.`,
    'political-fantasy': `В ${colony} власть держится не на стенах, а на обещаниях. ${event.title} покажет, чья верность переживёт эту ночь и кто заплатит за новый порядок.`,
    'arctic-horror': `Тишина вокруг ${colony} стала слишком ровной. Когда пришёл знак — «${event.title}» — никто уже не помнил, кто первым перестал улыбаться.`,
    'epic-chronicle': `Летопись ${colony} открывает новую страницу. ${event.title} станет мерой стойкости тех, кто назвал эту землю домом.`,
    'space-opera': `Над ${colony} звёзды выглядят безучастными, но люди внизу всё ещё выбирают свой путь. ${event.title} изменит курс этой маленькой экспедиции.`,
    'grim-survival': `В ${colony} никто не ждёт справедливости от мира. ${event.title} — новая задача: пережить её, запомнить цену и двигаться дальше.`,
    'absurd-cosmos': `Вселенная сверилась с расписанием ${colony} и, разумеется, внесла правки без предупреждения. Пункт дня: ${event.title}.`,
  };
  return lines[style] || lines['frontier-noir'];
}

function normalizeDecision(value, provider) {
  const incidentDef = DIRECTOR_INCIDENTS.includes(value.incidentDef) ? value.incidentDef : 'None';
  const weatherDef = DIRECTOR_WEATHER.includes(value.weatherDef) ? value.weatherDef : 'None';
  return {
    eventId: cleanText(value.eventId, `event-${Date.now().toString(36)}`, 100),
    title: cleanText(value.title, 'Безымянное событие', 120),
    category: ['relief', 'social', 'mystery', 'threat', 'disaster'].includes(value.category) ? value.category : 'mystery',
    incidentDef,
    weatherDef,
    severity: clampNumber(value.severity, 1, 10, 3),
    delaySeconds: clampNumber(value.delaySeconds, 0, 600, 0),
    narration: cleanText(value.narration, 'Мир задержал дыхание.', 1200),
    rationale: cleanText(value.rationale, 'Решение принято по текущему состоянию мира.', 600),
    shouldFire: Boolean(value.shouldFire) && (incidentDef !== 'None' || weatherDef !== 'None'),
    points: clampNumber(value.points, 0, 10000, 0),
    provider,
    createdAt: new Date().toISOString(),
  };
}

async function rememberDecision(decision, telemetry, source, projectId) {
  runtime.telemetry = telemetry;
  runtime.history.unshift({ ...decision, source });
  runtime.history = runtime.history.slice(0, 100);
  await projectStore.recordDecision(decision, telemetry, source, projectId);
}

function normalizeBridgeUrl(value) {
  const fallback = `http://${HOST}:${PORT}`;
  try {
    const url = new URL(String(value || fallback));
    if (!['http:', 'https:'].includes(url.protocol)) return fallback;
    return url.origin;
  } catch {
    return fallback;
  }
}

async function installRimWorldMod(inputPath, bridgeUrl) {
  const resolvedInput = path.resolve(inputPath.replace(/^"|"$/g, ''));
  let modsRoot;
  const baseName = path.basename(resolvedInput).toLowerCase();
  if (baseName === 'mods') modsRoot = resolvedInput;
  else if (await exists(path.join(resolvedInput, 'Mods'))) modsRoot = path.join(resolvedInput, 'Mods');
  else modsRoot = path.join(resolvedInput, 'Mods');

  const modRoot = path.join(modsRoot, 'WorldDirectorBridge');
  const managedDir = await findManagedDirectory(resolvedInput);
  await fsp.mkdir(path.join(modRoot, 'About'), { recursive: true });
  await fsp.mkdir(path.join(modRoot, 'Source'), { recursive: true });
  await fsp.mkdir(path.join(modRoot, 'Assemblies'), { recursive: true });

  const packageId = 'mythos.worlddirector.bridge';
  await Promise.all([
    fsp.writeFile(path.join(modRoot, 'About', 'About.xml'), rimWorldAboutXml(packageId), 'utf8'),
    fsp.writeFile(path.join(modRoot, 'Source', 'WorldDirectorBridge.cs'), rimWorldBridgeSource(bridgeUrl), 'utf8'),
    fsp.writeFile(path.join(modRoot, 'Source', 'WorldDirectorBridge.csproj'), rimWorldProjectFile(managedDir), 'utf8'),
    fsp.writeFile(path.join(modRoot, 'bridge.json'), JSON.stringify({ bridgeUrl, protocol: 1, installedAt: new Date().toISOString() }, null, 2), 'utf8'),
    fsp.writeFile(path.join(modRoot, 'README.txt'), rimWorldModReadme(bridgeUrl), 'utf8'),
  ]);

  let build = { attempted: false, success: false, message: 'Исходник мода создан. Для DLL нужен компилятор C# и корректная папка RimWorld.' };
  const compiler = await findCompiler();
  if (managedDir && compiler?.kind === 'dotnet') {
    build = await buildRimWorldModWithDotnet(modRoot);
  } else if (managedDir && compiler?.kind === 'csc') {
    build = await buildRimWorldModWithCsc(modRoot, managedDir, compiler.command);
  } else if (!managedDir) {
    build.message = 'Мод создан, но папка RimWorldWin64_Data/Managed не найдена. Укажите корень установленной игры для автоматической сборки DLL.';
  } else {
    build.message = 'Мод создан, но компилятор C# не найден. Установите .NET SDK или соберите проект на другом компьютере.';
  }

  return {
    ok: true,
    game: 'RimWorld',
    modPath: modRoot,
    bridgeUrl,
    build,
    activated: false,
    nextStep: build.success
      ? 'Включите World Director Bridge в меню Mods игры и запустите сохранение.'
      : 'Установите .NET SDK или соберите Source/WorldDirectorBridge.csproj, затем включите мод в игре.',
  };
}

async function findManagedDirectory(gamePath) {
  const candidates = [
    path.join(gamePath, 'RimWorldWin64_Data', 'Managed'),
    path.join(path.dirname(gamePath), 'RimWorldWin64_Data', 'Managed'),
    path.join(gamePath, '..', 'RimWorldWin64_Data', 'Managed'),
  ];
  for (const candidate of candidates) {
    if (await exists(path.join(candidate, 'Assembly-CSharp.dll'))) return path.resolve(candidate);
  }
  return '';
}

async function commandExists(command) {
  return new Promise((resolve) => {
    const child = spawn(command, ['--version'], { windowsHide: true });
    child.on('error', () => resolve(false));
    child.on('exit', (code) => resolve(code === 0));
  });
}

async function findCompiler() {
  if (await commandExists('dotnet')) return { kind: 'dotnet', command: 'dotnet' };
  const windowsRoot = process.env.SystemRoot || 'C:\\Windows';
  const candidates = [
    path.join(windowsRoot, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    path.join(windowsRoot, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
  ];
  for (const candidate of candidates) {
    if (await exists(candidate)) return { kind: 'csc', command: candidate };
  }
  return null;
}

async function buildRimWorldModWithDotnet(modRoot) {
  return new Promise((resolve) => {
    const project = path.join(modRoot, 'Source', 'WorldDirectorBridge.csproj');
    const child = spawn('dotnet', ['build', project, '-c', 'Release', '--nologo'], {
      cwd: path.join(modRoot, 'Source'),
      windowsHide: true,
    });
    let output = '';
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    child.on('error', (error) => resolve({ attempted: true, success: false, message: error.message }));
    child.on('exit', async (code) => {
      const dllSource = path.join(modRoot, 'Source', 'bin', 'Release', 'net472', 'WorldDirectorBridge.dll');
      if (code === 0 && await exists(dllSource)) {
        await fsp.copyFile(dllSource, path.join(modRoot, 'Assemblies', 'WorldDirectorBridge.dll'));
        return resolve({ attempted: true, success: true, message: 'DLL моста собрана и установлена.' });
      }
      const tail = output.trim().split(/\r?\n/).slice(-4).join(' ');
      resolve({ attempted: true, success: false, message: tail || `dotnet завершился с кодом ${code}` });
    });
  });
}

async function buildRimWorldModWithCsc(modRoot, managedDir, compilerPath) {
  return new Promise((resolve) => {
    const source = path.join(modRoot, 'Source', 'WorldDirectorBridge.cs');
    const output = path.join(modRoot, 'Assemblies', 'WorldDirectorBridge.dll');
    const references = [
      path.join(managedDir, 'Assembly-CSharp.dll'),
      path.join(managedDir, 'UnityEngine.CoreModule.dll'),
      path.join(managedDir, 'UnityEngine.dll'),
    ].filter((candidate) => fs.existsSync(candidate));
    const args = ['/target:library', '/nologo', '/optimize+', `/out:${output}`, ...references.map((reference) => `/reference:${reference}`), source];
    const child = spawn(compilerPath, args, { cwd: path.join(modRoot, 'Source'), windowsHide: true });
    let compilerOutput = '';
    child.stdout.on('data', (chunk) => { compilerOutput += chunk.toString(); });
    child.stderr.on('data', (chunk) => { compilerOutput += chunk.toString(); });
    child.on('error', (error) => resolve({ attempted: true, success: false, message: error.message }));
    child.on('exit', (code) => {
      if (code === 0 && fs.existsSync(output)) {
        return resolve({ attempted: true, success: true, message: 'DLL моста собрана системным компилятором C# и установлена.' });
      }
      const tail = compilerOutput.trim().split(/\r?\n/).slice(-4).join(' ');
      resolve({ attempted: true, success: false, message: tail || `Компилятор C# завершился с кодом ${code}` });
    });
  });
}

function rimWorldAboutXml(packageId) {
  return `<?xml version="1.0" encoding="utf-8"?>
<ModMetaData>
  <name>World Director Bridge</name>
  <author>MAN.GAMES</author>
  <packageId>${packageId}</packageId>
  <supportedVersions>
    <li>1.4</li>
    <li>1.5</li>
    <li>1.6</li>
  </supportedVersions>
  <description>Локальный мост телеметрии и событий для приложения MAN.GAMES / ЯДРО МИРА.</description>
</ModMetaData>`;
}

function rimWorldProjectFile(managedDir) {
  const m = escapeXml(managedDir || 'C:\\Program Files (x86)\\Steam\\steamapps\\common\\RimWorld\\RimWorldWin64_Data\\Managed');
  return `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net472</TargetFramework>
    <LangVersion>latest</LangVersion>
    <AssemblyName>WorldDirectorBridge</AssemblyName>
    <RootNamespace>WorldDirectorBridge</RootNamespace>
  </PropertyGroup>
  <ItemGroup>
    <Reference Include="Assembly-CSharp"><HintPath>${m}\\Assembly-CSharp.dll</HintPath><Private>false</Private></Reference>
    <Reference Include="UnityEngine.CoreModule"><HintPath>${m}\\UnityEngine.CoreModule.dll</HintPath><Private>false</Private></Reference>
  </ItemGroup>
</Project>`;
}

function rimWorldBridgeSource(bridgeUrl) {
  const safeUrl = bridgeUrl.replace(/"/g, '');
  return `using System;
using System.IO;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using RimWorld;
using Verse;

namespace WorldDirectorBridge
{
    public sealed class WorldDirectorGameComponent : GameComponent
    {
        private const int IntervalTicks = 1800;
        private static int requestInFlight;
        private int lastTick;

        public WorldDirectorGameComponent(Game game) { }

        public override void GameComponentTick()
        {
            if (Find.TickManager.TicksGame - lastTick < IntervalTicks || Interlocked.CompareExchange(ref requestInFlight, 1, 0) != 0) return;
            lastTick = Find.TickManager.TicksGame;
            string snapshot = BuildSnapshot();
            ThreadPool.QueueUserWorkItem(_ => SendSnapshot(snapshot));
        }

        private static string BuildSnapshot()
        {
            Map map = Find.CurrentMap;
            int colonists = map == null ? 0 : map.mapPawns.FreeColonistsCount;
            float mood = 55f;
            int moodCount = 0;
            int injuries = 0;
            if (map != null)
            {
                foreach (Pawn pawn in map.mapPawns.FreeColonists)
                {
                    if (pawn.needs != null && pawn.needs.mood != null) { mood += pawn.needs.mood.CurLevelPercentage * 100f; moodCount++; }
                    if (pawn.health != null && pawn.health.hediffSet.BleedRateTotal > 0f) injuries++;
                }
            }
            if (moodCount > 0) mood = (mood - 55f) / moodCount;
            float wealth = map == null ? 0f : map.wealthWatcher.WealthTotal;
            string colony = Faction.OfPlayer == null ? "Колония" : Faction.OfPlayer.Name;
            return "{\\\"game\\\":\\\"RimWorld\\\",\\\"telemetry\\\":{" +
                "\\\"colonyName\\\":\\\"" + JsonEscape(colony) + "\\\"," +
                "\\\"colonists\\\":" + colonists + "," +
                "\\\"mood\\\":" + Math.Round(mood) + "," +
                "\\\"wealth\\\":" + Math.Round(wealth) + "," +
                "\\\"foodDays\\\":7," +
                "\\\"injuries\\\":" + injuries + "," +
                "\\\"threats\\\":0," +
                "\\\"season\\\":\\\"" + GenLocalDate.Season(map).LabelCap + "\\\"," +
                "\\\"storytellerPressure\\\":50}}";
        }

        private static void SendSnapshot(string json)
        {
            try
            {
                byte[] bytes = Encoding.UTF8.GetBytes(json);
                HttpWebRequest request = (HttpWebRequest)WebRequest.Create("${safeUrl}/api/game/telemetry");
                request.Method = "POST";
                request.ContentType = "application/json";
                request.Timeout = 25000;
                request.ContentLength = bytes.Length;
                using (Stream stream = request.GetRequestStream()) stream.Write(bytes, 0, bytes.Length);
                string body;
                using (WebResponse response = request.GetResponse())
                using (StreamReader reader = new StreamReader(response.GetResponseStream())) body = reader.ReadToEnd();
                ExecuteDecision(body);
            }
            catch (Exception error) { Log.Warning("[World Director] Ядро недоступно: " + error.Message); }
            finally { Interlocked.Exchange(ref requestInFlight, 0); }
        }

        private static void ExecuteDecision(string body)
        {
            string title = ReadJsonString(body, "title");
            string narration = ReadJsonString(body, "narration");
            string incidentName = ReadJsonString(body, "incidentDef");
            bool shouldFire = Regex.IsMatch(body, "\\\"shouldFire\\\"\\\\s*:\\\\s*true", RegexOptions.IgnoreCase);
            int points = ReadJsonInt(body, "points");
            LongEventHandler.ExecuteWhenFinished(() =>
            {
                if (!string.IsNullOrEmpty(narration)) Messages.Message(narration, MessageTypeDefOf.NeutralEvent, false);
                if (!shouldFire || incidentName == "None" || Find.CurrentMap == null) return;
                IncidentDef incident = DefDatabase<IncidentDef>.GetNamedSilentFail(incidentName);
                if (incident == null) { Log.Warning("[World Director] Неизвестный IncidentDef: " + incidentName); return; }
                IncidentParms parms = StorytellerUtility.DefaultParmsNow(incident.category, Find.CurrentMap);
                if (points > 0) parms.points = points;
                if (!incident.Worker.TryExecute(parms)) Log.Warning("[World Director] Инцидент не удалось запустить: " + title);
            });
        }

        private static string ReadJsonString(string json, string key)
        {
            Match match = Regex.Match(json, "\\\"" + Regex.Escape(key) + "\\\"\\\\s*:\\\\s*\\\"((?:\\\\\\\\.|[^\\\"\\\\\\\\])*)\\\"");
            return match.Success ? Regex.Unescape(match.Groups[1].Value) : "";
        }

        private static int ReadJsonInt(string json, string key)
        {
            Match match = Regex.Match(json, "\\\"" + Regex.Escape(key) + "\\\"\\\\s*:\\\\s*(\\\\d+)");
            int value; return match.Success && int.TryParse(match.Groups[1].Value, out value) ? value : 0;
        }

        private static string JsonEscape(string value) { return (value ?? "").Replace("\\\\", "\\\\\\\\").Replace("\\\"", "\\\\\\\"").Replace("\\r", "\\\\r").Replace("\\n", "\\\\n").Replace("\\t", "\\\\t"); }
    }
}`;
}

function rimWorldModReadme(bridgeUrl) {
  return `WORLD DIRECTOR BRIDGE\r\n\r\nЯдро: ${bridgeUrl}\r\n\r\n1. Убедитесь, что MAN.GAMES / ЯДРО МИРА запущено.\r\n2. Если Assemblies/WorldDirectorBridge.dll отсутствует, соберите Source/WorldDirectorBridge.csproj командой dotnet build -c Release.\r\n3. Скопируйте полученную DLL в Assemblies (установщик делает это автоматически при наличии .NET SDK).\r\n4. Включите мод World Director Bridge в меню Mods.\r\n5. Загрузите сохранение. Телеметрия отправляется только на указанный локальный адрес.\r\n`;
}

function cleanText(value, fallback, maxLength) {
  const text = typeof value === 'string' ? value.trim() : '';
  return (text || fallback).slice(0, maxLength);
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.round(Math.min(max, Math.max(min, number)));
}

function hashCode(value) {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) hash = ((hash << 5) - hash) + value.charCodeAt(i) | 0;
  return hash;
}

function escapeXml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

async function exists(filePath) {
  try { await fsp.access(filePath); return true; } catch { return false; }
}

module.exports = { server, projectStore, voiceManager, norlandAdapter };
