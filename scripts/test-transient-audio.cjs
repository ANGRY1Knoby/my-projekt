'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn } = require('child_process');

const root = path.resolve(__dirname, '..');
const port = 4188;
const testRoot = path.join(root, '.test-output', 'transient-audio');
const dataRoot = path.join(testRoot, 'WorldProjects');
const audioRoot = path.join(testRoot, 'audio');
let child;

async function main() {
  await fsp.rm(testRoot, { recursive: true, force: true });
  child = spawn(process.execPath, [path.join(root, 'server.js')], {
    cwd: root,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...process.env,
      PORT: String(port),
      MYTHOS_DATA_DIR: dataRoot,
      MYTHOS_AUDIO_TEMP_DIR: audioRoot,
      MYTHOS_VOICE_ASSETS: path.join(root, 'release', 'MAN.GAMES WORLD CORE-portable-win64', 'PortableAI'),
      OPENAI_API_KEY: '',
      MYTHOS_DISABLE_GAME_PROCESS_WATCHDOG: '1',
    },
  });
  let errors = '';
  child.stderr.on('data', (chunk) => { errors += chunk.toString(); });
  await waitForHealth();
  const projects = await get('/api/projects');
  const projectId = projects.activeProjectId;
  const startedAt = Date.now();
  const result = await post('/api/voice/synthesize', {
    text: 'Проверка быстрой одноразовой озвучки.',
    projectId,
    voiceEngine: 'piper',
    voice: 'ru_RU-dmitri-medium.onnx',
    speechRate: 1,
  });
  const latencyMs = Date.now() - startedAt;
  assert(result.provider === 'piper' && latencyMs < 10_000, 'Быстрый локальный голос не уложился в допустимую задержку.');
  const filePath = path.join(audioRoot, projectId, result.fileName);
  assert(fs.existsSync(filePath), 'Временный WAV не был создан.');
  const response = await fetch(`http://127.0.0.1:${port}${result.audioUrl}`);
  const bytes = (await response.arrayBuffer()).byteLength;
  assert(response.ok && bytes > 10_000, 'Аудио не было передано для воспроизведения.');
  await delay(1400);
  assert(!fs.existsSync(filePath), 'WAV остался на диске после передачи для воспроизведения.');
  const storage = await get('/api/storage');
  assert(storage.cacheBytes === 0, 'Кэш аудио не стал пустым после воспроизведения.');
  await request('/api/projects/settings', 'PATCH', { settings: { deleteTransientAudio: false } });
  const retained = await post('/api/voice/synthesize', {
    text: 'Проверка сохранения аудио до ручной очистки.',
    projectId,
    voiceEngine: 'piper',
    voice: 'ru_RU-dmitri-medium.onnx',
  });
  const retainedPath = path.join(audioRoot, projectId, retained.fileName);
  const retainedResponse = await fetch(`http://127.0.0.1:${port}${retained.audioUrl}`);
  await retainedResponse.arrayBuffer();
  await delay(1000);
  assert(fs.existsSync(retainedPath), 'WAV удалился, хотя автоматическая очистка была выключена.');
  await post('/api/storage/cache/clear', {});
  assert(!fs.existsSync(retainedPath), 'Ручная очистка не удалила сохранённый WAV.');
  process.stdout.write(`${JSON.stringify({ ok: true, provider: result.provider, latencyMs, bytes, deletedAfterPlayback: true, retainedWhenDisabled: true, manualCleanup: true, cacheBytes: storage.cacheBytes })}\n`);
  child.kill();
}

async function waitForHealth() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try { const response = await fetch(`http://127.0.0.1:${port}/api/health`); if (response.ok) return; } catch { /* retry */ }
    await delay(100);
  }
  throw new Error('Тестовое ядро не запустилось.');
}

async function get(url) {
  const response = await fetch(`http://127.0.0.1:${port}${url}`);
  const result = await response.json();
  if (!response.ok) throw new Error(result.detail || result.error || `HTTP ${response.status}`);
  return result;
}

async function post(url, body) {
  return request(url, 'POST', body);
}

async function request(url, method, body) {
  const response = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.detail || result.error || `HTTP ${response.status}`);
  return result;
}

function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
function assert(condition, message) { if (!condition) throw new Error(message); }

main().catch((error) => { console.error(error.message); if (child) child.kill(); process.exitCode = 1; });
