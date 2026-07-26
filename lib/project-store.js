'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const DEFAULT_TELEMETRY = {
  colonyName: '',
  colonists: null,
  mood: null,
  wealth: null,
  foodDays: null,
  injuries: null,
  threats: null,
  season: '',
  storytellerPressure: null,
  temperature: null,
  prisoners: null,
  animals: null,
  downed: null,
  mentalBreakRisks: null,
  mapName: '',
  biome: '',
  gameTick: 0,
  colonistDetails: [],
  recentGameEvents: [],
};

const DEFAULT_SETTINGS = {
  autoDirector: true,
  autoNarrate: true,
  cooldownSeconds: 120,
  voiceEngine: 'silero',
  voiceModel: 'v5_5_ru',
  voice: 'kseniya',
  voiceStyle: 'frontier-noir',
  voiceTemperament: 'neutral',
  speechRate: 0.9,
  speechPitch: 0.85,
  realtimeVoice: true,
  directorStyle: 'frontier-noir',
  directorTension: 58,
  directorMercy: 42,
  aiProvider: 'auto',
  ollamaModel: 'man-ai:latest',
  openaiModel: 'gpt-5.6-sol',
  periodicDirection: true,
  performanceProfile: 'balanced-v2',
  voicePerformanceProfile: 'realtime-silero-v2',
  interfaceLanguage: 'ru',
  deleteTransientAudio: true,
};

class ProjectStore {
  constructor(options = {}) {
    this.root = path.resolve(options.root || process.env.MYTHOS_DATA_DIR || path.join(__dirname, '..', '.runtime'));
    this.projectsRoot = path.join(this.root, 'Memory', 'Settlements');
    this.audioRoot = path.resolve(process.env.MYTHOS_AUDIO_TEMP_DIR || path.join(os.tmpdir(), 'MYTHOS Story Director', 'audio'));
    this.registryPath = path.join(this.projectsRoot, 'projects.json');
    this.registry = { activeProjectId: '', projects: [] };
    this.initialized = false;
    this.projectWriteLocks = new Map();
  }

  async init() {
    if (this.initialized) return this.snapshot();
    await fsp.mkdir(this.projectsRoot, { recursive: true });
    this.registry = await readJson(this.registryPath, { activeProjectId: '', projects: [] });
    if (!Array.isArray(this.registry.projects)) this.registry.projects = [];
    if (!this.registry.projects.length) {
      const project = await this.create('Ожидание игрового мира');
      this.registry.activeProjectId = project.id;
    }
    if (!this.registry.projects.some((project) => project.id === this.registry.activeProjectId)) {
      this.registry.activeProjectId = this.registry.projects[0].id;
    }
    await this.saveRegistry();
    this.initialized = true;
    return this.snapshot();
  }

  snapshot() {
    return {
      root: this.root,
      activeProjectId: this.registry.activeProjectId,
      projects: this.registry.projects.map((project) => ({ ...project })),
    };
  }

  async create(name, options = {}) {
    const title = cleanText(name, 'Новое поселение', 80);
    const id = `${slugify(title)}-${crypto.randomBytes(3).toString('hex')}`;
    const createdAt = new Date().toISOString();
    const directory = this.projectDirectory(id);
    const project = {
      id, name: title, createdAt, updatedAt: createdAt, eventCount: 0,
      bindingKey: options.bindingKey || '',
      game: options.game || '',
      saveLabel: options.saveLabel || '',
    };
    await fsp.mkdir(directory, { recursive: true });
    await Promise.all([
      writeJson(path.join(directory, 'project.json'), { ...project, settings: DEFAULT_SETTINGS }),
      writeJson(path.join(directory, 'state.json'), { telemetry: { ...DEFAULT_TELEMETRY, colonyName: title }, telemetryTrend: [], lastTelemetryAt: null, lastDecisionAt: null }),
      fsp.writeFile(path.join(directory, 'events.jsonl'), '', { encoding: 'utf8', flag: 'a' }),
      fsp.writeFile(path.join(directory, 'game-events.jsonl'), '', { encoding: 'utf8', flag: 'a' }),
      fsp.writeFile(path.join(directory, 'observations.jsonl'), '', { encoding: 'utf8', flag: 'a' }),
      fsp.writeFile(path.join(directory, 'chronicle.md'), `# Хроника поселения «${title}»\n\nЭтот файл ведёт MAN.GAMES / ЯДРО МИРА. Каждое принятое директором решение становится частью памяти мира.\n\n`, { encoding: 'utf8', flag: 'a' }),
    ]);
    this.registry.projects.unshift(project);
    this.registry.activeProjectId = id;
    await this.saveRegistry();
    return this.get(id);
  }

  async select(id) {
    const project = this.registry.projects.find((item) => item.id === id);
    if (!project) throw httpError(404, 'Проект поселения не найден.');
    this.registry.activeProjectId = id;
    await this.saveRegistry();
    return this.get(id);
  }

  async resolveForSave(game, saveId, displayName) {
    const normalizedGame = cleanText(game, 'Game', 60);
    const normalizedSave = cleanText(saveId, '', 500);
    if (!normalizedSave) return this.get();
    const digest = crypto.createHash('sha256').update(`${normalizedGame.toLowerCase()}|${normalizedSave}`).digest('hex').slice(0, 24);
    const bindingKey = `${normalizedGame.toLowerCase()}:${digest}`;
    const existing = this.registry.projects.find((project) => project.bindingKey === bindingKey);
    if (existing) {
      const pendingWrite = this.projectWriteLocks.get(existing.id);
      if (pendingWrite) await pendingWrite.catch(() => {});
      if (this.registry.activeProjectId !== existing.id) {
        this.registry.activeProjectId = existing.id;
        await this.saveRegistry();
      }
      return this.get(existing.id);
    }
    return this.create(cleanText(displayName, `${normalizedGame}: новый мир`, 80), {
      bindingKey,
      game: normalizedGame,
      saveLabel: normalizedSave.slice(0, 160),
    });
  }

  async get(id = this.registry.activeProjectId) {
    const summary = this.registry.projects.find((item) => item.id === id);
    if (!summary) throw httpError(404, 'Проект поселения не найден.');
    const directory = this.projectDirectory(id);
    const metadata = await readJson(path.join(directory, 'project.json'), { ...summary, settings: DEFAULT_SETTINGS });
    const state = await readJson(path.join(directory, 'state.json'), { telemetry: DEFAULT_TELEMETRY });
    const settings = { ...DEFAULT_SETTINGS, ...(metadata.settings || {}) };
    if (['qwen3:4b', 'qwen3:14b', 'gemma4:e4b'].includes(settings.ollamaModel)) settings.ollamaModel = 'man-ai:latest';
    if (!metadata.settings?.voicePerformanceProfile && settings.voiceEngine === 'cosyvoice' && settings.realtimeVoice !== false) {
      settings.voiceEngine = 'piper';
      settings.voiceModel = 'piper-onnx';
      settings.voice = 'ru_RU-dmitri-medium.onnx';
    }
    const usesLegacyDefaultVoice = metadata.settings?.voicePerformanceProfile === 'realtime-piper-v1'
      && settings.voiceEngine === 'piper'
      && settings.voiceModel === 'piper-onnx'
      && settings.voice === 'ru_RU-dmitri-medium.onnx';
    if (usesLegacyDefaultVoice) {
      settings.voiceEngine = 'silero';
      settings.voiceModel = 'v5_5_ru';
      settings.voice = 'kseniya';
      settings.voicePerformanceProfile = 'realtime-silero-v2';
    }
    return {
      ...summary,
      ...metadata,
      settings,
      state,
      directory,
      chroniclePath: path.join(directory, 'chronicle.md'),
    };
  }

  async list() {
    const active = await this.get();
    return { ...this.snapshot(), active };
  }

  async updateSettings(settings, id = this.registry.activeProjectId) {
    const project = await this.get(id);
    const next = {
      ...project.settings,
      ...sanitizeSettings(settings),
    };
    const metadata = {
      id: project.id,
      name: project.name,
      createdAt: project.createdAt,
      updatedAt: new Date().toISOString(),
      eventCount: project.eventCount || 0,
      bindingKey: project.bindingKey || '',
      game: project.game || '',
      saveLabel: project.saveLabel || '',
      settings: next,
    };
    await writeJson(path.join(project.directory, 'project.json'), metadata);
    await this.touchSummary(id, { updatedAt: metadata.updatedAt });
    return this.get(id);
  }

  async rename(name, id = this.registry.activeProjectId) {
    const project = await this.get(id);
    const title = cleanText(name, project.name, 80);
    const metadata = await readJson(path.join(project.directory, 'project.json'), project);
    metadata.name = title;
    metadata.updatedAt = new Date().toISOString();
    await writeJson(path.join(project.directory, 'project.json'), metadata);
    await this.touchSummary(id, { name: title, updatedAt: metadata.updatedAt });
    return this.get(id);
  }

  async recordTelemetry(telemetry, id = this.registry.activeProjectId, live = {}) {
    return this.withProjectWriteLock(id, () => this.recordTelemetryUnlocked(telemetry, id, live));
  }

  async recordTelemetryUnlocked(telemetry, id, live) {
    const project = await this.get(id);
    const previous = project.state || {};
    const now = new Date().toISOString();
    const telemetryTrend = appendTelemetryTrend(previous.telemetryTrend, telemetry, now);
    const state = {
      ...previous,
      telemetry,
      previousTelemetry: previous.telemetry || null,
      telemetryTrend,
      lastTelemetryAt: now,
      live: {
        ...(previous.live || {}),
        sessionId: String(live.sessionId || previous.live?.sessionId || '').slice(0, 100),
        phase: String(live.phase || 'live').slice(0, 30),
        gameTick: Number(live.gameTick || telemetry.gameTick || 0),
        game: String(live.game || previous.live?.game || '').slice(0, 80),
        baselineAt: live.phase === 'baseline' ? new Date().toISOString() : (previous.live?.baselineAt || null),
        connected: true,
      },
    };
    await writeJson(path.join(project.directory, 'state.json'), state);
    await this.touchSummary(id, { updatedAt: state.lastTelemetryAt });
    return state;
  }

  async shouldDirect(telemetry, id = this.registry.activeProjectId, options = {}) {
    const project = await this.get(id);
    if (!project.settings.autoDirector) return { should: false, reason: 'disabled' };
    if (options.baseline) return { should: false, reason: 'baseline-established' };
    const rawLastDecisionAt = project.state?.lastDecisionAt;
    const parsedLastDecisionAt = rawLastDecisionAt ? Date.parse(rawLastDecisionAt) : 0;
    const lastAt = Number.isFinite(parsedLastDecisionAt) ? parsedLastDecisionAt : 0;
    const elapsed = Math.max(0, (Date.now() - lastAt) / 1000);
    const cooldown = Math.max(30, Number(project.settings.cooldownSeconds || 120));
    const freshEvents = Array.isArray(options.events) ? options.events.filter((item) => item && item.text) : [];
    if (freshEvents.length && (!lastAt || elapsed >= 3)) return { should: true, reason: 'new-game-event' };
    const previous = project.state?.telemetry || {};
    const significant = Number(telemetry.threats) > Number(previous.threats || 0)
      || Number(telemetry.injuries) > Number(previous.injuries || 0)
      || Math.abs(Number(telemetry.colonists) - Number(previous.colonists || 0)) > 0
      || Math.abs(Number(telemetry.mood) - Number(previous.mood || 0)) >= 12
      || (Number(previous.foodDays || 99) >= 4 && Number(telemetry.foodDays) < 4);
    if (!lastAt) return significant ? { should: true, reason: 'first-significant-change' } : { should: false, reason: 'observing-current-state' };
    if (significant && elapsed >= 20) return { should: true, reason: 'significant-change' };
    const periodic = project.settings.periodicDirection !== false;
    return { should: periodic && elapsed >= cooldown, reason: periodic && elapsed >= cooldown ? 'current-state-pacing' : 'cooldown' };
  }

  async recordDecision(decision, telemetry, source, id = this.registry.activeProjectId) {
    return this.withProjectWriteLock(id, () => this.recordDecisionUnlocked(decision, telemetry, source, id));
  }

  async recordDecisionUnlocked(decision, telemetry, source, id) {
    const project = await this.get(id);
    const entry = { ...decision, telemetry, source, projectId: id };
    await fsp.appendFile(path.join(project.directory, 'events.jsonl'), `${JSON.stringify(entry)}\n`, 'utf8');
    const timestamp = new Date(decision.createdAt || Date.now()).toLocaleString('ru-RU');
    const incident = decision.shouldFire ? `${decision.incidentDef}, сложность ${decision.severity}/10` : 'повествовательный такт';
    const paragraph = `## ${timestamp} — ${decision.title}\n\n${decision.narration}\n\n- Решение: ${incident}\n- Основание: ${decision.rationale}\n- Состояние: ${telemetry.colonists} поселенцев, настроение ${telemetry.mood}%, богатство ${telemetry.wealth}, угроз ${telemetry.threats}.\n- Источник: ${decision.provider}.\n\n`;
    await fsp.appendFile(path.join(project.directory, 'chronicle.md'), paragraph, 'utf8');
    const state = await readJson(path.join(project.directory, 'state.json'), {});
    state.telemetry = telemetry;
    state.lastDecisionAt = decision.createdAt || new Date().toISOString();
    state.lastDecision = decision;
    await writeJson(path.join(project.directory, 'state.json'), state);
    const eventCount = Number(project.eventCount || 0) + 1;
    await this.touchSummary(id, { eventCount, updatedAt: state.lastDecisionAt });
    const metadata = await readJson(path.join(project.directory, 'project.json'), project);
    metadata.eventCount = eventCount;
    metadata.updatedAt = state.lastDecisionAt;
    await writeJson(path.join(project.directory, 'project.json'), metadata);
    return entry;
  }

  async withProjectWriteLock(id, operation) {
    const previous = this.projectWriteLocks.get(id) || Promise.resolve();
    const current = previous.catch(() => {}).then(operation);
    this.projectWriteLocks.set(id, current);
    try {
      return await current;
    } finally {
      if (this.projectWriteLocks.get(id) === current) this.projectWriteLocks.delete(id);
    }
  }

  async recordObservations(observations, game = 'Norland', id = this.registry.activeProjectId) {
    const project = await this.get(id);
    const normalized = (Array.isArray(observations) ? observations : []).slice(-50).map((item) => ({
      type: String(item.type || 'world-state').slice(0, 40),
      text: String(item.text || '').trim().slice(0, 500),
      source: String(item.source || 'log').slice(0, 100),
      at: item.at || new Date().toISOString(),
      actors: (Array.isArray(item.actors) ? item.actors : []).slice(0, 8).map((actor) => String(actor || '').trim().slice(0, 80)).filter(Boolean),
      saveId: String(item.saveId || '').slice(0, 500),
      worldName: String(item.worldName || '').slice(0, 100),
      game,
    })).filter((item) => item.text);
    if (!normalized.length) return [];
    await fsp.appendFile(path.join(project.directory, 'observations.jsonl'), `${normalized.map((item) => JSON.stringify(item)).join('\n')}\n`, 'utf8');
    const lines = normalized.map((item) => `- **${item.type}:** ${item.text}`).join('\n');
    await fsp.appendFile(path.join(project.directory, 'chronicle.md'), `## ${new Date().toLocaleString('ru-RU')} — наблюдения ${game}\n\n${lines}\n\n`, 'utf8');
    await this.touchSummary(id, { updatedAt: new Date().toISOString() });
    return normalized;
  }

  async recordGameEvents(events, game = 'RimWorld', id = this.registry.activeProjectId) {
    const project = await this.get(id);
    const incoming = Array.isArray(events) ? events.filter((item) => item && item.text) : [];
    if (!incoming.length) return [];
    const recent = await this.recentGameEvents(400, id);
    const knownIds = new Set(recent.map((item) => item.id).filter(Boolean));
    const at = new Date().toISOString();
    const fresh = incoming.filter((item) => !knownIds.has(item.id)).map((item) => ({
      ...item,
      game: String(game || 'Game').slice(0, 80),
      at: item.at || at,
      projectId: project.id,
    }));
    if (!fresh.length) return [];
    await fsp.appendFile(path.join(project.directory, 'game-events.jsonl'), `${fresh.map((item) => JSON.stringify(item)).join('\n')}\n`, 'utf8');
    await this.touchSummary(id, { updatedAt: at });
    return fresh;
  }

  async recentObservations(limit = 40, id = this.registry.activeProjectId) {
    const project = await this.get(id);
    let raw = '';
    try { raw = await fsp.readFile(path.join(project.directory, 'observations.jsonl'), 'utf8'); } catch { return []; }
    return raw.split(/\r?\n/).filter(Boolean).slice(-Math.max(1, limit)).map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean);
  }

  async recentGameEvents(limit = 80, id = this.registry.activeProjectId) {
    const project = await this.get(id);
    let raw = '';
    try { raw = await fsp.readFile(path.join(project.directory, 'game-events.jsonl'), 'utf8'); } catch { return []; }
    return raw.split(/\r?\n/).filter(Boolean).slice(-Math.max(1, limit)).reverse().map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean);
  }

  async recentEvents(limit = 30, id = this.registry.activeProjectId) {
    const project = await this.get(id);
    let raw = '';
    try { raw = await fsp.readFile(path.join(project.directory, 'events.jsonl'), 'utf8'); } catch { return []; }
    return raw.split(/\r?\n/).filter(Boolean).slice(-Math.max(1, limit)).reverse().map((line) => {
      try { return JSON.parse(line); } catch { return null; }
    }).filter(Boolean);
  }

  async context(limit = 12, id = this.registry.activeProjectId) {
    const project = await this.get(id);
    const events = await this.recentEvents(limit, id);
    const observations = await this.recentObservations(30, id);
    const worldEvents = await this.recentGameEvents(40, id);
    return {
      settlement: { id: project.id, name: project.name, eventCount: project.eventCount || 0 },
      recentEvents: events.map((event) => ({
        title: event.title,
        category: event.category,
        incidentDef: event.incidentDef,
        narration: event.narration,
        createdAt: event.createdAt,
      })),
      recentObservations: observations,
      worldEvents,
    };
  }

  async chronicle(id = this.registry.activeProjectId) {
    const project = await this.get(id);
    return fsp.readFile(project.chroniclePath, 'utf8');
  }

  async storageStats(id = this.registry.activeProjectId) {
    const project = await this.get(id);
    const projectTree = await measureDirectory(this.projectsRoot);
    let legacyAudio = { bytes: 0, files: 0 };
    for (const summary of this.registry.projects) {
      const measured = await measureDirectory(path.join(this.projectDirectory(summary.id), 'audio'));
      legacyAudio = { bytes: legacyAudio.bytes + measured.bytes, files: legacyAudio.files + measured.files };
    }
    const temporaryAudio = await measureDirectory(this.audioRoot);
    const activeTree = await measureDirectory(project.directory);
    const activeLegacyAudio = await measureDirectory(path.join(project.directory, 'audio'));
    const cacheBytes = legacyAudio.bytes + temporaryAudio.bytes;
    const historyBytes = Math.max(0, projectTree.bytes - legacyAudio.bytes);
    return {
      dataDirectory: this.root,
      projectsDirectory: this.projectsRoot,
      temporaryAudioDirectory: this.audioRoot,
      projectCount: this.registry.projects.length,
      activeProjectId: project.id,
      activeProjectName: project.name,
      totalBytes: historyBytes + cacheBytes,
      historyBytes,
      cacheBytes,
      activeHistoryBytes: Math.max(0, activeTree.bytes - activeLegacyAudio.bytes),
      historyFiles: Math.max(0, projectTree.files - legacyAudio.files),
      cacheFiles: legacyAudio.files + temporaryAudio.files,
      audioPolicy: 'transient',
    };
  }

  async clearTemporaryCache() {
    const before = await this.storageStats();
    for (const summary of this.registry.projects) {
      await fsp.rm(path.join(this.projectDirectory(summary.id), 'audio'), { recursive: true, force: true });
    }
    this.assertSafeAudioRoot();
    await fsp.rm(this.audioRoot, { recursive: true, force: true });
    await fsp.mkdir(this.audioRoot, { recursive: true });
    return { freedBytes: before.cacheBytes, ...(await this.storageStats()) };
  }

  async resetHistory(id = this.registry.activeProjectId) {
    const project = await this.get(id);
    const now = new Date().toISOString();
    const state = { telemetry: { ...DEFAULT_TELEMETRY, colonyName: project.name }, telemetryTrend: [], lastTelemetryAt: null, lastDecisionAt: null, live: { connected: false, phase: 'waiting' } };
    const metadata = await readJson(path.join(project.directory, 'project.json'), project);
    metadata.eventCount = 0;
    metadata.updatedAt = now;
    this.assertSafeAudioRoot();
    await Promise.all([
      fsp.writeFile(path.join(project.directory, 'events.jsonl'), '', 'utf8'),
      fsp.writeFile(path.join(project.directory, 'game-events.jsonl'), '', 'utf8'),
      fsp.writeFile(path.join(project.directory, 'observations.jsonl'), '', 'utf8'),
      fsp.writeFile(project.chroniclePath, chronicleHeader(project.name), 'utf8'),
      writeJson(path.join(project.directory, 'state.json'), state),
      writeJson(path.join(project.directory, 'project.json'), metadata),
      fsp.rm(path.join(this.audioRoot, project.id), { recursive: true, force: true }),
      fsp.rm(path.join(project.directory, 'audio'), { recursive: true, force: true }),
    ]);
    await this.touchSummary(project.id, { eventCount: 0, updatedAt: now });
    return this.get(project.id);
  }

  audioPath(fileName = 'latest.wav', id = this.registry.activeProjectId) {
    const safeName = path.basename(fileName).replace(/[^a-zA-Z0-9._-]/g, '');
    const safeId = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '') || 'default';
    return path.join(this.audioRoot, safeId, safeName || 'voice.wav');
  }

  projectDirectory(id) {
    const safeId = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '');
    return path.join(this.projectsRoot, safeId);
  }

  assertSafeAudioRoot() {
    const resolved = path.resolve(this.audioRoot);
    const forbidden = new Set([path.parse(resolved).root, path.resolve(os.tmpdir()), path.resolve(os.homedir()), this.root, this.projectsRoot].map((item) => item.toLowerCase()));
    if (forbidden.has(resolved.toLowerCase())) throw new Error('Небезопасный путь временного аудиокэша.');
  }

  async touchSummary(id, changes) {
    const index = this.registry.projects.findIndex((project) => project.id === id);
    if (index >= 0) this.registry.projects[index] = { ...this.registry.projects[index], ...changes };
    await this.saveRegistry();
  }

  async saveRegistry() {
    await writeJson(this.registryPath, this.registry);
  }
}

function sanitizeSettings(value) {
  const source = value && typeof value === 'object' ? value : {};
  const result = {};
  if ('autoDirector' in source) result.autoDirector = Boolean(source.autoDirector);
  if ('autoNarrate' in source) result.autoNarrate = Boolean(source.autoNarrate);
  if ('cooldownSeconds' in source) result.cooldownSeconds = clamp(source.cooldownSeconds, 30, 3600, 120);
  if (['system', 'cosyvoice', 'silero', 'piper', 'openai'].includes(source.voiceEngine)) result.voiceEngine = source.voiceEngine;
  if (typeof source.voiceModel === 'string') result.voiceModel = source.voiceModel.slice(0, 100);
  if (typeof source.voice === 'string') result.voice = source.voice.slice(0, 60);
  if (typeof source.voiceStyle === 'string') result.voiceStyle = source.voiceStyle.slice(0, 60);
  if (['gentle', 'neutral', 'intense', 'aggressive', 'whisper', 'royal'].includes(source.voiceTemperament)) result.voiceTemperament = source.voiceTemperament;
  if ('speechRate' in source) result.speechRate = Math.max(0.5, Math.min(1.5, Number(source.speechRate) || 0.9));
  if ('speechPitch' in source) result.speechPitch = Math.max(0.5, Math.min(1.5, Number(source.speechPitch) || 0.85));
  if ('realtimeVoice' in source) result.realtimeVoice = Boolean(source.realtimeVoice);
  if (typeof source.directorStyle === 'string') result.directorStyle = source.directorStyle.slice(0, 60);
  if ('directorTension' in source) result.directorTension = clamp(source.directorTension, 0, 100, 58);
  if ('directorMercy' in source) result.directorMercy = clamp(source.directorMercy, 0, 100, 42);
  if (['auto', 'ollama', 'openai', 'offline'].includes(source.aiProvider)) result.aiProvider = source.aiProvider;
  if (typeof source.ollamaModel === 'string') result.ollamaModel = source.ollamaModel.slice(0, 100);
  if (typeof source.openaiModel === 'string') result.openaiModel = source.openaiModel.slice(0, 100);
  if (typeof source.performanceProfile === 'string') result.performanceProfile = source.performanceProfile.slice(0, 40);
  if (typeof source.voicePerformanceProfile === 'string') result.voicePerformanceProfile = source.voicePerformanceProfile.slice(0, 40);
  if (['ru', 'en'].includes(source.interfaceLanguage)) result.interfaceLanguage = source.interfaceLanguage;
  if ('deleteTransientAudio' in source) result.deleteTransientAudio = Boolean(source.deleteTransientAudio);
  if ('periodicDirection' in source) result.periodicDirection = Boolean(source.periodicDirection);
  return result;
}

function appendTelemetryTrend(existing, telemetry, at) {
  const trend = Array.isArray(existing) ? existing.slice(-119) : [];
  const sample = {
    at,
    gameTick: clamp(telemetry?.gameTick, 0, Number.MAX_SAFE_INTEGER, 0),
    wealth: clamp(telemetry?.wealth, 0, 1_000_000_000, 0),
    colonists: clamp(telemetry?.colonists, 0, 500, 0),
    foodDays: clamp(telemetry?.foodDays, 0, 10_000, 0),
    mood: clamp(telemetry?.mood, 0, 100, 0),
    injuries: clamp(telemetry?.injuries, 0, 500, 0),
    threats: clamp(telemetry?.threats, 0, 100, 0),
  };
  const last = trend[trend.length - 1];
  const tickAdvance = sample.gameTick > 0 && Number(last?.gameTick || 0) > 0 ? sample.gameTick - Number(last.gameTick) : 0;
  const wallAdvance = last?.at ? Date.parse(at) - Date.parse(last.at) : Infinity;
  const importantChange = last && (sample.wealth !== last.wealth || sample.colonists !== last.colonists || sample.injuries !== last.injuries || sample.threats !== last.threats);
  if (!last || tickAdvance >= 600 || wallAdvance >= 20_000 || importantChange) trend.push(sample);
  else trend[trend.length - 1] = sample;
  return trend.slice(-120);
}

async function readJson(filePath, fallback) {
  try { return JSON.parse(await fsp.readFile(filePath, 'utf8')); } catch { return structuredCloneSafe(fallback); }
}

async function writeJson(filePath, value) {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.tmp`;
  await fsp.writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await fsp.rename(temporary, filePath);
}

async function measureDirectory(root) {
  const result = { bytes: 0, files: 0 };
  let entries;
  try { entries = await fsp.readdir(root, { withFileTypes: true }); } catch { return result; }
  for (const entry of entries) {
    const target = path.join(root, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      const nested = await measureDirectory(target);
      result.bytes += nested.bytes;
      result.files += nested.files;
    } else if (entry.isFile()) {
      try {
        const stat = await fsp.stat(target);
        result.bytes += stat.size;
        result.files += 1;
      } catch { /* file changed during measurement */ }
    }
  }
  return result;
}

function chronicleHeader(title) {
  return `# Хроника поселения «${title}»\n\nЭтот файл ведёт MAN.GAMES / ЯДРО МИРА. Каждое принятое директором решение становится частью памяти мира.\n\n`;
}

function structuredCloneSafe(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

function slugify(value) {
  const latin = String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return latin || 'settlement';
}

function cleanText(value, fallback, maxLength) {
  const text = typeof value === 'string' ? value.trim() : '';
  return (text || fallback).slice(0, maxLength);
}

function clamp(value, min, max, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(Math.min(max, Math.max(min, number))) : fallback;
}

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

module.exports = { ProjectStore, DEFAULT_SETTINGS, DEFAULT_TELEMETRY };
