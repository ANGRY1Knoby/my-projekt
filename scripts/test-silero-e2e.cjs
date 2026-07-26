'use strict';

const assert = require('assert');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { ProjectStore } = require('../lib/project-store');
const { VoiceManager } = require('../lib/voice-manager');

const root = path.resolve(__dirname, '..');
const testRoot = path.join(root, '.test-output', 'silero-e2e');
const portableRoot = path.join(root, 'release', 'MAN.GAMES WORLD CORE-portable-win64');

async function run() {
  await fsp.rm(testRoot, { recursive: true, force: true });
  const store = new ProjectStore({ root: testRoot });
  await store.init();
  const voiceManager = new VoiceManager({
    store,
    appRoot: root,
    legacyRoot: path.join(portableRoot, 'PortableAI'),
  });
  try {
    const catalog = await voiceManager.catalog();
    const silero = catalog.engines.find((engine) => engine.id === 'silero');
    assert(silero?.available, 'Silero должна быть доступна в portable-сборке.');
    assert.deepEqual(silero.voices.map((voice) => voice.id), ['baya', 'kseniya', 'xenia']);

    const result = await voiceManager.synthesize(
      'Замок закрыт, а старый замок виден издалека. Все уже собрались, и всё готово. НПС из RimWorld встретил торговца.',
      {
        voiceEngine: 'silero',
        voiceModel: 'v5_5_ru',
        voice: 'kseniya',
        latencyMode: 'interactive',
        deleteTransientAudio: true,
      },
    );
    assert.equal(result.provider, 'silero');
    const output = store.audioPath(result.fileName);
    const audio = await fsp.readFile(output);
    assert.equal(audio.subarray(0, 4).toString('ascii'), 'RIFF');
    assert(audio.length > 20_000, 'Silero вернула слишком короткий WAV.');
    await voiceManager.clearTransient();
    assert.equal(fs.existsSync(output), false, 'Временный WAV должен удаляться.');
    process.stdout.write(`Silero E2E OK: ${silero.voices.length} женских голоса, ${audio.length} байт WAV.\n`);
  } finally {
    voiceManager.close();
    await fsp.rm(testRoot, { recursive: true, force: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
