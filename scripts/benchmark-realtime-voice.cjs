'use strict';

const fsp = require('fs').promises;
const path = require('path');

const root = path.join(__dirname, '..');
const runtimeRoot = path.join(root, '.realtime-voice-benchmark');
process.env.PORT = '4182';
process.env.HOST = '127.0.0.1';
process.env.MYTHOS_DATA_DIR = runtimeRoot;
process.env.MYTHOS_AUDIO_TEMP_DIR = path.join(runtimeRoot, 'audio');
process.env.MYTHOS_VOICE_ASSETS = path.join(root, 'release', 'MYTHOS Story Director-portable-win64', 'PortableAI');

const { server, voiceManager } = require('../server');

async function run() {
  if (!server.listening) await new Promise((resolve) => server.once('listening', resolve));
  const started = Date.now();
  const response = await fetch('http://127.0.0.1:4182/api/voice/synthesize', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: 'Слава о поселении разошлась по дорогам. Торговец уже направляется к вашим воротам.',
      voiceEngine: 'cosyvoice',
      realtimeVoice: true,
      latencyMode: 'interactive',
      voiceStyle: 'frontier-noir',
      voiceTemperament: 'neutral',
    }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
  const audio = await fetch(`http://127.0.0.1:4182${result.audioUrl}`);
  if (!audio.ok) throw new Error(`Audio HTTP ${audio.status}`);
  await audio.arrayBuffer();
  process.stdout.write(JSON.stringify({ latencyMs: Date.now() - started, provider: result.provider, warning: Boolean(result.warning) }) + '\n');
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
}).finally(async () => {
  voiceManager.close();
  await new Promise((resolve) => server.close(resolve));
  await fsp.rm(runtimeRoot, { recursive: true, force: true });
});
