'use strict';

const assert = require('assert');
const fsp = require('fs').promises;
const path = require('path');

const root = path.join(__dirname, '..');
const runtimeRoot = path.join(root, '.smoke-runtime');
process.env.PORT = '4181';
process.env.HOST = '127.0.0.1';
process.env.MYTHOS_DATA_DIR = runtimeRoot;
process.env.MYTHOS_VOICE_ASSETS = path.join(runtimeRoot, 'missing-voice-assets');
process.env.MYTHOS_DISABLE_GAME_PROCESS_WATCHDOG = '1';

const { server, voiceManager } = require('../server');

async function request(route, options = {}) {
  const response = await fetch(`http://127.0.0.1:4181${route}`, {
    ...options,
    headers: options.body ? { 'Content-Type': 'application/json', ...(options.headers || {}) } : options.headers,
  });
  const body = await response.json();
  return { response, body };
}

async function run() {
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));

  const initial = await request('/api/state');
  assert.equal(initial.response.status, 200);
  assert.equal(initial.body.liveState.connected, false);
  assert.equal(initial.body.telemetry, null);

  const originalKey = process.env.OPENAI_API_KEY;
  const originalOpenAi = voiceManager.synthesizeOpenAI;
  process.env.OPENAI_API_KEY = 'smoke-test-key';
  voiceManager.synthesizeOpenAI = async (_text, output) => fsp.writeFile(output, Buffer.from('RIFFsmoke'));
  const realtimeVoice = await voiceManager.synthesize('Короткая проверка.', { voiceEngine: 'cosyvoice', realtimeVoice: true, latencyMode: 'realtime' });
  assert.equal(realtimeVoice.provider, 'openai-realtime');
  const realtimeAudio = await fetch(`http://127.0.0.1:4181${realtimeVoice.audioUrl}`);
  assert.equal(realtimeAudio.status, 200);
  await realtimeAudio.arrayBuffer();
  voiceManager.synthesizeOpenAI = originalOpenAi;
  if (originalKey === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = originalKey;

  const blocked = await request('/api/director/decide', {
    method: 'POST',
    body: JSON.stringify({ preset: 'trader', useAi: false }),
  });
  assert.equal(blocked.response.status, 409);

  const snapshot = {
    game: 'RimWorld', saveId: 'smoke-save', sessionId: 'smoke-session', phase: 'baseline', gameTick: 100,
    telemetry: { colonyName: 'Тестовый мир', colonists: 4, mood: 61, wealth: 42000, foodDays: 8, injuries: 1, threats: 0, season: 'Лето', storytellerPressure: 50 },
  };
  const baseline = await request('/api/game/telemetry', { method: 'POST', body: JSON.stringify(snapshot) });
  assert.equal(baseline.response.status, 200);
  assert.equal(baseline.body.phase, 'baseline');

  await request('/api/projects/settings', { method: 'PATCH', body: JSON.stringify({ settings: { autoNarrate: false, aiProvider: 'offline' } }) });
  const live = await request('/api/state');
  assert.equal(live.body.liveState.connected, true);
  assert.equal(live.body.telemetry.colonyName, 'Тестовый мир');

  const manual = await request('/api/director/decide', {
    method: 'POST',
    body: JSON.stringify({ preset: 'rain', request: 'Свяжи ливень с недавней нехваткой лекарств.', useAi: false }),
  });
  assert.equal(manual.response.status, 200);
  assert.equal(manual.body.queuedForGame, true);
  assert.equal(manual.body.decision.weatherDef, 'Rain');

  const delivered = await request('/api/game/telemetry', {
    method: 'POST',
    body: JSON.stringify({ ...snapshot, phase: 'live', gameTick: 200 }),
  });
  assert.equal(delivered.response.status, 200);
  assert.equal(delivered.body.manual, true);
  assert.equal(delivered.body.decision.weatherDef, 'Rain');
  process.stdout.write('MAN.GAMES / ЯДРО МИРА runtime smoke test passed.\n');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  voiceManager.close();
  await new Promise((resolve) => server.close(resolve));
  await fsp.rm(runtimeRoot, { recursive: true, force: true });
});
