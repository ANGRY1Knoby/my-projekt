'use strict';

const fsp = require('fs').promises;
const path = require('path');
const { ProjectStore } = require('../lib/project-store');
const { VoiceManager } = require('../lib/voice-manager');

const root = path.join(__dirname, '..');
const benchRoot = path.join(root, '.voice-benchmark');
const assetsRoot = path.join(root, 'release', 'MYTHOS Story Director-portable-win64', 'PortableAI');
process.env.MYTHOS_AUDIO_TEMP_DIR = path.join(benchRoot, 'audio');

async function run() {
  const store = new ProjectStore({ root: benchRoot });
  await store.init();
  const voice = new VoiceManager({ store, appRoot: root, legacyRoot: assetsRoot });
  try {
    const warmStarted = Date.now();
    await voice.warmup();
    const warmupMs = Date.now() - warmStarted;
    const synthStarted = Date.now();
    const result = await voice.synthesize('Над поселением собираются тучи. Дождь смоет следы старых тревог, но принесёт новые решения.', {
      voiceEngine: 'cosyvoice',
      voiceModel: 'Fun-CosyVoice3-0.5B-2512',
      voice: 'narrator_ref_16k.wav',
      voiceStyle: 'frontier-noir',
      voiceTemperament: 'neutral',
      speechRate: 0.95,
      latencyMode: 'realtime',
    });
    const synthMs = Date.now() - synthStarted;
    await voice.releaseAudio(store.audioPath(result.fileName));
    process.stdout.write(JSON.stringify({ warmupMs, synthMs, provider: result.provider }) + '\n');
  } finally {
    voice.close();
    await fsp.rm(benchRoot, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
