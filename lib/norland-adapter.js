'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

class NorlandAdapter {
  constructor(options = {}) {
    this.onObservations = options.onObservations || (() => {});
    this.interval = null;
    this.running = false;
    this.gamePath = '';
    this.dataPath = '';
    this.knownSave = { file: '', mtimeMs: 0, size: 0, strings: new Set(), saveId: '', worldName: '' };
    this.logOffsets = new Map();
    this.lastObservations = [];
  }

  async detect() {
    const gameCandidates = [];
    for (const drive of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
      gameCandidates.push(`${drive}:\\SteamLibrary\\steamapps\\common\\Norland Story Generating Strategy`);
    }
    gameCandidates.push('C:\\Program Files (x86)\\Steam\\steamapps\\common\\Norland Story Generating Strategy');
    let gamePath = '';
    for (const candidate of gameCandidates) {
      if (await exists(path.join(candidate, 'Norland.exe'))) { gamePath = candidate; break; }
    }
    const dataCandidates = [
      process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Strategy') : '',
      process.env.USERPROFILE ? path.join(process.env.USERPROFILE, 'AppData', 'Local', 'Strategy') : '',
    ].filter(Boolean);
    let dataPath = '';
    for (const candidate of dataCandidates) {
      if (await exists(candidate)) { dataPath = candidate; break; }
    }
    const savesPath = dataPath ? path.join(dataPath, 'saves') : '';
    return {
      found: Boolean(gamePath),
      gamePath,
      dataPath,
      savesPath,
      savesFound: savesPath ? await countFiles(savesPath, '.norland') : 0,
      mode: 'read-only-log-and-save-observer',
      limitation: 'Norland не предоставляет официальный мод-API: адаптер читает только изменяющиеся журналы и строки новых снимков сохранения, не внедряясь в процесс игры.',
    };
  }

  async start(options = {}) {
    const detected = await this.detect();
    this.gamePath = options.gamePath || detected.gamePath;
    this.dataPath = options.dataPath || detected.dataPath;
    if (!this.gamePath || !this.dataPath) throw httpError(400, 'Norland или её локальная папка Strategy не найдены.');
    await this.seed();
    this.running = true;
    clearInterval(this.interval);
    this.interval = setInterval(() => this.poll().catch(() => {}), 4000);
    return this.status();
  }

  stop() {
    clearInterval(this.interval);
    this.interval = null;
    this.running = false;
    return this.status();
  }

  status() {
    return {
      running: this.running,
      gamePath: this.gamePath,
      dataPath: this.dataPath,
      lastSave: this.knownSave.file,
      saveId: this.knownSave.saveId,
      worldName: this.knownSave.worldName,
      lastObservations: this.lastObservations.slice(-10),
    };
  }

  async seed() {
    const latest = await latestSave(path.join(this.dataPath, 'saves'));
    if (latest) {
      const buffer = await fsp.readFile(latest.fullPath);
      const identity = norlandSaveIdentity(latest.fullPath, buffer);
      this.knownSave = { file: latest.fullPath, mtimeMs: latest.mtimeMs, size: latest.size, strings: new Set(extractNarrativeStrings(buffer)), ...identity };
    }
    for (const log of this.logFiles()) {
      try { this.logOffsets.set(log, (await fsp.stat(log)).size); } catch { this.logOffsets.set(log, 0); }
    }
  }

  async poll() {
    if (!this.running) return;
    const observations = [];
    const latest = await latestSave(path.join(this.dataPath, 'saves'));
    if (latest && (latest.fullPath !== this.knownSave.file || latest.mtimeMs !== this.knownSave.mtimeMs || latest.size !== this.knownSave.size)) {
      const buffer = await fsp.readFile(latest.fullPath);
      const strings = new Set(extractNarrativeStrings(buffer));
      const identity = norlandSaveIdentity(latest.fullPath, buffer);
      for (const text of strings) {
        if (!this.knownSave.strings.has(text)) observations.push({ type: classifyText(text), text, actors: extractActors(text), source: 'save', at: new Date().toISOString(), ...identity });
      }
      this.knownSave = { file: latest.fullPath, mtimeMs: latest.mtimeMs, size: latest.size, strings, ...identity };
    }
    for (const log of this.logFiles()) observations.push(...await readAppendedLines(log, this.logOffsets));
    const meaningful = deduplicate(observations).slice(-30);
    if (meaningful.length) {
      this.lastObservations.push(...meaningful);
      this.lastObservations = this.lastObservations.slice(-100);
      await this.onObservations(meaningful);
    }
  }

  logFiles() {
    return [
      path.join(this.gamePath, 'Norland_DLL_log.txt'),
      path.join(this.dataPath, 'catched_errors.txt'),
    ];
  }
}

async function latestSave(savesPath) {
  try {
    const entries = await fsp.readdir(savesPath, { withFileTypes: true });
    const files = [];
    for (const entry of entries) {
      if (!entry.isFile() || path.extname(entry.name).toLowerCase() !== '.norland') continue;
      const fullPath = path.join(savesPath, entry.name);
      const stat = await fsp.stat(fullPath);
      files.push({ fullPath, mtimeMs: stat.mtimeMs, size: stat.size });
    }
    return files.sort((a, b) => b.mtimeMs - a.mtimeMs)[0] || null;
  } catch { return null; }
}

function extractNarrativeStrings(buffer) {
  const utf8 = buffer.toString('utf8').replace(/\0/g, '\n');
  const utf16 = buffer.toString('utf16le').replace(/\0/g, '\n');
  const chunks = [...utf8.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{P}\p{Zs}]{5,260}/gu), ...utf16.matchAll(/[\p{L}\p{N}][\p{L}\p{N}\p{P}\p{Zs}]{5,260}/gu)]
    .map((match) => match[0].replace(/\s+/g, ' ').trim())
    .filter(isNarrativeText);
  return [...new Set(chunks)].slice(-5000);
}

function norlandSaveIdentity(filePath, buffer) {
  const base = path.basename(filePath, path.extname(filePath));
  const worldName = (base.split(/_(?:Auto(?:save)?|Quick(?:save)?|Manual|Morning|Evening|Night|day_)/i)[0] || base).trim();
  const stableId = extractStableWorldId(buffer);
  return { worldName, saveId: `norland:${worldName.toLowerCase()}:${stableId || 'legacy'}` };
}

function extractStableWorldId(buffer) {
  if (!buffer) return '';
  try {
    const root = parseFirstJson(buffer);
    const candidates = [];
    collectStableIds(root, candidates, 0);
    const selected = [...new Set(candidates)].sort().slice(0, 24);
    if (selected.length < 3) return '';
    return crypto.createHash('sha256').update(selected.join('|')).digest('hex').slice(0, 16);
  } catch { return ''; }
}

function collectStableIds(value, output, depth) {
  if (!value || depth > 5 || output.length > 200) return;
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 80)) collectStableIds(item, output, depth + 1);
    return;
  }
  if (typeof value !== 'object') return;
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string' && /^(uuid|faction|faction_uuid|player_faction_uuid|kingdom_uuid)$/i.test(key) && /^[a-f0-9]{16,64}$/i.test(item)) {
      output.push(`${key.toLowerCase()}:${item.toLowerCase()}`);
    } else if (depth < 5 && (key === 'global_map' || key === 'factions' || key === 'ais' || key === 'player' || key === 'kingdoms' || key === 'villages')) {
      collectStableIds(item, output, depth + 1);
    }
  }
}

function parseFirstJson(buffer) {
  const text = Buffer.isBuffer(buffer) ? buffer.toString('utf8') : String(buffer || '');
  const start = text.indexOf('{');
  if (start < 0) throw new Error('JSON-блок не найден.');
  let depth = 0, inString = false, escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text[index];
    if (inString) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') inString = false;
      continue;
    }
    if (character === '"') inString = true;
    else if (character === '{') depth += 1;
    else if (character === '}' && --depth === 0) return JSON.parse(text.slice(start, index + 1));
  }
  throw new Error('JSON-блок сохранения повреждён.');
}

function isNarrativeText(text) {
  if (text.length < 8 || text.length > 260) return false;
  if (/^[A-Za-z0-9_.:/\\-]+$/.test(text)) return false;
  const letters = (text.match(/\p{L}/gu) || []).length;
  if (letters / text.length < 0.55) return false;
  if (/^(sprite|obj_|scr_|snd_|global\.|undefined|buffer_|texture_)/i.test(text)) return false;
  return /[а-яё]/i.test(text) || /\b(said|died|married|king|queen|battle|village|relationship|thought)\b/i.test(text);
}

function classifyText(text) {
  if (/[«»"]|говор|сказал|ответил|спросил|conversation|said/i.test(text)) return 'dialogue';
  if (/отношен|друж|люб|ненави|влюб|поссор|помир|предал|relationship|friend|lover|hate|betray/i.test(text)) return 'social-relation';
  if (/умер|погиб|родил|родилс|женил|свадьб|забол|болез|ранен|лечен|казн|наслед|died|born|birth|married|sick|wounded|healed|executed/i.test(text)) return 'life-event';
  if (/битв|атак|событ|battle|attack|event/i.test(text)) return 'event';
  return 'world-state';
}

function extractActors(text) {
  const source = String(text || '').replace(/\s+/g, ' ').trim();
  const candidates = [];
  const patterns = [
    /^([A-ZА-ЯЁ][\p{L}'’-]{1,30}(?:\s+[A-ZА-ЯЁ][\p{L}'’-]{1,30})?)\s*[:—-]/gu,
    /\b([A-ZА-ЯЁ][\p{L}'’-]{1,30})\s+(?:сказал|сказала|ответил|ответила|женился|вышла|умер|умерла|заболел|заболела|предал|предала|said|replied|married|died|fell ill)\b/gu,
    /(?:между|between)\s+([A-ZА-ЯЁ][\p{L}'’-]{1,30})\s+(?:и|and)\s+([A-ZА-ЯЁ][\p{L}'’-]{1,30})/giu,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) {
      for (const value of match.slice(1)) if (value && !candidates.includes(value)) candidates.push(value);
    }
  }
  return candidates.slice(0, 4);
}

async function readAppendedLines(filePath, offsets) {
  try {
    const stat = await fsp.stat(filePath);
    let offset = offsets.get(filePath) || 0;
    if (stat.size < offset) offset = 0;
    if (stat.size === offset) return [];
    const handle = await fsp.open(filePath, 'r');
    const buffer = Buffer.alloc(stat.size - offset);
    await handle.read(buffer, 0, buffer.length, offset);
    await handle.close();
    offsets.set(filePath, stat.size);
    return buffer.toString('utf8').split(/\r?\n/).map((line) => line.trim()).filter(isNarrativeText)
      .map((text) => ({ type: classifyText(text), text, actors: extractActors(text), source: path.basename(filePath), at: new Date().toISOString() }));
  } catch { return []; }
}

function deduplicate(items) {
  const seen = new Set();
  return items.filter((item) => {
    const key = item.text.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
}

async function countFiles(folder, extension) {
  try { return (await fsp.readdir(folder)).filter((name) => path.extname(name).toLowerCase() === extension).length; } catch { return 0; }
}

async function exists(filePath) { try { await fsp.access(filePath); return true; } catch { return false; } }
function httpError(statusCode, message) { const error = new Error(message); error.statusCode = statusCode; return error; }

module.exports = { NorlandAdapter, extractNarrativeStrings, norlandSaveIdentity, extractStableWorldId, parseFirstJson, classifyText, extractActors };
