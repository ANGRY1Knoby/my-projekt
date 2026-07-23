'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const root = path.resolve(__dirname, '..');
const testRoot = path.join(root, '.test-output', 'storage-settings');
process.env.MYTHOS_AUDIO_TEMP_DIR = path.join(testRoot, 'temporary-audio');
const { ProjectStore } = require('../lib/project-store');
const { VoiceManager } = require('../lib/voice-manager');

async function main() {
  await fsp.rm(testRoot, { recursive: true, force: true });
  const store = new ProjectStore({ root: path.join(testRoot, 'WorldProjects') });
  await store.init();
  const project = await store.get();
  await store.recordGameEvents([{ id: 'medical-1', type: 'health-condition', label: 'Болезнь', text: 'Житель заболел.', severity: 'warning' }], 'RimWorld', project.id);
  await store.recordDecision({ eventId: 'chapter-1', title: 'Тревожный вечер', narration: 'Поселение встретило болезнь.', rationale: 'Изменилось здоровье.', shouldFire: false, incidentDef: 'None', severity: 2, delaySeconds: 0, createdAt: new Date().toISOString(), provider: 'offline' }, project.state.telemetry, 'test', project.id);

  const legacyAudio = path.join(project.directory, 'audio', 'old.wav');
  const transientAudio = store.audioPath('voice-test.wav', project.id);
  await fsp.mkdir(path.dirname(legacyAudio), { recursive: true });
  await fsp.mkdir(path.dirname(transientAudio), { recursive: true });
  await fsp.writeFile(legacyAudio, Buffer.alloc(4096));
  await fsp.writeFile(transientAudio, Buffer.alloc(8192));

  const manager = new VoiceManager({ store, appRoot: root, legacyRoot: path.join(root, 'portable-ai-template') });
  manager.trackTransient(transientAudio);
  const before = await store.storageStats(project.id);
  assert(before.cacheBytes >= 12_288, 'Размер временного кэша рассчитан неверно.');
  assert(before.historyBytes > 0, 'Размер истории не рассчитан.');
  await manager.releaseAudio(transientAudio);
  assert(!fs.existsSync(transientAudio), 'Одноразовый WAV не удалён после использования.');
  const cleared = await store.clearTemporaryCache();
  assert(cleared.cacheBytes === 0 && !fs.existsSync(legacyAudio), 'Очистка кэша оставила старое аудио.');

  await store.resetHistory(project.id);
  assert((await store.recentEvents(10, project.id)).length === 0, 'Решения остались после сброса истории.');
  assert((await store.recentGameEvents(10, project.id)).length === 0, 'Игровые события остались после сброса истории.');
  const reset = await store.get(project.id);
  assert(reset.eventCount === 0 && reset.settings.voiceEngine === project.settings.voiceEngine, 'Сброс повредил настройки проекта.');
  manager.close();
  process.stdout.write(`${JSON.stringify({ ok: true, historyBytes: before.historyBytes, cacheBytes: before.cacheBytes, audioDeleted: true })}\n`);
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
