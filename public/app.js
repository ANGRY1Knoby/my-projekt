'use strict';

const appState = {
  health: null,
  runtime: null,
  projects: null,
  currentDecision: null,
  voices: [],
  voiceCatalog: null,
  currentAudio: null,
  style: 'frontier-noir',
  selectedGame: 'rimworld',
  integrations: null,
  storage: null,
  manualEventPreset: '',
  language: 'ru',
};

const translations = {
  ru: {
    'nav.overview': 'Обзор',
    'nav.dashboard': 'Дашборд',
    'nav.director': 'Директор',
    'nav.voice': 'Голос',
    'nav.games': 'Игры',
    'nav.settings': 'Настройки',
    'shell.coreStatus': 'СОСТОЯНИЕ ЯДРА',
    'shell.coreActive': 'ЯДРО АКТИВНО',
    'settings.eyebrow': 'ПАМЯТЬ И ИНТЕРФЕЙС',
    'settings.title': 'Настройки',
    'settings.lead': 'Выберите место для хроник, язык интерфейса и правила хранения временного аудио.',
    'settings.interface': 'Интерфейс и аудио',
    'settings.language': 'Язык программы',
    'settings.deleteAudio': 'Удалять озвучку после воспроизведения',
    'settings.deleteAudioHint': 'Если выключить, WAV останутся во временном кэше до ручной очистки.',
  },
  en: {
    'nav.overview': 'Overview',
    'nav.dashboard': 'Dashboard',
    'nav.director': 'Director',
    'nav.voice': 'Voice',
    'nav.games': 'Games',
    'nav.settings': 'Settings',
    'shell.coreStatus': 'CORE STATUS',
    'shell.coreActive': 'CORE ACTIVE',
    'settings.eyebrow': 'MEMORY AND INTERFACE',
    'settings.title': 'Settings',
    'settings.lead': 'Choose the chronicle folder, interface language, and temporary-audio policy.',
    'settings.interface': 'Interface and audio',
    'settings.language': 'Application language',
    'settings.deleteAudio': 'Delete narration after playback',
    'settings.deleteAudioHint': 'When disabled, WAV files remain in the temporary cache until manual cleanup.',
  },
};
const viewLabels = {
  ru: { dashboard: 'ДАШБОРД ПОСЕЛЕНИЯ', overview: 'ОБЗОР МИРА', director: 'ДИРЕКТОР СОБЫТИЙ', voice: 'СТУДИЯ ГОЛОСА', integration: 'ИНТЕГРАЦИЯ ИГР', settings: 'НАСТРОЙКИ' },
  en: { dashboard: 'SETTLEMENT DASHBOARD', overview: 'WORLD OVERVIEW', director: 'EVENT DIRECTOR', voice: 'VOICE STUDIO', integration: 'GAME INTEGRATION', settings: 'SETTINGS' },
};
const styleNames = { 'frontier-noir': 'Мрачный фронтир', 'dynasty-drama': 'Драма династии', 'political-fantasy': 'Политическое фэнтези', 'arctic-horror': 'Ледяной ужас', 'epic-chronicle': 'Эпическая хроника', 'space-opera': 'Космическая сага', 'grim-survival': 'Жёсткое выживание', 'absurd-cosmos': 'Абсурдный космос' };
const styleDescriptions = {
  'frontier-noir': 'Сдержанная пограничная хроника: короткие фразы, последствия решений и редкая надежда.',
  'dynasty-drama': 'Большая семейная драма: долг, доверие, наследие и последствия личных решений.',
  'political-fantasy': 'Суровая политическая фэнтези-сага: интриги, борьба домов, верность и цена власти.',
  'arctic-horror': 'Тревожная история изоляции: тишина, неизвестность и нарастающее ощущение угрозы.',
  'epic-chronicle': 'Широкая летопись судьбы поселения, испытаний и поступков, которые останутся в памяти мира.',
  'space-opera': 'Космическая драма об экспедиции, неизвестности и человеческой стойкости.',
  'grim-survival': 'Практичная и честная драма выживания: трудные решения, цена ресурсов и редкая передышка.',
  'absurd-cosmos': 'Тёплая абсурдная фантастика: странности мира, ирония и человечность без разрушения атмосферы.',
};
const categoryNames = { relief: 'ПЕРЕДЫШКА', social: 'СОЦИАЛЬНОЕ', mystery: 'ТАЙНА', threat: 'УГРОЗА', disaster: 'КАТАСТРОФА' };
const openAiModels = [
  ['gpt-5.6-sol', 'GPT-5.6 Sol · качество'], ['gpt-5.6-terra', 'GPT-5.6 Terra · баланс'], ['gpt-5.6-luna', 'GPT-5.6 Luna · скорость'],
];

document.addEventListener('DOMContentLoaded', () => {
  applyLanguage(localStorage.getItem('world-core-language') || 'ru');
  bindNavigation();
  bindProjects();
  bindDirector();
  bindVoiceStudio();
  bindInstaller();
  bindStorageSettings();
  bindGeneralActions();
  refreshAll();
  setInterval(refreshRuntime, 3000);
  setInterval(refreshIntegrations, 20000);
});

function bindNavigation() {
  document.querySelectorAll('[data-view]').forEach((button) => button.addEventListener('click', () => activateView(button.dataset.view)));
  document.querySelectorAll('[data-jump]').forEach((button) => button.addEventListener('click', () => activateView(button.dataset.jump)));
}

function activateView(view) {
  document.querySelectorAll('.nav-item').forEach((button) => button.classList.toggle('active', button.dataset.view === view));
  document.querySelectorAll('[data-view-panel]').forEach((panel) => panel.classList.toggle('active', panel.dataset.viewPanel === view));
  const labels = viewLabels[appState.language] || viewLabels.ru;
  setText('#currentViewLabel', labels[view] || labels.overview);
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function bindProjects() {
  const projectSelect = document.querySelector('#projectSelect');
  projectSelect?.addEventListener('change', async (event) => {
    try {
      await api('/api/projects/select', { method: 'POST', body: { projectId: event.target.value } });
      appState.currentDecision = null;
      await refreshAll();
      showToast('Проект переключён', 'Хроника и состояние поселения загружены.');
    } catch (error) { showToast('Не удалось открыть проект', error.message, true); }
  });

  document.querySelector('#newProjectButton')?.addEventListener('click', async () => {
    const name = window.prompt('Название нового поселения:', 'Новое поселение');
    if (!name?.trim()) return;
    try {
      await api('/api/projects', { method: 'POST', body: { name: name.trim() } });
      appState.currentDecision = null;
      await refreshAll();
      showToast('Поселение создано', 'Для него заведены отдельная хроника, события и память мира.');
    } catch (error) { showToast('Проект не создан', error.message, true); }
  });

  document.querySelector('#openChronicleButton')?.addEventListener('click', async () => {
    try {
      const result = await api('/api/projects/chronicle');
      if (window.mythosDesktop) await window.mythosDesktop.openPath(result.path);
      else navigator.clipboard?.writeText(result.path);
      showToast('Файл хроники', result.path);
    } catch (error) { showToast('Хроника недоступна', error.message, true); }
  });
}

function bindGeneralActions() {
  document.querySelector('#refreshButton').addEventListener('click', async () => {
    await refreshAll();
    showToast('Состояние обновлено', 'Ядро, проекты и игровые адаптеры синхронизированы.');
  });
  document.querySelector('#quickNarrate').addEventListener('click', async (event) => {
    const latest = appState.currentDecision || appState.runtime?.history?.[0];
    if (!latest?.narration) return showToast('Нечего озвучивать', 'В хронике пока нет реплики рассказчика.', true);
    await speak(latest.narration, event.currentTarget);
  });
}

async function refreshAll() {
  await Promise.all([refreshHealth(), refreshProjects(), refreshVoiceCatalog(), refreshIntegrations(), refreshStorage()]);
  await refreshRuntime();
}

async function refreshHealth() {
  try {
    const health = await api('/api/health');
    appState.health = health;
    setText('#sidebarStatus', health.provider === 'ollama' ? 'MAN.AI подключён' : (health.provider === 'openai' ? 'OpenAI подключён' : 'Автономный режим'));
    setText('#modelLabel', shortModel(health.model));
    setText('#aiModeBadge', health.provider === 'ollama' ? 'MAN.AI / LOCAL' : (health.provider === 'openai' ? 'OPENAI + FALLBACK' : 'АВТОНОМНЫЙ'));
    document.querySelector('#useAiToggle').disabled = !health.aiConfigured;
    if (!health.aiConfigured) document.querySelector('#useAiToggle').checked = false;
    refreshProviderModels();
  } catch (error) {
    setText('#sidebarStatus', 'Связь потеряна');
    showToast('Ядро недоступно', error.message, true);
  }
}

async function refreshProjects() {
  try {
    const result = await api('/api/projects');
    appState.projects = result;
    const select = document.querySelector('#projectSelect');
    if (select) {
      select.innerHTML = result.projects.map((project) => `<option value="${escapeHtml(project.id)}">${escapeHtml(project.name)} · ${project.eventCount || 0}</option>`).join('');
      select.value = result.activeProjectId;
    }
    applyProjectSettings(result.active?.settings || {});
  } catch { /* health check shows connection errors */ }
}

async function refreshRuntime() {
  try {
    const runtime = await api('/api/state');
    appState.runtime = runtime;
    if (runtime.project?.id && appState.projects?.activeProjectId !== runtime.project.id) await refreshProjects();
    renderLiveState(runtime.liveState);
    const liveTelemetry = runtime.liveState?.connected ? runtime.telemetry : null;
    renderTelemetry(liveTelemetry);
    renderDirectorLiveState(liveTelemetry, runtime.liveState);
    renderHistory(runtime.history || []);
    renderWorldEvents(runtime.liveState?.connected ? (runtime.worldEvents || []) : []);
    renderDashboard(runtime);
    renderGameDashboard(runtime);
    if (runtime.history?.length && appState.currentDecision?.eventId !== runtime.history[0].eventId) {
      appState.currentDecision = runtime.history[0];
      renderDecision(runtime.history[0], false);
    }
  } catch { /* polling stays silent */ }
}

async function refreshVoiceCatalog() {
  try {
    appState.voiceCatalog = await api('/api/voice/catalog');
    for (const engine of appState.voiceCatalog.engines || []) {
      const option = document.querySelector(`#voiceEngineSelect option[value="${engine.id}"]`);
      if (option) {
        option.disabled = !engine.available;
        if (!engine.available) option.textContent = `${option.textContent.replace(' · недоступно', '')} · недоступно`;
      }
    }
    configureVoiceOptions();
  } catch { loadSystemVoices(); }
}

async function refreshIntegrations() {
  try {
    appState.integrations = await api('/api/integrations/detect');
    const selected = appState.integrations[appState.selectedGame];
    if (selected && !document.querySelector('#gamePathInput').value) document.querySelector('#gamePathInput').value = selected.gamePath || '';
    if (appState.integrations.norland && !document.querySelector('#norlandDataInput').value) document.querySelector('#norlandDataInput').value = appState.integrations.norland.dataPath || '';
    updateGameStatusCards();
    renderGameDashboard(appState.runtime || {});
  } catch { /* optional */ }
}

async function refreshStorage() {
  try {
    const storage = await api('/api/storage');
    appState.storage = storage;
    const pathInput = document.querySelector('#historyPathInput');
    if (pathInput && pathInput.dataset.pending !== 'true') pathInput.value = storage.dataDirectory || '';
    setText('#storageTotalValue', formatBytes(storage.totalBytes));
    setText('#storageProjectCount', pluralProjects(storage.projectCount || 0));
    setText('#storageHistoryValue', formatBytes(storage.historyBytes));
    setText('#storageCacheValue', formatBytes(storage.cacheBytes));
    setText('#storageCacheFiles', `${storage.cacheFiles || 0} временных файлов`);
    setText('#activeStorageProject', storage.activeProjectName || '—');
    setText('#activeHistoryValue', `${formatBytes(storage.activeHistoryBytes)} · текущая история`);
    const total = Math.max(1, Number(storage.totalBytes || 0));
    setStorageBar('#storageHistoryBar', Number(storage.historyBytes || 0) / total * 100);
    setStorageBar('#storageCacheBar', Number(storage.cacheBytes || 0) / total * 100);
  } catch { /* settings remain available after the next refresh */ }
}

function renderTelemetry(telemetry) {
  if (!telemetry) return clearLiveTelemetry();
  setText('#colonyName', telemetry.colonyName || '—');
  setText('#moodValue', hasNumber(telemetry.mood) ? `${telemetry.mood}%` : '—');
  setText('#pressureValue', hasNumber(telemetry.storytellerPressure) ? `${telemetry.storytellerPressure}%` : '—');
  setText('#threatValue', hasNumber(telemetry.threats) ? `${Math.min(5, telemetry.threats)}/5` : '—');
  setText('#seasonValue', telemetry.season || '—');
  setText('#colonistsValue', hasNumber(telemetry.colonists) ? telemetry.colonists : '—');
  setText('#wealthValue', hasNumber(telemetry.wealth) ? formatWealth(telemetry.wealth) : '—');
  setText('#foodValue', hasNumber(telemetry.foodDays) ? `${telemetry.foodDays} д.` : '—');
  setText('#injuriesValue', hasNumber(telemetry.injuries) ? telemetry.injuries : '—');
  setText('#temperatureValue', hasNumber(telemetry.temperature) ? `${telemetry.temperature}°C` : '—');
  setText('#biomeValue', telemetry.biome || telemetry.mapName || '—');
  setText('#prisonersValue', hasNumber(telemetry.prisoners) ? telemetry.prisoners : '—');
  setText('#animalsValue', hasNumber(telemetry.animals) ? telemetry.animals : '—');
  setText('#downedValue', hasNumber(telemetry.downed) ? telemetry.downed : '—');
  setText('#breakRisksValue', hasNumber(telemetry.mentalBreakRisks) ? telemetry.mentalBreakRisks : '—');
  setText('#colonistsNote', `${telemetry.downed || 0} без сознания · ${telemetry.mentalBreakRisks || 0} в зоне риска`);
  document.querySelector('#moodMeter').style.width = `${telemetry.mood}%`;
  document.querySelector('#pressureMeter').style.width = `${telemetry.storytellerPressure}%`;
  document.querySelectorAll('#threatDots i').forEach((dot, index) => dot.classList.toggle('active', index < Math.min(5, telemetry.threats)));
  const cycle = Math.max(1, Math.floor((Date.now() - new Date(appState.runtime?.startedAt || Date.now()).getTime()) / 60000));
  setText('#cycleId', String(cycle).padStart(4, '0'));
  setText('#confidenceValue', `${Math.max(61, Math.min(96, 93 - telemetry.threats * 3))}%`);
  renderColonists(telemetry.colonistDetails || []);
  renderGameEvents(telemetry.recentGameEvents || []);
  syncTelemetryForm(telemetry);
}

function clearLiveTelemetry() {
  ['#colonyName', '#moodValue', '#pressureValue', '#threatValue', '#seasonValue', '#colonistsValue', '#wealthValue', '#foodValue', '#injuriesValue', '#temperatureValue', '#biomeValue', '#prisonersValue', '#animalsValue', '#downedValue', '#breakRisksValue'].forEach((selector) => setText(selector, '—'));
  setText('#colonistsNote', 'ожидание игры');
  setText('#cycleId', '—');
  setText('#confidenceValue', '—');
  document.querySelector('#moodMeter').style.width = '0%';
  document.querySelector('#pressureMeter').style.width = '0%';
  document.querySelectorAll('#threatDots i').forEach((dot) => dot.classList.remove('active'));
  renderColonists([]);
  renderGameEvents([]);
  syncTelemetryForm(null);
}

function renderLiveState(live = {}) {
  const connected = Boolean(live.connected);
  const label = document.querySelector('#liveStatus');
  if (label) {
    label.classList.toggle('offline', !connected);
    label.lastChild.textContent = connected ? ` ${live.game || 'ИГРА'} · LIVE` : ' ОЖИДАНИЕ ИГРЫ';
  }
  const lastSeen = live.lastSeenAt ? new Date(live.lastSeenAt) : null;
  setText('#summaryUpdated', connected && lastSeen ? `обновлено ${lastSeen.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}` : 'нет подключения');
}

function renderColonists(colonists) {
  const target = document.querySelector('#colonistRoster');
  if (!target) return;
  if (!colonists.length) {
    target.className = 'colonist-roster empty';
    target.textContent = 'Данные жителей появятся после текущего снимка RimWorld.';
    return;
  }
  target.className = 'colonist-roster';
  target.innerHTML = colonists.map((pawn) => {
    const conditions = (pawn.conditions || []).slice(0, 3).join(' · ');
    const relationships = (pawn.relationships || []).slice(0, 3).join(' · ');
    return `<article class="colonist-card${pawn.downed || pawn.mood < 30 || conditions ? ' risk' : ''}"><b>${escapeHtml(pawn.name)}</b><strong>${Number(pawn.mood) || 0}%</strong><p>${escapeHtml(pawn.health || 'Стабильно')} · ${escapeHtml(pawn.job || 'Нет задачи')}<br>Еда ${Number(pawn.food) || 0}% · отдых ${Number(pawn.rest) || 0}%${pawn.mentalState ? ` · ${escapeHtml(pawn.mentalState)}` : ''}${conditions ? `<br><span class="colonist-detail medical">Здоровье: ${escapeHtml(conditions)}</span>` : ''}${relationships ? `<br><span class="colonist-detail social">Связи: ${escapeHtml(relationships)}</span>` : ''}</p></article>`;
  }).join('');
}

function renderGameEvents(events) {
  const target = document.querySelector('#gameEventFeed');
  if (!target) return;
  if (!events.length) {
    target.className = 'game-event-feed empty';
    target.textContent = 'Новых событий после загрузки пока нет.';
    return;
  }
  target.className = 'game-event-feed';
  target.innerHTML = events.slice(-8).reverse().map((event) => `<article class="game-event"><b>${escapeHtml(event.label || 'Событие')}</b><p>${escapeHtml(event.text)}</p></article>`).join('');
}

function renderWorldEvents(events) {
  const target = document.querySelector('#worldEventChain');
  if (!target) return;
  if (!events.length) {
    target.className = 'world-event-chain empty';
    target.textContent = 'После загрузки сохранения старые факты будут отмечены как исходное состояние, а новые появятся здесь.';
    return;
  }
  target.className = 'world-event-chain';
  target.innerHTML = events.slice(0, 24).map((event) => {
    const actors = (event.actors || []).join(' · ');
    const clock = event.at ? formatTime(event.at) : (event.tick ? `тик ${event.tick}` : 'сейчас');
    return `<article class="world-chain-event ${escapeHtml(event.severity || 'info')}" title="${escapeHtml(event.text)}"><span class="world-chain-dot"></span><small>${escapeHtml(worldEventType(event.type))}</small><b>${escapeHtml(event.label || 'Событие')}</b><p>${escapeHtml(event.text)}</p>${actors ? `<em>${escapeHtml(actors)}</em>` : ''}<time>${escapeHtml(clock)}</time></article>`;
  }).join('');
}

function renderDashboard(runtime = {}) {
  const telemetry = runtime.telemetry || {};
  const live = runtime.liveState || {};
  const events = runtime.worldEvents || [];
  const history = runtime.history || [];
  const connected = Boolean(live.connected);
  const colonists = connected ? (telemetry.colonistDetails || []) : [];
  const lastSeen = live.lastSeenAt ? new Date(live.lastSeenAt) : null;
  const downed = Number(telemetry.downed || colonists.filter((pawn) => pawn.downed).length || 0);
  const mentalRisk = Number(telemetry.mentalBreakRisks || colonists.filter((pawn) => Number(pawn.mood) < 30 || pawn.mentalState).length || 0);
  const riskCount = colonists.filter(isColonistAtRisk).length;

  setText('#dashboardConnectionState', connected ? `${live.game || 'ИГРА'} · LIVE` : 'ОЖИДАНИЕ ИГРЫ');
  setText('#dashboardUpdatedAt', connected && lastSeen && !Number.isNaN(lastSeen.getTime()) ? `обновлено ${lastSeen.toLocaleTimeString('ru-RU')}` : 'данные не получены');
  document.querySelector('#dashboardLiveBadge')?.classList.toggle('offline', !connected);
  setText('#dashboardColonistsValue', connected && hasNumber(telemetry.colonists) ? telemetry.colonists : '—');
  setText('#dashboardColonistsStatus', connected ? `${downed} без сознания · ${mentalRisk} риск срыва` : 'нет данных');
  setText('#dashboardMoodValue', connected && hasNumber(telemetry.mood) ? `${telemetry.mood}%` : '—');
  setText('#dashboardFoodValue', connected && hasNumber(telemetry.foodDays) ? `${telemetry.foodDays} д.` : '—');
  setText('#dashboardInjuriesValue', connected && hasNumber(telemetry.injuries) ? telemetry.injuries : '—');
  setText('#dashboardThreatsValue', connected && hasNumber(telemetry.threats) ? telemetry.threats : '—');
  setText('#dashboardThreatsStatus', connected ? threatLabel(telemetry.threats) : 'обстановка неизвестна');
  setText('#dashboardWealthValue', connected && hasNumber(telemetry.wealth) ? formatWealth(telemetry.wealth) : '—');
  setDashboardMeter('#dashboardMoodMeter', connected ? telemetry.mood : 0);
  setText('#dashboardRiskCount', connected ? `${riskCount} в зоне риска` : 'ожидание игры');
  renderDashboardResidents(colonists);
  renderDashboardEvents(connected ? events : [], connected);
  renderDashboardSystems(runtime, history.length);

  const pressure = connected && hasNumber(telemetry.storytellerPressure) ? Number(telemetry.storytellerPressure) : 0;
  const mood = connected && hasNumber(telemetry.mood) ? Number(telemetry.mood) : 0;
  setText('#dashboardPressureValue', connected ? `${pressure}%` : '—');
  setText('#dashboardStoryMoodValue', connected ? `${mood}%` : '—');
  setDashboardMeter('#dashboardPressureMeter', pressure);
  setDashboardMeter('#dashboardStoryMoodMeter', mood);
  const lastStory = history[0];
  setText('#dashboardLastStoryTitle', lastStory?.title || 'История ещё не начала новую главу');
  setText('#dashboardLastStoryText', lastStory?.narration || 'Ядро ждёт событий текущей игровой сессии.');
}

function renderGameDashboard(runtime = {}) {
  const selectedNorland = appState.selectedGame === 'norland';
  const selectedName = selectedNorland ? 'Norland' : 'RimWorld';
  const activeGame = String(runtime.analytics?.game || runtime.liveState?.game || runtime.project?.game || '').toLowerCase();
  const matches = selectedNorland ? activeGame.includes('norland') : activeGame.includes('rimworld');
  const connected = Boolean(runtime.liveState?.connected && matches);
  const fallbackObservations = selectedNorland ? (appState.integrations?.norland?.lastObservations || []) : [];
  const analytics = connected ? (matches ? runtime.analytics : (selectedNorland ? buildNorlandObserverAnalytics(fallbackObservations) : null)) : null;
  const selectedWorldEvents = connected ? (matches ? (runtime.worldEvents || []) : fallbackObservations) : [];
  const liveBadge = document.querySelector('#gameDashboardLive');
  liveBadge?.classList.toggle('offline', !connected);
  setText('#gameDashboardKicker', `${selectedName.toUpperCase()} · ${selectedNorland ? 'НАБЛЮДАТЕЛЬ' : 'ЖИВЫЕ ДАННЫЕ'}`);
  setText('#gameDashboardTitle', `Дашборд ${selectedName}`);
  setText('#gameDashboardLive b', connected ? 'LIVE' : 'ОЖИДАНИЕ');
  setText('#gameDashboardCoverage', analytics?.coverage || (selectedNorland
    ? 'После подключения наблюдателя здесь появятся диалоги, личные события и доступные связи персонажей. Точные экономика и симпатии недоступны без API Norland.'
    : 'После включения MYTHOS-мода здесь появятся экономика, состояние жителей и точная сеть их отношений.'));

  if (selectedNorland) renderNorlandGameStats(analytics, runtime);
  else renderRimWorldGameStats(analytics);
  renderGameTrend(analytics, selectedNorland, selectedWorldEvents);
  renderRelationshipGraph(analytics?.relationships || { nodes: [], edges: [] }, selectedNorland);
  renderNpcLife(analytics?.npcLife || { total: 0, breakdown: {}, events: [] }, selectedNorland);
}

function renderRimWorldGameStats(analytics) {
  const economy = analytics?.economy;
  const colony = analytics?.colony;
  const relations = analytics?.relationships;
  const available = Boolean(analytics?.available && colony);
  setGameStat(1, 'БОГАТСТВО', economy?.available ? formatWealth(economy.wealth) : '—', economy?.available ? `${formatSignedWealth(economy.wealthDelta)} за окно` : 'ждём снимки мода');
  setGameStat(2, 'ЭКОНОМИЧЕСКИЙ РОСТ', economy?.available ? formatSignedPercent(economy.wealthPercent) : '—', economy?.available ? `${analytics.trend?.length || 0} точек наблюдения` : 'нет динамики');
  setGameStat(3, 'НАСЕЛЕНИЕ', available ? colony.population : '—', economy?.available ? `${formatSignedNumber(economy.populationDelta)} жителей` : 'текущий состав');
  setGameStat(4, 'ЗАПАС ЕДЫ', available ? `${colony.foodDays} д.` : '—', economy?.available ? `${formatSignedNumber(economy.foodDelta)} дней` : 'нет данных');
  setGameStat(5, 'ЗДОРОВЬЕ', available ? `${colony.healthIndex}%` : '—', available ? `${colony.injuries} травм · ${colony.threats} угроз` : 'индекс устойчивости');
  setGameStat(6, 'СОЦИАЛЬНЫЙ КЛИМАТ', relations?.edges?.length ? formatSignedNumber(relations.averageOpinion) : '—', relations?.edges?.length ? `${relations.positive} тёплых · ${relations.negative} конфликтных` : 'ждём мнения жителей');
}

function renderNorlandGameStats(analytics, runtime) {
  if (!runtime.liveState?.connected || !analytics) {
    setGameStat(1, 'НАБЛЮДЕНИЯ', '—', 'ждём запущенную игру');
    setGameStat(2, 'ДИАЛОГИ', '—', 'ждём запущенную игру');
    setGameStat(3, 'СОБЫТИЯ ЖИЗНИ', '—', 'ждём запущенную игру');
    setGameStat(4, 'ПЕРСОНАЖИ', '—', 'ждём запущенную игру');
    setGameStat(5, 'СОЦИАЛЬНЫЕ СВЯЗИ', '—', 'ждём запущенную игру');
    setGameStat(6, 'ИСТОЧНИКИ', '—', 'наблюдатель не активен');
    return;
  }
  const fallback = appState.integrations?.norland?.lastObservations || [];
  const events = analytics?.npcLife?.events?.length ? analytics.npcLife.events : fallback;
  const breakdown = analytics?.npcLife?.breakdown || countNpcEventTypes(events);
  const relations = analytics?.relationships || { nodes: [], edges: [] };
  const sources = new Set(events.map((event) => event.source).filter(Boolean));
  setGameStat(1, 'НАБЛЮДЕНИЯ', events.length || '—', events.length ? 'новые факты текущего мира' : 'ждём изменения сохранения');
  setGameStat(2, 'ДИАЛОГИ', breakdown.dialogue || '—', 'разговоры персонажей');
  setGameStat(3, 'СОБЫТИЯ ЖИЗНИ', Number(breakdown.life || 0) + Number(breakdown.health || 0), 'болезни, свадьбы, потери');
  setGameStat(4, 'ПЕРСОНАЖИ', relations.nodes?.length || '—', 'распознаны в событиях');
  setGameStat(5, 'СОЦИАЛЬНЫЕ СВЯЗИ', relations.edges?.length || '—', 'по совместным событиям');
  setGameStat(6, 'ИСТОЧНИКИ', sources.size || (runtime.liveState?.connected ? 1 : '—'), sources.size ? [...sources].slice(0, 2).join(' · ') : 'сохранение + журналы');
}

function buildNorlandObserverAnalytics(observations) {
  const events = (observations || []).map((event) => ({
    ...event,
    label: event.label || (event.type === 'dialogue' ? 'Разговор персонажей' : (event.type === 'social-relation' ? 'Отношения персонажей' : (event.type === 'life-event' ? 'Событие из жизни' : 'Наблюдение Norland'))),
  }));
  const nodes = new Map(), edges = new Map();
  events.forEach((event) => {
    const actors = [...new Set(event.actors || [])].slice(0, 2);
    actors.forEach((name) => {
      const id = `actor:${String(name).toLowerCase()}`;
      const node = nodes.get(id) || { id, name, observed: true, mentions: 0 };
      node.mentions += 1;
      nodes.set(id, node);
    });
    if (actors.length === 2) {
      const ids = actors.map((name) => `actor:${String(name).toLowerCase()}`).sort();
      const key = ids.join('|');
      const edge = edges.get(key) || { id: key, source: ids[0], target: ids[1], opinion: 0, relation: event.label, observations: 0 };
      edge.observations += 1;
      edges.set(key, edge);
    }
  });
  return {
    game: 'Norland', available: events.length > 0, trend: [],
    relationships: { exact: false, nodes: [...nodes.values()], edges: [...edges.values()], averageOpinion: 0, positive: 0, negative: 0 },
    npcLife: { total: events.length, breakdown: countNpcEventTypes(events), events: [...events].reverse() },
    coverage: 'Наблюдаемые логи и новые строки сохранения; экономика и точные числовые мнения недоступны без API игры.',
  };
}

function setGameStat(index, label, valueToSet, detail) {
  setText(`#gameStatLabel${index}`, label);
  setText(`#gameStatValue${index}`, valueToSet);
  setText(`#gameStatDelta${index}`, detail);
}

function renderGameTrend(analytics, norland, worldEvents) {
  const chart = document.querySelector('#gameEconomyChart');
  const empty = document.querySelector('#gameChartEmpty');
  if (!chart || !empty) return;
  const source = norland
    ? [...(analytics?.npcLife?.events || worldEvents || [])].reverse().map((event, index) => ({ at: event.at, value: index + 1 }))
    : (analytics?.trend || []).map((sample) => ({ at: sample.at, value: Number(sample.wealth || 0) }));
  const points = source.filter((sample) => Number.isFinite(sample.value)).slice(-120);
  setText('#gameChartKicker', norland ? 'АКТИВНОСТЬ МИРА' : 'ЭКОНОМИКА');
  setText('#gameChartTitle', norland ? 'Поток наблюдаемых событий' : 'Динамика богатства');
  setText('#gameChartLegend', norland ? 'накопление новых фактов' : 'богатство поселения');
  setText('#gameChartWindow', norland ? `${points.length} наблюдений` : 'до 120 снимков');
  chart.replaceChildren();
  empty.classList.toggle('hidden', points.length > 0);
  if (!points.length) {
    setText('#gameChartRange', '—');
    return;
  }
  const width = 720, height = 230, left = 42, right = 18, top = 18, bottom = 28;
  const values = points.map((point) => point.value);
  const min = Math.min(...values), max = Math.max(...values), span = Math.max(1, max - min);
  for (let row = 0; row < 5; row += 1) {
    const y = top + (height - top - bottom) / 4 * row;
    chart.append(svgElement('line', { x1: left, y1: y, x2: width - right, y2: y, class: 'chart-grid-line' }));
  }
  const coordinates = points.map((point, index) => ({
    x: points.length === 1 ? width / 2 : left + index / (points.length - 1) * (width - left - right),
    y: top + (max - point.value) / span * (height - top - bottom),
  }));
  const linePath = coordinates.map((point, index) => `${index ? 'L' : 'M'}${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L${coordinates[coordinates.length - 1].x.toFixed(1)},${height - bottom} L${coordinates[0].x.toFixed(1)},${height - bottom} Z`;
  chart.append(svgElement('path', { d: areaPath, class: 'game-chart-area' }));
  chart.append(svgElement('path', { d: linePath, class: 'game-chart-line' }));
  const marker = svgElement('circle', { cx: coordinates[coordinates.length - 1].x, cy: coordinates[coordinates.length - 1].y, r: 5, class: 'game-chart-marker' });
  marker.append(svgElement('title', {}, norland ? `${max} событий` : formatWealth(max)));
  chart.append(marker);
  const maxText = svgElement('text', { x: 4, y: top + 4, class: 'chart-axis-label' }, norland ? String(max) : formatWealth(max));
  const minText = svgElement('text', { x: 4, y: height - bottom + 4, class: 'chart-axis-label' }, norland ? String(min) : formatWealth(min));
  chart.append(maxText, minText);
  setText('#gameChartRange', `${norland ? min : formatWealth(min)} → ${norland ? max : formatWealth(max)}`);
}

function renderRelationshipGraph(relationships, norland) {
  const chart = document.querySelector('#relationshipGraph');
  const empty = document.querySelector('#relationshipGraphEmpty');
  const ranking = document.querySelector('#relationshipRanking');
  if (!chart || !empty || !ranking) return;
  const allNodes = Array.isArray(relationships.nodes) ? relationships.nodes : [];
  const allEdges = Array.isArray(relationships.edges) ? relationships.edges : [];
  const degree = new Map(allNodes.map((node) => [node.id, Number(node.mentions || 0)]));
  allEdges.forEach((edge) => {
    degree.set(edge.source, (degree.get(edge.source) || 0) + 1 + Math.abs(Number(edge.opinion || 0)) / 100);
    degree.set(edge.target, (degree.get(edge.target) || 0) + 1 + Math.abs(Number(edge.opinion || 0)) / 100);
  });
  const nodes = [...allNodes].sort((a, b) => (degree.get(b.id) || 0) - (degree.get(a.id) || 0)).slice(0, 14);
  const included = new Set(nodes.map((node) => node.id));
  const edges = allEdges.filter((edge) => included.has(edge.source) && included.has(edge.target)).slice(0, 36);
  chart.replaceChildren();
  empty.classList.toggle('hidden', nodes.length > 0);
  setText('#relationshipGraphMode', norland || !relationships.exact ? 'по наблюдаемым событиям' : 'точные мнения RimWorld');
  if (!nodes.length) {
    ranking.innerHTML = '';
    return;
  }
  const centerX = 360, centerY = 184, radius = nodes.length < 5 ? 105 : 145;
  const positions = new Map(nodes.map((node, index) => [node.id, {
    x: nodes.length === 1 ? centerX : centerX + Math.cos(index / nodes.length * Math.PI * 2 - Math.PI / 2) * radius,
    y: nodes.length === 1 ? centerY : centerY + Math.sin(index / nodes.length * Math.PI * 2 - Math.PI / 2) * radius,
  }]));
  for (const edge of edges) {
    const from = positions.get(edge.source), to = positions.get(edge.target);
    if (!from || !to) continue;
    const opinion = Number(edge.opinion || 0);
    const line = svgElement('line', {
      x1: from.x, y1: from.y, x2: to.x, y2: to.y,
      class: `relationship-edge ${opinion >= 20 ? 'positive' : (opinion <= -20 ? 'negative' : 'neutral')}`,
      'stroke-width': Math.min(5, 1.1 + Math.abs(opinion) / 28),
    });
    line.append(svgElement('title', {}, `${relationshipNodeName(nodes, edge.source)} ↔ ${relationshipNodeName(nodes, edge.target)}: ${formatSignedNumber(opinion)}${edge.relation ? ` · ${edge.relation}` : ''}`));
    chart.append(line);
    if (Math.abs(opinion) >= 20) chart.append(svgElement('text', { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 - 4, class: 'relationship-edge-label' }, formatSignedNumber(opinion)));
  }
  for (const node of nodes) {
    const point = positions.get(node.id);
    const group = svgElement('g', { transform: `translate(${point.x},${point.y})`, class: `relationship-node${Number(node.mood || 100) < 35 ? ' risk' : ''}` });
    group.append(svgElement('circle', { r: 24 }));
    group.append(svgElement('text', { y: 5, class: 'relationship-initial' }, initials(node.name)));
    group.append(svgElement('text', { y: 42, class: 'relationship-name' }, truncate(node.name, 16)));
    group.append(svgElement('title', {}, `${node.name}${node.mood ? ` · настроение ${node.mood}%` : ''}${node.health ? ` · ${node.health}` : ''}`));
    chart.append(group);
  }
  ranking.innerHTML = [...edges].sort((a, b) => Math.abs(Number(b.opinion || 0)) - Math.abs(Number(a.opinion || 0))).slice(0, 6).map((edge) => {
    const opinion = Number(edge.opinion || 0);
    const tone = opinion >= 20 ? 'positive' : (opinion <= -20 ? 'negative' : 'neutral');
    return `<span class="${tone}"><b>${escapeHtml(relationshipNodeName(nodes, edge.source))} ↔ ${escapeHtml(relationshipNodeName(nodes, edge.target))}</b><em>${formatSignedNumber(opinion)}</em><small>${escapeHtml(edge.relation || (norland ? `${edge.observations || 1} совместных событий` : 'обычное мнение'))}</small></span>`;
  }).join('');
}

function renderNpcLife(npcLife, norland) {
  const events = Array.isArray(npcLife.events) ? npcLife.events : [];
  const breakdown = npcLife.breakdown || countNpcEventTypes(events);
  setText('#npcLifeSummary', `${npcLife.total || events.length} событий`);
  const summary = document.querySelector('#npcLifeBreakdown');
  if (summary) summary.innerHTML = `<span><small>ДИАЛОГИ</small><b>${breakdown.dialogue || 0}</b></span><span><small>ОТНОШЕНИЯ</small><b>${breakdown.social || 0}</b></span><span><small>ЗДОРОВЬЕ</small><b>${breakdown.health || 0}</b></span><span><small>ПСИХИКА</small><b>${breakdown.mental || 0}</b></span><span><small>ЖИЗНЬ</small><b>${breakdown.life || 0}</b></span>`;
  const target = document.querySelector('#npcLifeFeed');
  if (!target) return;
  if (!events.length) {
    target.className = 'npc-life-feed empty';
    target.textContent = norland ? 'Наблюдатель ждёт новых разговоров и изменений сохранения Norland.' : 'Мод ждёт новых событий персонажей после точки загрузки.';
    return;
  }
  target.className = 'npc-life-feed';
  target.innerHTML = events.slice(0, 12).map((event) => {
    const actors = (event.actors || []).join(' · ');
    const roles = event.speaker && event.listener ? `${event.speaker} → ${event.listener}` : actors;
    return `<article class="${escapeHtml(event.severity || 'info')}"><span></span><div><small>${escapeHtml(worldEventType(event.type))} · ${escapeHtml(event.at ? formatTime(event.at) : 'сейчас')}</small><b>${escapeHtml(event.label || 'Событие персонажа')}</b><p>${escapeHtml(event.text || '')}</p>${roles ? `<em>${escapeHtml(roles)}</em>` : ''}</div></article>`;
  }).join('');
}

function countNpcEventTypes(events) {
  const result = { health: 0, social: 0, dialogue: 0, life: 0, mental: 0 };
  for (const event of events || []) {
    if (['health-condition', 'medical-incident', 'pawn-downed'].includes(event.type)) result.health += 1;
    else if (['social-relation', 'social-shift'].includes(event.type)) result.social += 1;
    else if (event.type === 'dialogue') result.dialogue += 1;
    else if (event.type === 'life-event') result.life += 1;
    else if (['mental-state', 'thought'].includes(event.type)) result.mental += 1;
  }
  return result;
}

function svgElement(name, attributes = {}, textContent = '') {
  const element = document.createElementNS('http://www.w3.org/2000/svg', name);
  Object.entries(attributes).forEach(([key, valueToSet]) => element.setAttribute(key, String(valueToSet)));
  if (textContent !== '') element.textContent = textContent;
  return element;
}

function relationshipNodeName(nodes, id) { return nodes.find((node) => node.id === id)?.name || 'Персонаж'; }
function initials(name) { return String(name || '?').split(/\s+/).slice(0, 2).map((part) => part[0] || '').join('').toUpperCase(); }
function truncate(valueToSet, length) { const source = String(valueToSet || ''); return source.length > length ? `${source.slice(0, length - 1)}…` : source; }
function formatSignedNumber(valueToSet) { const number = Math.round(Number(valueToSet || 0)); return `${number > 0 ? '+' : ''}${number}`; }
function formatSignedPercent(valueToSet) { const number = Number(valueToSet || 0); return `${number > 0 ? '+' : ''}${number.toFixed(1).replace('.', ',')}%`; }
function formatSignedWealth(valueToSet) { const number = Number(valueToSet || 0); return `${number > 0 ? '+' : (number < 0 ? '−' : '')}${formatWealth(Math.abs(number))}`; }

function renderDashboardResidents(colonists) {
  const target = document.querySelector('#dashboardResidents');
  if (!target) return;
  if (!colonists.length) {
    target.className = 'dashboard-resident-list empty';
    target.textContent = 'Ждём текущий снимок жителей из игры.';
    return;
  }
  const sorted = [...colonists].sort((a, b) => Number(isColonistAtRisk(b)) - Number(isColonistAtRisk(a)) || Number(a.mood || 0) - Number(b.mood || 0));
  target.className = 'dashboard-resident-list';
  target.innerHTML = sorted.slice(0, 10).map((pawn) => {
    const atRisk = isColonistAtRisk(pawn);
    const details = [...(pawn.conditions || []).slice(0, 2), ...(pawn.mentalState ? [pawn.mentalState] : [])];
    return `<article class="dashboard-resident${atRisk ? ' risk' : ''}"><span class="resident-avatar">${escapeHtml(String(pawn.name || '?').slice(0, 1).toUpperCase())}</span><div><b>${escapeHtml(pawn.name || 'Неизвестный')}</b><small>${escapeHtml(pawn.job || 'Нет задачи')}</small></div><em>${details.length ? escapeHtml(details.join(' · ')) : escapeHtml(pawn.health || 'Стабильно')}</em><strong>${Number(pawn.mood) || 0}%</strong></article>`;
  }).join('');
}

function renderDashboardEvents(events, connected = true) {
  const target = document.querySelector('#dashboardEvents');
  const summary = document.querySelector('#dashboardEventSummary');
  const groups = { health: 0, social: 0, mental: 0, other: 0 };
  events.forEach((event) => {
    if (['health-condition', 'medical-incident', 'pawn-downed'].includes(event.type)) groups.health += 1;
    else if (['social-relation', 'social-shift', 'dialogue'].includes(event.type)) groups.social += 1;
    else if (['mental-state', 'thought'].includes(event.type)) groups.mental += 1;
    else groups.other += 1;
  });
  const metric = (valueToSet) => connected ? valueToSet : '—';
  if (summary) summary.innerHTML = `<div><small>ЗДОРОВЬЕ</small><b>${metric(groups.health)}</b></div><div><small>ОТНОШЕНИЯ</small><b>${metric(groups.social)}</b></div><div><small>ПСИХИКА</small><b>${metric(groups.mental)}</b></div><div><small>ПРОЧЕЕ</small><b>${metric(groups.other)}</b></div>`;
  if (!target) return;
  if (!events.length) {
    target.className = 'dashboard-event-list empty';
    target.textContent = connected ? 'Новых событий после точки загрузки пока нет.' : 'Подключите игру, чтобы увидеть текущие события.';
    return;
  }
  target.className = 'dashboard-event-list';
  target.innerHTML = events.slice(0, 7).map((event) => {
    const actors = (event.actors || []).join(' · ');
    const clock = event.at ? formatTime(event.at) : (event.tick ? `тик ${event.tick}` : 'сейчас');
    return `<article class="dashboard-event ${escapeHtml(event.severity || 'info')}"><span></span><div><small>${escapeHtml(worldEventType(event.type))} · ${escapeHtml(clock)}</small><b>${escapeHtml(event.label || 'Событие')}</b><p>${escapeHtml(event.text || '')}</p>${actors ? `<em>${escapeHtml(actors)}</em>` : ''}</div></article>`;
  }).join('');
}

function renderDashboardSystems(runtime, historyCount) {
  const live = runtime.liveState || {};
  const gameConnected = Boolean(live.connected);
  const provider = appState.health?.provider || 'offline';
  const voiceEngineId = runtime.project?.settings?.voiceEngine || appState.projects?.active?.settings?.voiceEngine || 'system';
  const voiceEngine = appState.voiceCatalog?.engines?.find((engine) => engine.id === voiceEngineId);
  setText('#dashboardGameStatus', gameConnected ? `${live.game || 'Игра'} передаёт данные` : 'Не подключена');
  setText('#dashboardAiStatus', provider === 'ollama' ? 'MAN.AI · локально' : (provider === 'openai' ? `OpenAI · ${shortModel(appState.health?.model)}` : 'Автономные правила'));
  setText('#dashboardVoiceStatus', voiceEngine ? `${voiceEngine.name}${voiceEngine.available ? ' · готов' : ' · недоступен'}` : 'Системный голос · готов');
  setText('#dashboardMemoryStatus', `${pluralEvents(historyCount)} в хронике`);
  setSystemLight('#dashboardGameLight', gameConnected, false);
  setSystemLight('#dashboardAiLight', Boolean(appState.health), provider === 'offline');
  setSystemLight('#dashboardVoiceLight', voiceEngine ? Boolean(voiceEngine.available) : true, false);
}

function isColonistAtRisk(pawn) {
  return Boolean(pawn.downed || pawn.mentalState || Number(pawn.mood) < 35 || (pawn.conditions || []).length);
}

function setDashboardMeter(selector, valueToSet) {
  const meter = document.querySelector(selector);
  if (meter) meter.style.width = `${Math.max(0, Math.min(100, Number(valueToSet) || 0))}%`;
}

function setSystemLight(selector, active, warning) {
  const light = document.querySelector(selector);
  if (!light) return;
  light.classList.toggle('active', active && !warning);
  light.classList.toggle('warning', active && warning);
}

function threatLabel(valueToSet) {
  const threats = Number(valueToSet || 0);
  if (threats <= 0) return 'угроз не обнаружено';
  if (threats === 1) return 'одна активная угроза';
  if (threats < 4) return 'обстановка напряжённая';
  return 'критическая опасность';
}

function syncTelemetryForm(t) {
  const values = t ? {
    inputColony: t.colonyName || '—',
    inputSeason: t.season || '—',
    inputColonists: hasNumber(t.colonists) ? t.colonists : '—',
    inputMood: hasNumber(t.mood) ? `${t.mood}%` : '—',
    inputWealth: hasNumber(t.wealth) ? formatWealth(t.wealth) : '—',
    inputFood: hasNumber(t.foodDays) ? `${t.foodDays} д.` : '—',
    inputInjuries: hasNumber(t.injuries) ? t.injuries : '—',
    inputThreats: hasNumber(t.threats) ? t.threats : '—',
  } : { inputColony: '—', inputSeason: '—', inputColonists: '—', inputMood: '—', inputWealth: '—', inputFood: '—', inputInjuries: '—', inputThreats: '—' };
  Object.entries(values).forEach(([id, valueToSet]) => setText(`#${id}`, valueToSet));
}

function renderDirectorLiveState(telemetry, live = {}) {
  const connected = Boolean(live.connected && telemetry);
  const badge = document.querySelector('#directorSourceBadge');
  badge?.classList.toggle('offline', !connected);
  setText('#directorSourceBadge', connected ? `${String(live.game || 'ИГРА').toUpperCase()} · LIVE` : 'ИГРА НЕ ПОДКЛЮЧЕНА');
  setText('#directorDataNote', connected
    ? 'Снимок обновляется игровым мостом. Эти значения доступны только для чтения и не отправляются обратно как правки.'
    : 'Поля недоступны для редактирования: единственный источник состояния — подключённая игра.');
  document.querySelector('#generateButton').disabled = !connected;
}

function bindDirector() {
  bindRange(document.querySelector('#tensionRange'), document.querySelector('#tensionOutput'));
  bindRange(document.querySelector('#mercyRange'), document.querySelector('#mercyOutput'));
  document.querySelector('#directorStyle').addEventListener('change', (event) => { appState.style = event.target.value; selectVoicePreset(event.target.value); });
  document.querySelector('#providerSelect').addEventListener('change', refreshProviderModels);
  document.querySelector('#applyDirectorSettings').addEventListener('click', applyDirectorSettings);
  document.querySelectorAll('[data-event-preset]').forEach((button) => button.addEventListener('click', () => selectManualEvent(button.dataset.eventPreset)));
  document.querySelector('#manualEventRequest').addEventListener('input', () => {
    if (appState.manualEventPreset && !document.querySelector('#manualEventRequest').value.trim()) selectManualEvent('');
  });
  document.querySelector('#directorForm').addEventListener('submit', generateDecision);
  document.querySelector('#narrateDecision').addEventListener('click', (event) => { if (appState.currentDecision) speak(appState.currentDecision.narration, event.currentTarget); });
}

async function applyDirectorSettings() {
  const button = document.querySelector('#applyDirectorSettings');
  const label = button.querySelector('.button-state');
  button.disabled = true;
  label.textContent = 'Сохраняю профиль…';
  try {
    await saveVoiceSettings({ throwOnError: true, includeDirector: true });
    showToast('Настройки приняты', `${styleNames[appState.style]} и новый ритм применятся к следующему решению ИИ.`);
  } catch (error) {
    showToast('Настройки не сохранены', error.message, true);
  } finally {
    button.disabled = false;
    label.textContent = 'Принять изменения';
  }
}

function selectManualEvent(preset) {
  appState.manualEventPreset = preset || '';
  document.querySelectorAll('[data-event-preset]').forEach((button) => button.classList.toggle('active', button.dataset.eventPreset === appState.manualEventPreset));
  const selected = document.querySelector(`[data-event-preset="${appState.manualEventPreset}"]`);
  setText('#manualEventSelection', selected?.textContent?.trim().toUpperCase() || 'СВОЙ ЗАПРОС');
}

function refreshProviderModels() {
  const provider = document.querySelector('#providerSelect').value;
  const select = document.querySelector('#modelSelect');
  const current = select.value;
  const values = provider === 'openai' ? openAiModels : [['man-ai:latest', 'MAN.AI · локальная модель']];
  select.innerHTML = values.map(([value, label]) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`).join('');
  if (values.some(([value]) => value === current)) select.value = current;
  select.disabled = provider === 'offline';
}

async function generateDecision(event) {
  event.preventDefault();
  if (!appState.runtime?.liveState?.connected) return showToast('Игра не подключена', 'Ручное событие можно поставить только в текущий запущенный мир.', true);
  const button = document.querySelector('#generateButton');
  const label = button.querySelector('.button-state');
  button.disabled = true; label.textContent = 'Ядро анализирует мир…';
  const provider = document.querySelector('#providerSelect').value;
  const chosenModel = document.querySelector('#modelSelect').value;
  const payload = {
    request: value('#manualEventRequest'),
    preset: appState.manualEventPreset,
    preferences: {
      style: document.querySelector('#directorStyle').value,
      tension: Number(document.querySelector('#tensionRange').value),
      mercy: Number(document.querySelector('#mercyRange').value),
      provider,
      ollamaModel: chosenModel,
      model: chosenModel,
    },
    useAi: document.querySelector('#useAiToggle').checked && provider !== 'offline', source: 'manual-request',
  };
  try {
    const result = await api('/api/director/decide', { method: 'POST', body: payload });
    appState.currentDecision = result.decision;
    renderDecision(result.decision, true);
    await Promise.all([refreshRuntime(), refreshProjects()]);
    showToast(result.decision.title, result.queuedForGame ? 'Событие вписано в хронику и передано игровому мосту.' : 'Событие вписано в хронику как повествовательный такт.', Boolean(result.decision.providerWarning));
  } catch (error) { showToast('Событие не создано', error.message, true); }
  finally { button.disabled = !appState.runtime?.liveState?.connected; label.textContent = 'Сформировать запрошенное событие'; }
}

function renderDecision(decision, animate = true) {
  if (!decision) return;
  document.querySelector('#decisionPlaceholder').classList.add('hidden');
  const content = document.querySelector('#decisionContent'); content.classList.remove('hidden');
  if (animate) content.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 350, easing: 'ease-out' });
  setText('#decisionCategory', categoryNames[decision.category] || 'СОБЫТИЕ');
  setText('#decisionTitle', decision.title); setText('#decisionNarration', decision.narration); setText('#decisionIncident', decision.incidentDef !== 'None' ? decision.incidentDef : (decision.weatherDef && decision.weatherDef !== 'None' ? `ПОГОДА · ${decision.weatherDef}` : 'Повествование'));
  setText('#decisionSeverity', `${decision.severity} / 10`); setText('#decisionDelay', `${decision.delaySeconds} сек.`);
  setText('#nextCategory', categoryNames[decision.category] || 'НОВЫЙ ТАКТ'); setText('#nextTitle', decision.title); setText('#nextNarration', decision.narration);
  document.querySelector('#voiceText').value = decision.narration;
}

function renderHistory(history) {
  setText('#historyCount', pluralEvents(history.length));
  for (const target of [document.querySelector('#overviewTimeline'), document.querySelector('#directorTimeline')]) {
    if (!history.length) { target.className = target.className.includes('tall') ? 'timeline tall empty' : 'timeline empty'; target.textContent = 'Хроника начнётся после первого решения ядра'; continue; }
    target.classList.remove('empty');
    target.innerHTML = history.slice(0, target.id === 'overviewTimeline' ? 3 : 12).map((item) => `<div class="timeline-item"><span class="timeline-symbol ${escapeHtml(item.category)}">${escapeHtml(shortIncident(item.incidentDef))}</span><div class="timeline-copy"><b>${escapeHtml(item.title)}</b><p>${escapeHtml(item.narration)}</p></div><time class="timeline-time">${escapeHtml(formatTime(item.createdAt))}</time></div>`).join('');
  }
}

function bindVoiceStudio() {
  document.querySelectorAll('.preset-card').forEach((card) => card.addEventListener('click', () => {
    selectVoicePreset(card.dataset.style); document.querySelector('#rateRange').value = card.dataset.rate; document.querySelector('#pitchRange').value = card.dataset.pitch;
    if (card.dataset.temperament) document.querySelector('#voiceTemperamentSelect').value = card.dataset.temperament;
    if (value('#voiceEngineSelect') === 'openai') document.querySelector('#voiceModelSelect').value = 'gpt-4o-mini-tts';
    updateVoiceRanges(); saveVoiceSettings(); showToast('Манера рассказчика изменена', `${styleNames[card.dataset.style]} уже действует в запущенной игре.`);
  }));
  document.querySelector('#rateRange').addEventListener('input', updateVoiceRanges);
  document.querySelector('#pitchRange').addEventListener('input', updateVoiceRanges);
  document.querySelector('#rateRange').addEventListener('change', saveVoiceSettings);
  document.querySelector('#pitchRange').addEventListener('change', saveVoiceSettings);
  document.querySelector('#voiceEngineSelect').addEventListener('change', () => { configureVoiceOptions(); saveVoiceSettings(); });
  document.querySelector('#voiceModelSelect').addEventListener('change', saveVoiceSettings);
  document.querySelector('#voiceSelect').addEventListener('change', saveVoiceSettings);
  document.querySelector('#voiceTemperamentSelect').addEventListener('change', saveVoiceSettings);
  document.querySelector('#realtimeVoiceToggle').addEventListener('change', saveVoiceSettings);
  document.querySelector('#autoNarrateToggle').addEventListener('change', saveVoiceSettings);
  document.querySelector('#playVoice').addEventListener('click', (event) => speak(document.querySelector('#voiceText').value, event.currentTarget));
  document.querySelector('#stopVoice').addEventListener('click', stopSpeaking);
  updateVoiceRanges(); loadSystemVoices();
  if ('speechSynthesis' in window) window.speechSynthesis.onvoiceschanged = () => { if (value('#voiceEngineSelect') === 'system') loadSystemVoices(); };
}

function selectVoicePreset(style) {
  appState.style = style;
  document.querySelectorAll('.preset-card').forEach((card) => card.classList.toggle('active', card.dataset.style === style));
  setText('#activeVoiceStyle', styleNames[style] || styleNames['frontier-noir']);
  setText('#profileExplanation', styleDescriptions[style] || styleDescriptions['frontier-noir']);
  document.querySelector('#directorStyle').value = style;
}

function updateVoiceRanges() {
  const rate = document.querySelector('#rateRange'), pitch = document.querySelector('#pitchRange');
  setText('#rateOutput', `${Number(rate.value).toFixed(2)}×`); setText('#pitchOutput', Number(pitch.value).toFixed(2)); updateRangeVisual(rate); updateRangeVisual(pitch);
}

function configureVoiceOptions() {
  const engine = value('#voiceEngineSelect');
  const model = document.querySelector('#voiceModelSelect');
  const voice = document.querySelector('#voiceSelect');
  model.disabled = engine === 'system';
  if (engine === 'system') return loadSystemVoices();
  if (engine === 'silero') {
    const sileroEngine = appState.voiceCatalog?.engines?.find((item) => item.id === 'silero');
    model.innerHTML = '<option value="v5_5_ru">Silero v5.5 RU · автоударения</option>';
    voice.innerHTML = (sileroEngine?.voices || []).map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)} · ${escapeHtml(item.character)}</option>`).join('');
    if (!voice.options.length) voice.innerHTML = '<option value="">Модель Silero не установлена</option>';
    setText('#voiceNote', 'Три человечных женских голоса работают полностью локально. Silero автоматически расставляет ударения, различает омографы и восстанавливает букву «ё» по контексту.');
  } else if (engine === 'cosyvoice') {
    const cosyEngine = appState.voiceCatalog?.engines?.find((item) => item.id === 'cosyvoice');
    const models = cosyEngine?.models || ['Fun-CosyVoice3-0.5B-2512'];
    model.innerHTML = models.map((item) => `<option value="${escapeHtml(item)}">${escapeHtml(item)}</option>`).join('');
    voice.innerHTML = (cosyEngine?.voices || []).map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)} · ${escapeHtml(item.character)}</option>`).join('');
    if (!voice.options.length) voice.innerHTML = '<option value="">Добавьте референс в PortableAI/CosyVoice/voices</option>';
    setText('#voiceNote', 'CosyVoice 3 сохраняет качество для несрочной озвучки. В реальном времени приложение автоматически использует управляемый нейроголос OpenAI или быстрый локальный Piper — без минутного ожидания.');
  } else if (engine === 'piper') {
    const piperEngine = appState.voiceCatalog?.engines?.find((item) => item.id === 'piper');
    model.innerHTML = '<option value="piper-onnx">Piper ONNX · реальное время</option>';
    voice.innerHTML = (piperEngine?.voices || []).map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)} · ${escapeHtml(item.character)}</option>`).join('');
    if (!voice.options.length) voice.innerHTML = '<option value="">Голоса Piper не установлены</option>';
    setText('#voiceNote', 'Piper работает полностью локально и рассчитан на немедленную озвучку игровых событий. Выберите один из русских нейроголосов.');
  } else {
    model.innerHTML = '<option value="tts-1-hd">TTS-1 HD · качество</option><option value="gpt-4o-mini-tts">GPT-4o mini TTS · управляемый</option><option value="gpt-audio-1.5">GPT Audio 1.5 · реалистичный</option><option value="tts-1">TTS-1 · быстро</option>';
    voice.innerHTML = (appState.voiceCatalog?.voices || []).map((item) => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)} · ${escapeHtml(item.character)}</option>`).join('');
    if (!voice.options.length) voice.innerHTML = '<option value="onyx">Onyx · глубокий голос хроники</option>';
    setText('#voiceNote', 'OpenAI Neural Voice требует интернет и доступную квоту API. При ошибке приложение сначала использует быстрый локальный Piper.');
  }
}

function loadSystemVoices() {
  const select = document.querySelector('#voiceSelect');
  if (!('speechSynthesis' in window)) { select.innerHTML = '<option value="">Голос Windows по умолчанию</option>'; return; }
  appState.voices = [...window.speechSynthesis.getVoices()].sort((a, b) => Number(b.lang.toLowerCase().startsWith('ru')) - Number(a.lang.toLowerCase().startsWith('ru')));
  select.innerHTML = appState.voices.length ? appState.voices.map((voice) => `<option value="${escapeHtml(voice.name)}">${escapeHtml(voice.name)} · ${escapeHtml(voice.lang)}</option>`).join('') : '<option value="">Голос Windows по умолчанию</option>';
  setText('#voiceNote', 'Windows Speech работает полностью локально. Автоматическая озвучка использует те же настройки проекта.');
}

async function saveVoiceSettings(options = {}) {
  if (!appState.projects?.active) return;
  try {
    const settings = voiceSettings(options);
    const result = await api('/api/projects/settings', { method: 'PATCH', body: { settings } });
    if (appState.projects) appState.projects.active = result.project;
    return result.project;
  } catch (error) {
    if (options.throwOnError) throw error;
    return null;
  }
}

function voiceSettings(options = {}) {
  const current = appState.projects?.active?.settings || {};
  const includeDirector = Boolean(options.includeDirector);
  const provider = document.querySelector('#useAiToggle').checked ? value('#providerSelect') : 'offline';
  const chosenModel = value('#modelSelect');
  return {
    voiceEngine: value('#voiceEngineSelect'), voiceModel: value('#voiceModelSelect'), voice: value('#voiceSelect'), voiceStyle: appState.style,
    voiceTemperament: value('#voiceTemperamentSelect'),
    speechRate: numberValue('#rateRange'), speechPitch: numberValue('#pitchRange'), realtimeVoice: document.querySelector('#realtimeVoiceToggle').checked, autoNarrate: document.querySelector('#autoNarrateToggle').checked,
    deleteTransientAudio: document.querySelector('#deleteTransientAudioToggle')?.checked !== false,
    interfaceLanguage: value('#interfaceLanguageSelect') || current.interfaceLanguage || 'ru',
    autoDirector: current.autoDirector !== false,
    directorStyle: includeDirector ? appState.style : (current.directorStyle || appState.style),
    directorTension: includeDirector ? numberValue('#tensionRange') : (current.directorTension ?? 58),
    directorMercy: includeDirector ? numberValue('#mercyRange') : (current.directorMercy ?? 42),
    aiProvider: includeDirector ? provider : (current.aiProvider || 'auto'),
    ollamaModel: includeDirector && provider !== 'openai' ? chosenModel : (current.ollamaModel || 'man-ai:latest'),
    openaiModel: includeDirector && provider === 'openai' ? chosenModel : (current.openaiModel || 'gpt-5.6-sol'),
    periodicDirection: current.periodicDirection !== false,
  };
}

function applyProjectSettings(settings) {
  const engine = document.querySelector('#voiceEngineSelect');
  if (settings.voiceEngine && [...engine.options].some((option) => option.value === settings.voiceEngine && !option.disabled)) engine.value = settings.voiceEngine;
  if (settings.voiceStyle) selectVoicePreset(settings.voiceStyle);
  else if (settings.directorStyle) selectVoicePreset(settings.directorStyle);
  if (settings.directorStyle) selectVoicePreset(settings.directorStyle);
  if (Number.isFinite(Number(settings.directorTension))) document.querySelector('#tensionRange').value = settings.directorTension;
  if (Number.isFinite(Number(settings.directorMercy))) document.querySelector('#mercyRange').value = settings.directorMercy;
  if (settings.aiProvider) document.querySelector('#providerSelect').value = settings.aiProvider;
  document.querySelector('#useAiToggle').checked = settings.aiProvider !== 'offline';
  refreshProviderModels();
  if (settings.speechRate) document.querySelector('#rateRange').value = settings.speechRate;
  if (settings.speechPitch) document.querySelector('#pitchRange').value = settings.speechPitch;
  document.querySelector('#realtimeVoiceToggle').checked = settings.realtimeVoice !== false;
  document.querySelector('#autoNarrateToggle').checked = settings.autoNarrate !== false;
  const language = ['ru', 'en'].includes(settings.interfaceLanguage) ? settings.interfaceLanguage : 'ru';
  const languageSelect = document.querySelector('#interfaceLanguageSelect');
  if (languageSelect) languageSelect.value = language;
  const deleteAudioToggle = document.querySelector('#deleteTransientAudioToggle');
  if (deleteAudioToggle) deleteAudioToggle.checked = settings.deleteTransientAudio !== false;
  applyLanguage(language);
  configureVoiceOptions();
  if (settings.voiceModel && [...document.querySelector('#voiceModelSelect').options].some((option) => option.value === settings.voiceModel)) document.querySelector('#voiceModelSelect').value = settings.voiceModel;
  if (settings.voice && [...document.querySelector('#voiceSelect').options].some((option) => option.value === settings.voice)) document.querySelector('#voiceSelect').value = settings.voice;
  if (settings.voiceTemperament && [...document.querySelector('#voiceTemperamentSelect').options].some((option) => option.value === settings.voiceTemperament)) document.querySelector('#voiceTemperamentSelect').value = settings.voiceTemperament;
  const directorModel = settings.aiProvider === 'openai' ? settings.openaiModel : settings.ollamaModel;
  if (directorModel && [...document.querySelector('#modelSelect').options].some((option) => option.value === directorModel)) document.querySelector('#modelSelect').value = directorModel;
  updateRangeVisual(document.querySelector('#tensionRange'), document.querySelector('#tensionOutput'));
  updateRangeVisual(document.querySelector('#mercyRange'), document.querySelector('#mercyOutput'));
  updateVoiceRanges();
}

async function speak(text, trigger) {
  if (!text?.trim()) return showToast('Нет текста', 'Введите или сформируйте реплику для озвучивания.', true);
  stopSpeaking(); trigger?.classList.add('speaking'); document.querySelector('#voiceOrb').classList.add('voice-orb-speaking');
  const engine = value('#voiceEngineSelect');
  if (engine === 'system' && 'speechSynthesis' in window) {
    const utterance = new SpeechSynthesisUtterance(text.trim());
    const selected = appState.voices.find((voice) => voice.name === value('#voiceSelect'));
    if (selected) utterance.voice = selected;
    utterance.rate = numberValue('#rateRange') || 1;
    utterance.pitch = numberValue('#pitchRange') || 1;
    utterance.onend = () => finishSpeaking(trigger);
    utterance.onerror = () => finishSpeaking(trigger);
    window.speechSynthesis.speak(utterance);
    return;
  }
  try {
    await saveVoiceSettings();
    const realtime = document.querySelector('#realtimeVoiceToggle').checked;
    showToast('Готовлю голос', engine === 'cosyvoice'
      ? (realtime ? 'Выбираю быстрый нейроголос, чтобы реплика прозвучала вовремя.' : 'Использую полностью локальную CosyVoice в режиме качества.')
      : (engine === 'silero' ? 'Использую локальный женский нейроголос с автоматическими ударениями.' : 'Отправляю короткий запрос нейроголосу.'));
    const result = await api('/api/voice/synthesize', { method: 'POST', body: { text: text.trim(), projectId: appState.projects?.activeProjectId, latencyMode: 'interactive', ...voiceSettings() } });
    const audio = new Audio(result.audioUrl); appState.currentAudio = audio;
    audio.onended = () => finishSpeaking(trigger); audio.onerror = () => finishSpeaking(trigger);
    await audio.play();
    if (result.warning) showToast('Включён резервный голос', result.warning, true);
  } catch (error) { finishSpeaking(trigger); showToast('Озвучка не готова', error.message, true); }
}

function finishSpeaking(trigger) { trigger?.classList.remove('speaking'); appState.currentAudio = null; document.querySelector('#voiceOrb')?.classList.remove('voice-orb-speaking'); }
function stopSpeaking() { if (appState.currentAudio) { appState.currentAudio.pause(); appState.currentAudio.currentTime = 0; appState.currentAudio = null; } if ('speechSynthesis' in window) window.speechSynthesis.cancel(); document.querySelectorAll('.speaking').forEach((element) => element.classList.remove('speaking')); document.querySelector('#voiceOrb')?.classList.remove('voice-orb-speaking'); }

function bindStorageSettings() {
  document.querySelector('#pickHistoryPath').addEventListener('click', async () => {
    if (!window.mythosDesktop) return showToast('Только настольная версия', 'Выбор папки доступен в MAN.GAMES WORLD CORE.exe.', true);
    const chosen = await window.mythosDesktop.pickDirectory('Выберите папку для историй ЯДРА МИРА');
    if (!chosen) return;
    const input = document.querySelector('#historyPathInput');
    input.value = chosen;
    input.dataset.pending = 'true';
    setText('#storagePathStatus', 'НОВЫЙ ПУТЬ');
  });
  document.querySelector('#openHistoryFolder').addEventListener('click', async () => {
    const target = appState.storage?.dataDirectory;
    if (window.mythosDesktop && target) await window.mythosDesktop.openPath(target);
    else showToast('Папка историй', target || 'Путь ещё не получен.');
  });
  document.querySelector('#applyHistoryPath').addEventListener('click', applyHistoryPath);
  document.querySelector('#refreshStorage').addEventListener('click', refreshStorage);
  document.querySelector('#clearStorageCache').addEventListener('click', clearStorageCache);
  document.querySelector('#resetCurrentHistory').addEventListener('click', resetCurrentHistory);
  document.querySelector('#interfaceLanguageSelect').addEventListener('change', async (event) => {
    applyLanguage(event.target.value);
    await saveInterfaceSettings();
  });
  document.querySelector('#deleteTransientAudioToggle').addEventListener('change', saveInterfaceSettings);
}

async function saveInterfaceSettings() {
  if (!appState.projects?.active) return;
  try {
    const settings = {
      interfaceLanguage: value('#interfaceLanguageSelect') || 'ru',
      deleteTransientAudio: document.querySelector('#deleteTransientAudioToggle').checked,
    };
    const result = await api('/api/projects/settings', { method: 'PATCH', body: { settings } });
    appState.projects.active = result.project;
  } catch (error) {
    showToast('Настройки не сохранены', error.message, true);
  }
}

function applyLanguage(language) {
  const selected = ['ru', 'en'].includes(language) ? language : 'ru';
  appState.language = selected;
  document.documentElement.lang = selected;
  localStorage.setItem('world-core-language', selected);
  const dictionary = translations[selected] || translations.ru;
  document.querySelectorAll('[data-i18n]').forEach((element) => {
    const translated = dictionary[element.dataset.i18n];
    if (translated) element.textContent = translated;
  });
  setText('#sidebarLanguage', selected.toUpperCase());
  const activeView = document.querySelector('.nav-item.active')?.dataset.view || 'overview';
  const labels = viewLabels[selected] || viewLabels.ru;
  setText('#currentViewLabel', labels[activeView] || labels.overview);
}

async function applyHistoryPath() {
  if (!window.mythosDesktop) return showToast('Только настольная версия', 'Путь сохраняется через MAN.GAMES WORLD CORE.exe.', true);
  const targetPath = value('#historyPathInput').trim();
  if (!targetPath) return showToast('Папка не выбрана', 'Укажите папку для хранения историй.', true);
  const migrate = document.querySelector('#migrateHistoryToggle').checked;
  if (!window.confirm(`${migrate ? 'Перенести существующие хроники и ' : ''}использовать выбранную папку? Программа будет перезапущена.`)) return;
  const button = document.querySelector('#applyHistoryPath');
  button.disabled = true;
  try {
    const result = await window.mythosDesktop.setDataDirectory(targetPath, migrate);
    if (result.requiresRestart) await window.mythosDesktop.restart();
    document.querySelector('#historyPathInput').dataset.pending = 'false';
    setText('#storagePathStatus', 'ТЕКУЩАЯ');
    showToast('Папка сохранена', result.dataDir);
    button.disabled = false;
  } catch (error) {
    showToast('Папка не изменена', error.message, true);
    button.disabled = false;
  }
}

async function clearStorageCache() {
  if (!window.confirm('Остановить текущую озвучку и удалить все временные аудиофайлы? Хроники миров останутся на месте.')) return;
  const button = document.querySelector('#clearStorageCache');
  button.disabled = true;
  stopSpeaking();
  try {
    const result = await api('/api/storage/cache/clear', { method: 'POST' });
    showToast('Кэш очищен', `Освобождено ${formatBytes(result.freedBytes)}. Истории не затронуты.`);
    await refreshStorage();
  } catch (error) { showToast('Кэш не очищен', error.message, true); }
  finally { button.disabled = false; }
}

async function resetCurrentHistory() {
  const project = appState.storage?.activeProjectName || appState.projects?.active?.name || 'текущего мира';
  if (!window.confirm(`Удалить всю историю «${project}»? Это действие нельзя отменить. Настройки и привязка к сохранению останутся.`)) return;
  const button = document.querySelector('#resetCurrentHistory');
  button.disabled = true;
  stopSpeaking();
  try {
    await api('/api/storage/history/reset', { method: 'POST', body: { projectId: appState.storage?.activeProjectId, confirmation: 'RESET_CURRENT_HISTORY' } });
    appState.currentDecision = null;
    showToast('История сброшена', 'Следующий снимок игры станет новой беззвучной точкой отсечения.');
    await refreshAll();
  } catch (error) { showToast('История не сброшена', error.message, true); }
  finally { button.disabled = false; }
}

function setStorageBar(selector, percent) {
  const bar = document.querySelector(selector);
  if (bar) bar.style.width = `${Math.max(0, Math.min(100, Number(percent) || 0))}%`;
}

function bindInstaller() {
  document.querySelectorAll('.game-card:not(:disabled)').forEach((card) => card.addEventListener('click', () => selectGame(card.dataset.game)));
  document.querySelector('#detectPath').addEventListener('click', async () => {
    if (window.mythosDesktop) {
      const chosen = await window.mythosDesktop.pickDirectory(`Выберите папку ${appState.selectedGame === 'rimworld' ? 'RimWorld' : 'Norland'}`);
      if (chosen) document.querySelector('#gamePathInput').value = chosen;
    } else {
      await refreshIntegrations();
      const detected = appState.integrations?.[appState.selectedGame];
      if (detected?.gamePath) document.querySelector('#gamePathInput').value = detected.gamePath;
    }
  });
  document.querySelector('#detectNorlandData').addEventListener('click', async () => {
    if (window.mythosDesktop) {
      const chosen = await window.mythosDesktop.pickDirectory('Выберите папку данных Norland / Strategy');
      if (chosen) document.querySelector('#norlandDataInput').value = chosen;
    }
  });
  document.querySelector('#installForm').addEventListener('submit', installSelectedGame);
}

function selectGame(gameId) {
  appState.selectedGame = gameId;
  document.querySelectorAll('.game-card').forEach((card) => card.classList.toggle('selected', card.dataset.game === gameId));
  const norland = gameId === 'norland';
  document.querySelectorAll('.norland-only').forEach((element) => element.classList.toggle('hidden', !norland));
  setText('#gameStepLabel', norland ? 'NORLAND' : 'RIMWORLD');
  setText('#integrationTitle', norland ? 'Наблюдатель истории' : 'Установка нового мода');
  setText('#adapterTypeLabel', norland ? 'НАБЛЮДАТЕЛЬ' : 'НОВЫЙ МОД');
  setText('#adapterTypeDetail', norland ? 'Логи + сохранения' : 'Локальный JSON');
  setText('#gamePathLabel', norland ? 'Папка Norland' : 'Папка RimWorld');
  document.querySelector('#gamePathInput').value = appState.integrations?.[gameId]?.gamePath || '';
  document.querySelector('#gamePathInput').placeholder = norland ? 'Автоопределение Norland в Steam' : 'Автоопределение RimWorld в Steam';
  setText('#gamePathHint', norland ? 'Файлы игры не изменяются: ядро наблюдает журналы и новые снимки сохранения.' : 'Будет создан новый мод MAN.GAMES / ЯДРО МИРА, видимый в меню Mods.');
  document.querySelector('#installButton span').textContent = norland ? (appState.integrations?.norland?.running ? 'Наблюдатель уже работает' : 'Подключить наблюдатель Norland') : 'Создать и установить новый мод';
  renderGameDashboard(appState.runtime || {});
}

async function installSelectedGame(event) {
  event.preventDefault();
  const button = document.querySelector('#installButton'), label = button.querySelector('span');
  button.disabled = true; label.textContent = appState.selectedGame === 'norland' ? 'Подключаем журналы…' : 'Собираем новый мод…';
  document.querySelector('#installResult').classList.add('hidden');
  try {
    const result = await api('/api/mod/install', { method: 'POST', body: { gameId: appState.selectedGame, gamePath: value('#gamePathInput'), dataPath: value('#norlandDataInput'), bridgeUrl: value('#bridgeUrlInput') } });
    if (appState.selectedGame === 'norland') {
      setText('#installResultLabel', 'НАБЛЮДАТЕЛЬ ЗАПУЩЕН'); setText('#installResultTitle', 'Norland Chronicle Link');
      setText('#installResultText', 'Ядро отслеживает изменения сохранений и доступных журналов. Новые наблюдения попадают в хронику и автономно озвучиваются.'); setText('#installResultPath', result.dataPath);
    } else {
      setText('#installResultLabel', result.visible && result.build.success ? 'НОВЫЙ МОД УСТАНОВЛЕН' : 'МОД СОЗДАН'); setText('#installResultTitle', result.displayName || 'MAN.GAMES / ЯДРО МИРА');
      setText('#installResultText', `${result.build.message} ${result.nextStep}`); setText('#installResultPath', result.modPath);
    }
    document.querySelector('#installResult').classList.remove('hidden');
    await refreshIntegrations();
    showToast('Интеграция готова', appState.selectedGame === 'norland' ? 'Наблюдатель Norland работает в фоне.' : 'Новый мод появится в меню Mods после перезапуска игры.');
  } catch (error) { showToast('Интеграция не завершена', error.message, true); }
  finally { button.disabled = false; selectGame(appState.selectedGame); }
}

function updateGameStatusCards() {
  const rim = appState.integrations?.rimworld, nor = appState.integrations?.norland;
  const rimStatus = document.querySelector('[data-game="rimworld"] .game-info em');
  if (rimStatus && rim?.installed) rimStatus.innerHTML = `<i></i> ${rim.active ? 'МОД АКТИВЕН' : 'МОД УСТАНОВЛЕН'}`;
  const norStatus = document.querySelector('[data-game="norland"] .game-info em');
  if (norStatus) norStatus.innerHTML = `<i></i> ${nor?.running ? 'НАБЛЮДАТЕЛЬ РАБОТАЕТ' : (nor?.found ? 'ИГРА НАЙДЕНА' : 'АДАПТЕР ГОТОВ')}`;
}

function bindRange(range, output) { const update = () => updateRangeVisual(range, output); range.addEventListener('input', update); update(); }
function updateRangeVisual(range, output) { const min = Number(range.min || 0), max = Number(range.max || 100), progress = ((Number(range.value) - min) / (max - min)) * 100; range.style.background = `linear-gradient(90deg, var(--acid) 0 ${progress}%, rgba(255,255,255,.07) ${progress}%)`; if (output) output.textContent = range.value; }

async function api(url, options = {}) { const init = { ...options, headers: { ...(options.headers || {}) } }; if (options.body && typeof options.body !== 'string') { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(options.body); } const response = await fetch(url, init); const result = await response.json().catch(() => ({})); if (!response.ok) throw new Error(result.detail || result.error || `HTTP ${response.status}`); return result; }
function showToast(title, message, isError = false) { const toast = document.createElement('div'); toast.className = `toast${isError ? ' error' : ''}`; const dot = document.createElement('i'), copy = document.createElement('div'), heading = document.createElement('b'), body = document.createElement('p'); heading.textContent = title; body.textContent = message; copy.append(heading, body); toast.append(dot, copy); document.querySelector('#toastRegion').appendChild(toast); setTimeout(() => toast.remove(), 5200); }
function shortIncident(value) { return ({ None: '—', TraderCaravanArrival: 'TR', ResourcePodCrash: 'RP', WandererJoin: 'WJ', RaidEnemy: 'RD', ManhunterPack: 'MH', RefugeePodCrash: 'RF' })[value] || 'EV'; }
function worldEventType(value) { return ({ letter: 'ПИСЬМО', message: 'СООБЩЕНИЕ', 'health-condition': 'ЗДОРОВЬЕ', 'medical-incident': 'МЕДИЦИНА', 'social-relation': 'ОТНОШЕНИЯ', 'social-shift': 'МНЕНИЕ', 'mental-state': 'ПСИХИКА', thought: 'МЫСЛЬ', 'pawn-downed': 'СОСТОЯНИЕ', 'life-event': 'ЖИЗНЬ NPC', event: 'СОБЫТИЕ МИРА', 'world-state': 'МИР', dialogue: 'ДИАЛОГ' })[value] || 'СОБЫТИЕ'; }
function formatTime(value) { const date = new Date(value); return Number.isNaN(date.getTime()) ? 'сейчас' : date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }); }
function formatWealth(value) { const n = Number(value || 0); if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace('.', ',')}m`; if (n >= 1000) return `${(n / 1000).toFixed(1).replace('.', ',')}k`; return String(n); }
function formatBytes(valueToSet) { const bytes = Math.max(0, Number(valueToSet) || 0); if (bytes < 1024) return `${bytes} Б`; if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1).replace('.', ',')} КБ`; if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1).replace('.', ',')} МБ`; return `${(bytes / 1024 ** 3).toFixed(2).replace('.', ',')} ГБ`; }
function shortModel(model) {
  if (String(model || '').toLowerCase().startsWith('man-ai')) return 'MAN.AI';
  return String(model || 'offline').replace('gpt-', '').replace('-sol', ' sol').replace('-terra', ' terra').replace('-luna', ' luna');
}
function pluralEvents(count) { const ending = count % 10 === 1 && count % 100 !== 11 ? 'событие' : ([2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100) ? 'события' : 'событий'); return `${count} ${ending}`; }
function pluralProjects(count) { const ending = count % 10 === 1 && count % 100 !== 11 ? 'проект' : ([2, 3, 4].includes(count % 10) && ![12, 13, 14].includes(count % 100) ? 'проекта' : 'проектов'); return `${count} ${ending}`; }
function setText(selector, valueToSet) { const element = document.querySelector(selector); if (element) element.textContent = valueToSet; }
function value(selector) { return document.querySelector(selector)?.value || ''; }
function numberValue(selector) { return Number(value(selector)); }
function hasNumber(valueToSet) { return valueToSet !== null && valueToSet !== undefined && valueToSet !== '' && Number.isFinite(Number(valueToSet)); }
function escapeHtml(input) { return String(input ?? '').replace(/[&<>'"]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[character]); }
