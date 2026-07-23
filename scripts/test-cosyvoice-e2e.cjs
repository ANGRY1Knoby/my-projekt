'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { VoiceManager } = require('../lib/voice-manager');

async function main() {
  const root = path.resolve(__dirname, '..');
  const output = path.join(root, '.test-output', 'cosyvoice-e2e');
  const assets = path.join(root, 'release', 'MYTHOS Story Director-portable-win64', 'PortableAI');
  await fsp.mkdir(output, { recursive: true });
  const store = {
    async get() {
      return {
        id: 'cosyvoice-test',
        settings: {
          voiceEngine: 'cosyvoice',
          voiceModel: 'Fun-CosyVoice3-0.5B-2512',
          voice: 'narrator_ref_16k.wav',
          voiceStyle: 'political-fantasy',
          voiceTemperament: 'royal',
          speechRate: 0.9,
          speechPitch: 0.82,
        },
      };
    },
    audioPath(name) { return path.join(output, path.basename(name)); },
  };
  const manager = new VoiceManager({ store, appRoot: root, legacyRoot: assets });
  let summary;
  let generatedPath = '';
  try {
    const catalog = await manager.catalog();
    const cosy = catalog.engines.find((engine) => engine.id === 'cosyvoice');
    if (!cosy?.available || cosy.voices.length < 3) throw new Error('Каталог CosyVoice неполон.');
    const result = await manager.synthesize('Колония запомнит этот день.', { projectId: 'cosyvoice-test' });
    generatedPath = store.audioPath(result.fileName);
    const audio = await fsp.stat(generatedPath);
    if (result.provider !== 'cosyvoice' || audio.size < 20_000) throw new Error('CosyVoice не создала полноценный WAV.');
    summary = { ok: true, provider: result.provider, voices: cosy.voices.length, bytes: audio.size };
  } finally {
    manager.close();
  }
  if (generatedPath && fs.existsSync(generatedPath)) throw new Error('Временный WAV CosyVoice остался после завершения менеджера.');
  process.stdout.write(`${JSON.stringify({ ...summary, deletedOnClose: true })}\n`);
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
