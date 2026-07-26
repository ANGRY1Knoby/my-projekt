'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { spawn } = require('child_process');

const root = path.resolve(__dirname, '..');
const port = 4187;
const dataDir = path.join(root, '.test-output', 'live-session-data');
let child;

async function main() {
  await fsp.rm(dataDir, { recursive: true, force: true });
  child = spawn(process.execPath, [path.join(root, 'server.js')], {
    cwd: root,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...process.env,
      PORT: String(port),
      MYTHOS_DATA_DIR: dataDir,
      OPENAI_API_KEY: '',
      MYTHOS_DISABLE_GAME_PROCESS_WATCHDOG: '1',
    },
  });
  let errors = '';
  child.stderr.on('data', (chunk) => { errors += chunk.toString(); });
  await waitForHealth();

  const baseTelemetry = {
    colonyName: 'Тестовая колония', colonists: 2, mood: 62, wealth: 15000, foodDays: 8, injuries: 0, threats: 0,
    season: 'Лето', storytellerPressure: 34, temperature: 21, biome: 'Лес', prisoners: 0, animals: 1,
    colonistDetails: [{ id: '1', name: 'Ада', mood: 70, food: 80, rest: 65, health: 'Стабильно', job: 'Строит', conditions: [], relationships: ['доверяет Бору (32)'], relationshipDetails: [{ targetId: '2', targetName: 'Бор', opinion: 32, relation: 'друг — Бор' }] }],
  };
  const identity = { game: 'RimWorld', saveId: 'test-world|map:1', sessionId: 'session-test' };
  const oldEvent = { id: 'old', type: 'letter', label: 'Старое письмо', text: 'Событие из сохранения', tick: 100 };
  const baseline = await post('/api/game/telemetry', { ...identity, phase: 'baseline', gameTick: 100, events: [oldEvent], telemetry: baseTelemetry, useAi: false });
  assert(baseline.decision === null && baseline.waiting === 'baseline-established', 'Первый снимок не был принят как беззвучная граница.');
  const stateAfterBaseline = await get('/api/state');
  assert(stateAfterBaseline.telemetry.recentGameEvents.length === 0, 'Старое событие попало в живую ленту.');
  assert(stateAfterBaseline.worldEvents.length === 0, 'Старое событие попало в постоянную цепочку мира.');
  assert(stateAfterBaseline.telemetry.colonistDetails[0].name === 'Ада', 'Детальная сводка жителя потеряна.');
  assert(stateAfterBaseline.telemetry.colonistDetails[0].relationships[0].includes('Бору'), 'Сводка отношений жителя потеряна.');
  assert(stateAfterBaseline.telemetry.colonistDetails[0].relationshipDetails[0].opinion === 32, 'Структурированное мнение жителя потеряно.');

  await patch('/api/projects/settings', { settings: { directorStyle: 'political-fantasy', voiceStyle: 'political-fantasy', voiceTemperament: 'royal', aiProvider: 'offline', autoNarrate: false } });
  const currentEvent = { id: 'new', type: 'letter', label: 'Налёт', text: 'На горизонте замечены рейдеры', tick: 500 };
  const medicalEvent = { id: 'eye-incident', type: 'medical-incident', label: 'Потеря части тела', text: 'У Бора теперь отсутствует левый глаз. В момент изменения помощь оказывала Ада.', tick: 500, actors: ['Бор', 'Ада'], severity: 'critical', subjectId: '2', relatedPawnId: '1' };
  const dialogueEvent = { id: 'dialogue-comrades', type: 'dialogue', label: 'Болтает о товарищах', topic: 'товарищи', text: 'Ада говорит Бору о товарищах.', tick: 510, actors: ['Ада', 'Бор'], speaker: 'Ада', listener: 'Бор', severity: 'info', subjectId: '1', relatedPawnId: '2', source: 'rimworld-playlog' };
  const liveTelemetry = { ...baseTelemetry, wealth: 18000, threats: 2, injuries: 1, colonistDetails: [...baseTelemetry.colonistDetails, { id: '2', name: 'Бор', mood: 38, food: 60, rest: 30, health: 'Есть состояния здоровья', job: 'Лежит', conditions: ['Отсутствует часть тела — левый глаз'], relationships: ['не любит Аду (-25)'], relationshipDetails: [{ targetId: '1', targetName: 'Ада', opinion: -25, relation: '' }] }] };
  const accepted = await post('/api/game/telemetry', { ...identity, phase: 'live', gameTick: 510, events: [currentEvent, medicalEvent, dialogueEvent], telemetry: liveTelemetry, useAi: false });
  assert(accepted.processing && accepted.decision === null, 'Телеметрия ждала режиссёра вместо быстрого ответа игровому мосту.');
  const live = await waitForGameDecision(identity, liveTelemetry, 520);
  assert(live.decision && live.activeStyle === 'political-fantasy', 'Горячо выбранный профиль не применился к живому событию.');
  assert(live.decision.incidentDef === 'None' && live.decision.narration.includes('глаз'), 'Недавняя травма не стала контекстом разговора.');
  assert(live.decision.narration.includes('Ада') && live.decision.narration.includes('Бор'), 'В разговоре потеряны имена говорящего или собеседника.');
  assert(live.decision.narration.startsWith('Ада:'), 'Озвучка разговора не начинается с имени говорящего NPC.');
  assert(!live.decision.narration.includes('— замечает') && !live.decision.narration.includes('«После такой раны'), 'Ядро снова сочинило прямую речь, которой нет во вкладке «Социум».');
  assert(live.decision.title.includes('Ада → Бор'), 'Роли говорящего и слушателя не отражены в заголовке.');
  assert(live.decision.observedEvent?.source === 'rimworld-playlog' && live.decision.observedEvent?.speaker === 'Ада', 'Решение не помечено подтверждённым событием из вкладки «Социум».');
  assert(!live.decision.narration.includes('На краю мира даже короткий эпизод становится частью общей памяти'), 'Вернулась повторяющаяся фраза-заглушка.');
  const finalState = await get('/api/state');
  assert(finalState.telemetry.recentGameEvents.some((event) => event.id === 'new'), 'Новое событие не показано в сводке.');
  assert(!finalState.telemetry.recentGameEvents.some((event) => event.id === 'old'), 'Старое событие вернулось после живого обновления.');
  assert(finalState.worldEvents.some((event) => event.id === 'eye-incident' && event.actors.includes('Ада')), 'Медицинское событие не сохранилось в цепочке мира.');
  assert(finalState.worldEvents.some((event) => event.id === 'dialogue-comrades' && event.speaker === 'Ада' && event.listener === 'Бор'), 'Роли диалога не сохранились в памяти мира.');
  assert(!finalState.worldEvents.some((event) => event.id === 'old'), 'Старый факт оказался в постоянной цепочке мира.');
  assert(finalState.analytics.economy.wealthDelta === 3000 && finalState.analytics.economy.wealthPercent === 20, 'Экономический рост рассчитан неверно.');
  assert(finalState.analytics.relationships.nodes.length === 2 && finalState.analytics.relationships.edges.length === 1, 'Сеть отношений не построена.');
  assert(finalState.analytics.npcLife.events.some((event) => event.id === 'eye-incident'), 'Событие жизни NPC не попало в игровой дашборд.');

  await post('/api/game/telemetry', { ...identity, phase: 'live', gameTick: 800, events: [medicalEvent], telemetry: baseTelemetry, useAi: false });
  const deduplicated = await get('/api/state');
  assert(deduplicated.worldEvents.filter((event) => event.id === 'eye-incident').length === 1, 'Повторная телеметрия продублировала событие мира.');

  const disconnected = await post('/api/game/disconnect', { game: 'RimWorld', sessionId: identity.sessionId, reason: 'test-game-closed' });
  assert(disconnected.disconnected === 1, 'Закрытая игровая сессия не была удалена из ядра.');
  const closedState = await get('/api/state');
  assert(closedState.liveState.connected === false && closedState.telemetry === null, 'После закрытия игры ядро продолжает считать сессию активной.');

  process.stdout.write(`${JSON.stringify({ ok: true, baseline: baseline.waiting, liveStyle: live.activeStyle, visibleEvent: currentEvent.id, worldEvent: medicalEvent.id, dialogue: live.decision.title })}\n`);
  if (errors.trim()) process.stderr.write(errors);
}

function assert(condition, message) { if (!condition) throw new Error(message); }
async function get(route) { return request(route); }
async function post(route, body) { return request(route, 'POST', body); }
async function patch(route, body) { return request(route, 'PATCH', body); }
async function request(route, method = 'GET', body) {
  const response = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  const result = await response.json();
  if (!response.ok) throw new Error(result.detail || result.error || `HTTP ${response.status}`);
  return result;
}
async function waitForHealth() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try { if ((await get('/api/health')).ok) return; } catch { }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Тестовое ядро не запустилось.');
}
async function waitForGameDecision(identity, telemetry, startTick) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const result = await post('/api/game/telemetry', { ...identity, phase: 'live', partial: true, gameTick: startTick + attempt, events: [], telemetry: { gameTick: startTick + attempt }, useAi: false });
    if (result.decision) return result;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Фоновое решение не вернулось игровому мосту.');
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; }).finally(() => {
  if (child && child.exitCode === null) child.kill();
});
