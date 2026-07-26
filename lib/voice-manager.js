'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

const COSYVOICE_PORT = Number(process.env.MYTHOS_COSYVOICE_PORT || 18765);
const SILERO_PORT = Number(process.env.MYTHOS_SILERO_PORT || 18766);

const SILERO_VOICES = [
  { id: 'baya', name: 'Бая', character: 'тёплая, эмоциональная и естественная', language: 'ru', gender: 'female' },
  { id: 'kseniya', name: 'Ксения', character: 'мягкая, спокойная и человечная', language: 'ru', gender: 'female' },
  { id: 'xenia', name: 'Ксения Светлая', character: 'ясная, выразительная и кинематографичная', language: 'ru', gender: 'female' },
];

const OPENAI_VOICES = [
  { id: 'alloy', name: 'Alloy', character: 'нейтральный и собранный' },
  { id: 'ash', name: 'Ash', character: 'мягкий и задумчивый' },
  { id: 'ballad', name: 'Ballad', character: 'эмоциональный и плавный' },
  { id: 'coral', name: 'Coral', character: 'тёплый и живой' },
  { id: 'echo', name: 'Echo', character: 'низкий и спокойный' },
  { id: 'fable', name: 'Fable', character: 'сказовый и выразительный' },
  { id: 'nova', name: 'Nova', character: 'ясный и энергичный' },
  { id: 'onyx', name: 'Onyx', character: 'глубокий голос хроники' },
  { id: 'sage', name: 'Sage', character: 'вдумчивый и уверенный' },
  { id: 'shimmer', name: 'Shimmer', character: 'светлый и кинематографичный' },
  { id: 'verse', name: 'Verse', character: 'драматичный и ритмичный' },
];

const STYLE_INSTRUCTIONS = {
  'frontier-noir': 'Говори по-русски сдержанно, низко и кинематографично, с короткими естественными паузами. Это оригинальный голос мрачной хроники фронтира.',
  'dynasty-drama': 'Говори по-русски тепло, весомо и благородно, как рассказчик большой семейной драмы. Не имитируй конкретного человека.',
  'political-fantasy': 'Говори по-русски низко, весомо и с тщательно выдержанными паузами. Передавай суровую атмосферу политического фэнтези, интриг и цены власти, но не имитируй персонажей или актёров известных произведений.',
  'arctic-horror': 'Говори по-русски медленно, тихо и тревожно. Создавай ощущение изоляции, сохраняя естественную человеческую речь.',
  'epic-chronicle': 'Говори по-русски широко, уверенно и ясно, как летописец судьбы поселения.',
  'space-opera': 'Говори по-русски спокойно и масштабно, с ощущением дальней экспедиции, неизвестности и сдержанного восхищения стойкостью людей.',
  'grim-survival': 'Говори по-русски сухо, близко и правдиво. Интонация опытного свидетеля тяжёлого выживания: без пафоса, но с редкими проблесками надежды.',
  'absurd-cosmos': 'Говори по-русски живо и иронично, с тонким тёплым юмором и естественным ритмом.',
};

const TEMPERAMENT_INSTRUCTIONS = {
  gentle: 'Подача нежная, сочувственная и спокойная; смягчай окончания фраз.',
  neutral: 'Подача естественная, наблюдательная и уравновешенная.',
  intense: 'Подача напряжённая и собранная; усиливай ключевые слова без крика.',
  aggressive: 'Подача жёсткая, резкая и властная, но речь остаётся разборчивой и не превращается в крик.',
  whisper: 'Подача тихая, близкая и тревожная, с длинными смысловыми паузами.',
  royal: 'Подача величественная, холодная и весомая, как у оригинального летописца суровой политико-фэнтезийной саги.',
};

class VoiceManager {
  constructor(options) {
    this.store = options.store;
    this.appRoot = options.appRoot;
    this.legacyRoot = options.legacyRoot || process.env.MYTHOS_LEGACY_ROOT || path.join(this.appRoot, 'PortableAI');
    this.cosyProcess = null;
    this.cosyWarmupPromise = null;
    this.cosyReady = false;
    this.cosyDevice = 'unknown';
    this.sileroProcess = null;
    this.sileroWarmupPromise = null;
    this.sileroReady = false;
    this.sileroDevice = 'unknown';
    this.transientFiles = new Set();
    this.transientTimers = new Map();
    this.playerProcesses = new Set();
    this.openAiUnavailableUntil = 0;
  }

  async catalog() {
    const cosyModelRoot = path.join(this.legacyRoot, 'CosyVoice', 'pretrained_models');
    const localModels = [];
    try {
      for (const entry of await fsp.readdir(cosyModelRoot, { withFileTypes: true })) {
        if (entry.isDirectory()) localModels.push(entry.name);
      }
    } catch { /* optional local engine */ }
    const cosyVoices = await this.discoverCosyVoices();
    const piperVoices = await this.discoverPiperVoices();
    const python = this.findCosyPython();
    const serverScript = path.join(this.legacyRoot, 'CosyVoice', 'tts_server.py');
    const sileroScript = path.join(this.legacyRoot, 'Silero', 'tts_server.py');
    const sileroModel = path.join(this.legacyRoot, 'Silero', 'v5_5_ru.pt');
    const piperExecutable = this.findPiperExecutable();
    return {
      engines: [
        { id: 'system', name: 'Windows Speech', description: 'Полностью локально, без сети', available: process.platform === 'win32' },
        { id: 'cosyvoice', name: 'CosyVoice 3', description: this.cosyReady ? 'Реалистичный локальный нейроголос · модель прогрета' : 'Реалистичный локальный нейроголос · фоновый прогрев', available: localModels.length > 0 && cosyVoices.length > 0 && fs.existsSync(python) && fs.existsSync(serverScript), ready: this.cosyReady, models: localModels, voices: cosyVoices },
        { id: 'silero', name: 'Silero Russian Neural', description: this.sileroReady ? 'Женские русские нейроголоса · автоударения · модель прогрета' : 'Женские русские нейроголоса · автоударения · фоновый прогрев', available: fs.existsSync(python) && fs.existsSync(sileroScript) && fs.existsSync(sileroModel), ready: this.sileroReady, models: ['v5_5_ru'], voices: SILERO_VOICES },
        { id: 'piper', name: 'Piper Neural Voice', description: 'Быстрый локальный нейроголос для событий в реальном времени', available: fs.existsSync(piperExecutable) && piperVoices.length > 0, models: ['piper-onnx'], voices: piperVoices },
        { id: 'openai', name: 'OpenAI Neural Voice', description: 'Облачная студийная озвучка', available: Boolean(process.env.OPENAI_API_KEY), models: ['tts-1-hd', 'tts-1', 'gpt-4o-mini-tts', 'gpt-audio-1.5'] },
      ],
      voices: OPENAI_VOICES,
      styles: Object.keys(STYLE_INSTRUCTIONS),
      temperaments: Object.keys(TEMPERAMENT_INSTRUCTIONS),
    };
  }

  async discoverCosyVoices() {
    const voicesRoot = path.join(this.legacyRoot, 'CosyVoice', 'voices');
    const voices = [];
    let entries = [];
    try { entries = await fsp.readdir(voicesRoot, { withFileTypes: true }); } catch { return voices; }
    for (const entry of entries) {
      if (!entry.isFile() || !/\.(wav|mp3|flac)$/i.test(entry.name)) continue;
      const id = entry.name;
      const metadataPath = path.join(voicesRoot, `${path.parse(entry.name).name}.json`);
      let metadata = {};
      try { metadata = JSON.parse(await fsp.readFile(metadataPath, 'utf8')); } catch { /* metadata is optional */ }
      voices.push({
        id,
        name: String(metadata.name || humanizeVoiceName(path.parse(entry.name).name)).slice(0, 80),
        character: String(metadata.character || 'естественный голос по референсу').slice(0, 160),
        language: String(metadata.language || 'multilingual').slice(0, 40),
        promptText: String(metadata.promptText || '').slice(0, 500),
      });
    }
    return voices.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }

  async discoverPiperVoices() {
    const voicesRoot = path.join(this.legacyRoot, 'Piper', 'voices');
    const voices = [];
    let entries = [];
    try { entries = await fsp.readdir(voicesRoot, { withFileTypes: true }); } catch { return voices; }
    const knownNames = {
      'ru_RU-denis-medium': 'Денис · спокойный мужской',
      'ru_RU-dmitri-medium': 'Дмитрий · глубокий мужской',
      'ru_RU-irina-medium': 'Ирина · мягкий женский',
      'ru_RU-ruslan-medium': 'Руслан · выразительный мужской',
    };
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.onnx')) continue;
      const id = entry.name;
      const stem = path.parse(entry.name).name;
      voices.push({
        id,
        name: knownNames[stem] || humanizeVoiceName(stem),
        character: 'быстрый локальный нейроголос',
        language: 'ru',
      });
    }
    return voices.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
  }

  async synthesize(text, options = {}) {
    const project = await this.store.get(options.projectId);
    const settings = { ...project.settings, ...options };
    const engine = ['system', 'cosyvoice', 'silero', 'piper', 'openai'].includes(settings.voiceEngine) ? settings.voiceEngine : 'system';
    const output = this.store.audioPath(`voice-${Date.now()}.wav`, project.id);
    await fsp.mkdir(path.dirname(output), { recursive: true });
    const textLimit = ['interactive', 'realtime'].includes(settings.latencyMode) ? 900 : 4000;
    const safeText = String(text || '').trim().slice(0, textLimit);
    if (!safeText) throw httpError(400, 'Введите текст для озвучивания.');

    let provider = engine;
    let warning = '';
    const realtimeRequested = engine === 'cosyvoice'
      && settings.realtimeVoice !== false
      && ['interactive', 'realtime'].includes(settings.latencyMode)
      && (!this.cosyReady || this.cosyDevice !== 'cuda');
    const realtimeCloud = realtimeRequested
      && Boolean(process.env.OPENAI_API_KEY)
      && Date.now() >= this.openAiUnavailableUntil;
    const realtimePiper = realtimeRequested && !realtimeCloud && this.piperAvailable();
    try {
      if (realtimeCloud) {
        provider = 'openai-realtime';
        warning = 'CosyVoice на CPU не успевает за игрой: срочная реплика озвучена быстрым управляемым нейроголосом OpenAI.';
        await this.synthesizeOpenAI(safeText, output, { ...settings, voiceModel: 'gpt-4o-mini-tts', voice: realtimeVoiceFor(settings), requestTimeoutMs: 15_000 });
      } else if (realtimePiper) {
        provider = 'piper-realtime';
        warning = 'CosyVoice на CPU слишком медленна для живого события: использован быстрый локальный нейроголос Piper.';
        await this.synthesizePiper(safeText, output, { ...settings, voice: this.realtimePiperVoice(settings) });
      } else if (engine === 'openai') await this.synthesizeOpenAI(safeText, output, settings);
      else if (engine === 'silero') await this.synthesizeSilero(safeText, output, settings);
      else if (engine === 'piper') await this.synthesizePiper(safeText, output, settings);
      else if (engine === 'cosyvoice') await this.synthesizeCosyVoice(safeText, output, settings);
      else await this.synthesizeSystem(safeText, output, settings);
    } catch (error) {
      if (engine === 'system') {
        await fsp.unlink(output).catch(() => {});
        throw error;
      }
      if (realtimeCloud) {
        warning = `Облачный нейроголос не ответил вовремя (${error.message}); использован быстрый локальный нейроголос.`;
        this.openAiUnavailableUntil = Date.now() + openAiRetryDelay(error);
        provider = this.piperAvailable() ? 'piper-realtime-fallback' : 'system-realtime-fallback';
        try {
          if (this.piperAvailable()) await this.synthesizePiper(safeText, output, { ...settings, voice: this.realtimePiperVoice(settings) });
          else await this.synthesizeSystem(safeText, output, settings);
        }
        catch (fallbackError) { await fsp.unlink(output).catch(() => {}); throw fallbackError; }
        if (settings.deleteTransientAudio !== false) this.trackTransient(output);
        return { ok: true, provider, warning, fileName: path.basename(output), audioUrl: `/api/audio/${encodeURIComponent(project.id)}/${encodeURIComponent(path.basename(output))}` };
      }
      warning = `${engine}: ${error.message}`;
      provider = 'system-fallback';
      try { await this.synthesizeSystem(safeText, output, settings); }
      catch (fallbackError) {
        await fsp.unlink(output).catch(() => {});
        throw fallbackError;
      }
    }

    if (settings.deleteTransientAudio !== false) this.trackTransient(output);
    return {
      ok: true,
      provider,
      warning,
      fileName: path.basename(output),
      audioUrl: `/api/audio/${encodeURIComponent(project.id)}/${encodeURIComponent(path.basename(output))}`,
    };
  }

  async synthesizeSystem(text, output, settings) {
    const textFile = `${output}.txt`;
    await fsp.writeFile(textFile, text, 'utf8');
    const rate = Math.round((Number(settings.speechRate || 0.9) - 1) * 10);
    try {
      await run('powershell.exe', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(this.appRoot, 'scripts', 'speak.ps1'),
        '-TextFile', textFile, '-OutputFile', output, '-Rate', String(rate), '-Voice', String(settings.voice || ''),
      ], 90_000);
    } finally {
      await fsp.unlink(textFile).catch(() => {});
    }
  }

  async synthesizeCosyVoice(text, output, settings) {
    await this.warmup();
    const response = await fetch(`http://127.0.0.1:${COSYVOICE_PORT}/synthesize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        model: String(settings.voiceModel || ''),
        voice: String(settings.voice || ''),
        temperament: String(settings.voiceTemperament || 'neutral'),
        style: String(settings.voiceStyle || 'frontier-noir'),
        speed: Math.max(0.5, Math.min(1.5, Number(settings.speechRate) || 0.9)),
      }),
      signal: AbortSignal.timeout(180_000),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.detail || `CosyVoice HTTP ${response.status}`);
    const source = result.file || path.join(this.legacyRoot, 'Story', 'narrator.wav');
    await fsp.copyFile(source, output);
    const generatedRoot = path.resolve(this.legacyRoot, 'CosyVoice', 'output');
    const generatedFile = path.resolve(source);
    const relative = path.relative(generatedRoot, generatedFile);
    if (relative && !relative.startsWith('..') && !path.isAbsolute(relative)) await fsp.unlink(generatedFile).catch(() => {});
  }

  async synthesizeSilero(text, output, settings) {
    const runtime = await this.prepareSileroRuntime();
    await this.warmupSilero(runtime);
    const voice = SILERO_VOICES.some((item) => item.id === settings.voice) ? settings.voice : 'kseniya';
    const response = await fetch(`http://127.0.0.1:${SILERO_PORT}/synthesize`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voice }),
      signal: AbortSignal.timeout(90_000),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.detail || `Silero HTTP ${response.status}`);
    const source = path.resolve(String(result.file || ''));
    const relative = path.relative(path.resolve(runtime.outputRoot), source);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !fs.existsSync(source)) {
      throw new Error('Silero не вернула безопасный WAV-файл.');
    }
    try {
      await fsp.copyFile(source, output);
    } finally {
      await fsp.unlink(source).catch(() => {});
    }
  }

  findPiperExecutable() {
    return path.join(this.legacyRoot, 'Piper', 'piper', 'piper.exe');
  }

  piperAvailable() {
    const executable = this.findPiperExecutable();
    const voicesRoot = path.join(this.legacyRoot, 'Piper', 'voices');
    if (!fs.existsSync(executable)) return false;
    try { return fs.readdirSync(voicesRoot).some((name) => name.toLowerCase().endsWith('.onnx')); }
    catch { return false; }
  }

  realtimePiperVoice(settings) {
    const voicesRoot = path.join(this.legacyRoot, 'Piper', 'voices');
    const preferred = ['gentle', 'whisper'].includes(settings.voiceTemperament)
      ? 'ru_RU-irina-medium.onnx'
      : (['intense', 'aggressive', 'royal'].includes(settings.voiceTemperament) ? 'ru_RU-ruslan-medium.onnx' : 'ru_RU-dmitri-medium.onnx');
    if (fs.existsSync(path.join(voicesRoot, preferred))) return preferred;
    try { return fs.readdirSync(voicesRoot).find((name) => name.toLowerCase().endsWith('.onnx')) || ''; }
    catch { return ''; }
  }

  async synthesizePiper(text, output, settings) {
    const sourceExecutable = this.findPiperExecutable();
    if (!fs.existsSync(sourceExecutable)) throw new Error('Локальный движок Piper не найден.');
    const voicesRoot = path.join(this.legacyRoot, 'Piper', 'voices');
    const requested = String(settings.voice || '');
    const voiceName = requested.toLowerCase().endsWith('.onnx') ? requested : this.realtimePiperVoice(settings);
    const model = path.resolve(voicesRoot, path.basename(voiceName));
    const relative = path.relative(path.resolve(voicesRoot), model);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || !fs.existsSync(model)) throw new Error('Выбранный голос Piper не найден.');
    const config = `${model}.json`;
    if (!fs.existsSync(config)) throw new Error('Не найден файл конфигурации голоса Piper.');
    const runtime = await this.preparePiperRuntime(model, config);
    const rate = Math.max(0.65, Math.min(1.35, Number(settings.speechRate) || 1));
    const workingDirectory = path.dirname(runtime.executable);
    const temporaryOutput = path.join(os.tmpdir(), `mythos-piper-${process.pid}-${Date.now()}.wav`);
    try {
      await runWithInput(runtime.executable, [
        '--model', path.relative(workingDirectory, runtime.model),
        '--config', path.relative(workingDirectory, runtime.config),
        '--output_file', temporaryOutput,
        '--length_scale', String(1 / rate),
        '--sentence_silence', '0.16',
      ], `${text}\n`, 30_000, workingDirectory);
      await fsp.copyFile(temporaryOutput, output);
    } finally {
      await fsp.unlink(temporaryOutput).catch(() => {});
    }
  }

  async preparePiperRuntime(model, config) {
    const sourceRoot = path.join(this.legacyRoot, 'Piper', 'piper');
    const cacheRoot = path.join(os.tmpdir(), 'MYTHOS-Piper-runtime-v1');
    const executableRoot = path.join(cacheRoot, 'piper');
    const voicesRoot = path.join(cacheRoot, 'voices');
    const executable = path.join(executableRoot, 'piper.exe');
    await Promise.all([fsp.mkdir(cacheRoot, { recursive: true }), fsp.mkdir(voicesRoot, { recursive: true })]);
    if (!fs.existsSync(executable)) await fsp.cp(sourceRoot, executableRoot, { recursive: true, force: true });
    const cachedModel = path.join(voicesRoot, path.basename(model));
    const cachedConfig = path.join(voicesRoot, path.basename(config));
    if (!await sameFileSize(model, cachedModel)) await fsp.copyFile(model, cachedModel);
    if (!await sameFileSize(config, cachedConfig)) await fsp.copyFile(config, cachedConfig);
    return { executable, model: cachedModel, config: cachedConfig };
  }

  async warmup() {
    if (this.cosyReady) return { ok: true, ready: true };
    if (this.cosyWarmupPromise) return this.cosyWarmupPromise;
    const python = this.findCosyPython();
    const serverScript = path.join(this.legacyRoot, 'CosyVoice', 'tts_server.py');
    const modelsRoot = path.join(this.legacyRoot, 'CosyVoice', 'pretrained_models');
    if (!fs.existsSync(python) || !fs.existsSync(serverScript) || !fs.existsSync(modelsRoot)) throw new Error('Локальная CosyVoice не найдена.');
    this.cosyWarmupPromise = (async () => {
      await this.ensureCosyVoice();
      const response = await fetch(`http://127.0.0.1:${COSYVOICE_PORT}/warmup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(240_000),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.detail || `CosyVoice warmup HTTP ${response.status}`);
      this.cosyReady = true;
      this.cosyDevice = String(result.device || 'cpu');
      return { ok: true, ready: true, model: result.model || '' };
    })();
    try { return await this.cosyWarmupPromise; }
    catch (error) { this.cosyWarmupPromise = null; this.cosyReady = false; throw error; }
  }

  async warmupSilero(preparedRuntime) {
    if (this.sileroReady) return { ok: true, ready: true, device: this.sileroDevice };
    if (this.sileroWarmupPromise) return this.sileroWarmupPromise;
    this.sileroWarmupPromise = (async () => {
      const runtime = preparedRuntime || await this.prepareSileroRuntime();
      await this.ensureSilero(runtime);
      const response = await fetch(`http://127.0.0.1:${SILERO_PORT}/warmup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(180_000),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.detail || `Silero warmup HTTP ${response.status}`);
      this.sileroReady = true;
      this.sileroDevice = String(result.device || 'cpu');
      return { ok: true, ready: true, device: this.sileroDevice, model: result.model || 'v5_5_ru' };
    })();
    try {
      return await this.sileroWarmupPromise;
    } catch (error) {
      this.sileroWarmupPromise = null;
      this.sileroReady = false;
      this.sileroDevice = 'unknown';
      throw error;
    }
  }

  async ensureSilero(runtime) {
    if (await isHealthy(`http://127.0.0.1:${SILERO_PORT}/health`)) return;
    const python = this.findCosyPython();
    const serverScript = path.join(this.legacyRoot, 'Silero', 'tts_server.py');
    if (!fs.existsSync(python) || !fs.existsSync(serverScript) || !fs.existsSync(runtime.model)) {
      throw new Error('Локальная Silero Russian не найдена.');
    }
    this.repairPortableVenv(python);
    if (!this.sileroProcess || this.sileroProcess.exitCode !== null) {
      this.sileroProcess = spawn(python, [
        serverScript,
        '--model', runtime.model,
        '--output', runtime.outputRoot,
        '--port', String(SILERO_PORT),
      ], {
        cwd: path.dirname(serverScript),
        windowsHide: true,
        detached: false,
        stdio: 'ignore',
      });
      this.sileroProcess.on('error', () => { this.sileroProcess = null; });
    }
    for (let attempt = 0; attempt < 120; attempt += 1) {
      if (await isHealthy(`http://127.0.0.1:${SILERO_PORT}/health`)) return;
      await delay(500);
    }
    throw new Error('Silero не успела запустить локальный сервер голосов.');
  }

  async prepareSileroRuntime() {
    const sourceModel = path.join(this.legacyRoot, 'Silero', 'v5_5_ru.pt');
    if (!fs.existsSync(sourceModel)) throw new Error('Модель Silero v5_5_ru не найдена.');
    const runtimeRoot = path.join(os.tmpdir(), 'MAN-GAMES-Silero-v5_5_ru');
    const model = path.join(runtimeRoot, 'v5_5_ru.pt');
    const outputRoot = path.join(runtimeRoot, 'output');
    await Promise.all([
      fsp.mkdir(runtimeRoot, { recursive: true }),
      fsp.mkdir(outputRoot, { recursive: true }),
    ]);
    if (!await sameFileSize(sourceModel, model)) await fsp.copyFile(sourceModel, model);
    return { model, outputRoot };
  }

  async ensureCosyVoice() {
    if (await isHealthy(`http://127.0.0.1:${COSYVOICE_PORT}/health`)) return;
    const python = this.findCosyPython();
    const serverScript = path.join(this.legacyRoot, 'CosyVoice', 'tts_server.py');
    if (!fs.existsSync(python) || !fs.existsSync(serverScript)) throw new Error('Локальная CosyVoice не найдена.');
    this.repairPortableVenv(python);
    if (!this.cosyProcess || this.cosyProcess.exitCode !== null) {
      this.cosyProcess = spawn(python, [serverScript, '--root', this.legacyRoot, '--port', String(COSYVOICE_PORT)], {
        cwd: path.dirname(serverScript),
        windowsHide: true,
        detached: false,
        stdio: 'ignore',
      });
      this.cosyProcess.on('error', () => { this.cosyProcess = null; });
    }
    for (let attempt = 0; attempt < 75; attempt += 1) {
      if (await isHealthy(`http://127.0.0.1:${COSYVOICE_PORT}/health`)) return;
      await delay(1000);
    }
    throw new Error('CosyVoice не успела загрузить модель. Проверьте локальный Python-сервер.');
  }

  findCosyPython() {
    if (process.env.COSYVOICE_PYTHON && fs.existsSync(process.env.COSYVOICE_PYTHON)) return process.env.COSYVOICE_PYTHON;
    const root = path.join(this.legacyRoot, 'Python');
    const runtime = path.join(root, 'cosyvoice-runtime', 'Scripts', 'python.exe');
    if (fs.existsSync(runtime)) return runtime;
    const direct = path.join(root, 'python.exe');
    if (fs.existsSync(direct)) return direct;
    try {
      for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        for (const candidate of [path.join(root, entry.name, 'python.exe'), path.join(root, entry.name, 'Scripts', 'python.exe'), path.join(root, entry.name, 'install', 'python.exe')]) {
          if (fs.existsSync(candidate)) return candidate;
        }
      }
    } catch { /* optional runtime */ }
    return direct;
  }

  repairPortableVenv(python) {
    if (path.basename(path.dirname(python)).toLowerCase() !== 'scripts') return;
    const configPath = path.join(path.dirname(path.dirname(python)), 'pyvenv.cfg');
    const pythonRoot = path.join(this.legacyRoot, 'Python');
    let baseHome = '';
    try {
      for (const entry of fs.readdirSync(pythonRoot, { withFileTypes: true })) {
        const candidate = entry.isDirectory() ? path.join(pythonRoot, entry.name, 'python.exe') : '';
        if (candidate && fs.existsSync(candidate)) { baseHome = path.dirname(candidate); break; }
      }
      if (!baseHome || !fs.existsSync(configPath)) return;
      const current = fs.readFileSync(configPath, 'utf8');
      const next = /^home\s*=.*$/m.test(current) ? current.replace(/^home\s*=.*$/m, `home = ${baseHome}`) : `home = ${baseHome}\n${current}`;
      if (next !== current) fs.writeFileSync(configPath, next, 'utf8');
    } catch { /* Windows Speech fallback remains available */ }
  }

  async synthesizeOpenAI(text, output, settings) {
    if (!process.env.OPENAI_API_KEY) throw new Error('OPENAI_API_KEY не настроен.');
    const model = ['tts-1-hd', 'tts-1', 'gpt-4o-mini-tts', 'gpt-audio-1.5'].includes(settings.voiceModel) ? settings.voiceModel : 'tts-1-hd';
    const voice = OPENAI_VOICES.some((item) => item.id === settings.voice) ? settings.voice : 'onyx';
    const instructions = buildVoiceInstructions(settings);
    const requestTimeoutMs = Math.max(5_000, Math.min(120_000, Number(settings.requestTimeoutMs) || 120_000));

    if (model === 'gpt-audio-1.5') {
      const response = await fetch('https://api.openai.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
        body: JSON.stringify({
          model,
          modalities: ['text', 'audio'],
          audio: { voice, format: 'wav' },
          messages: [
            { role: 'developer', content: instructions },
            { role: 'user', content: `Озвучь без дополнительных слов:\n${text}` },
          ],
        }),
        signal: AbortSignal.timeout(requestTimeoutMs),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error?.message || `OpenAI HTTP ${response.status}`);
      const audio = result?.choices?.[0]?.message?.audio?.data;
      if (!audio) throw new Error('Аудиомодель не вернула WAV.');
      await fsp.writeFile(output, Buffer.from(audio, 'base64'));
      return;
    }

    const body = { model, voice, input: text, response_format: 'wav' };
    if (model === 'gpt-4o-mini-tts') body.instructions = instructions;
    const response = await fetch('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result?.error?.message || `OpenAI HTTP ${response.status}`);
    }
    await fsp.writeFile(output, Buffer.from(await response.arrayBuffer()));
  }

  play(audioPath) {
    const child = spawn('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(this.appRoot, 'scripts', 'play-wav.ps1'), '-AudioFile', audioPath,
    ], { windowsHide: true, stdio: 'ignore' });
    this.playerProcesses.add(child);
    const release = () => { this.playerProcesses.delete(child); this.releaseAudio(audioPath).catch(() => {}); };
    child.once('error', release);
    child.once('exit', release);
  }

  trackTransient(audioPath) {
    const resolved = path.resolve(audioPath);
    this.transientFiles.add(resolved);
    const previous = this.transientTimers.get(resolved);
    if (previous) clearTimeout(previous);
    const timer = setTimeout(() => { this.releaseAudio(resolved).catch(() => {}); }, 15 * 60 * 1000);
    timer.unref?.();
    this.transientTimers.set(resolved, timer);
  }

  async releaseAudio(audioPath) {
    const resolved = path.resolve(audioPath);
    if (!this.transientFiles.has(resolved)) return false;
    this.transientFiles.delete(resolved);
    const timer = this.transientTimers.get(resolved);
    if (timer) clearTimeout(timer);
    this.transientTimers.delete(resolved);
    await fsp.unlink(resolved).catch(() => {});
    return true;
  }

  async clearTransient() {
    for (const child of this.playerProcesses) {
      try { child.kill(); } catch { /* already stopped */ }
    }
    this.playerProcesses.clear();
    await delay(150);
    const files = [...this.transientFiles];
    await Promise.all(files.map((filePath) => this.releaseAudio(filePath)));
  }

  close() {
    if (this.cosyProcess && this.cosyProcess.exitCode === null) this.cosyProcess.kill();
    this.cosyProcess = null;
    this.cosyWarmupPromise = null;
    this.cosyReady = false;
    this.cosyDevice = 'unknown';
    if (this.sileroProcess && this.sileroProcess.exitCode === null) this.sileroProcess.kill();
    this.sileroProcess = null;
    this.sileroWarmupPromise = null;
    this.sileroReady = false;
    this.sileroDevice = 'unknown';
    for (const timer of this.transientTimers.values()) clearTimeout(timer);
    this.transientTimers.clear();
    for (const child of this.playerProcesses) {
      try { child.kill(); } catch { /* already stopped */ }
    }
    this.playerProcesses.clear();
    for (const filePath of this.transientFiles) {
      try { fs.unlinkSync(filePath); } catch { /* already removed */ }
    }
    this.transientFiles.clear();
  }
}

function run(command, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    let output = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('Операция озвучивания превысила время ожидания.')); }, timeoutMs);
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    child.on('error', (error) => { clearTimeout(timer); reject(error); });
    child.on('exit', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(output);
      else reject(new Error(output.trim() || `Процесс завершился с кодом ${code}`));
    });
  });
}

function runWithInput(command, args, input, timeoutMs, cwd) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let output = '';
    let settled = false;
    const finish = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(output);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(new Error('Быстрый локальный голос превысил время ожидания.'));
    }, timeoutMs);
    child.stdout.on('data', (chunk) => { output += chunk.toString(); });
    child.stderr.on('data', (chunk) => { output += chunk.toString(); });
    child.on('error', finish);
    child.on('exit', (code) => finish(code === 0 ? null : new Error(output.trim() || `Процесс завершился с кодом ${code}`)));
    child.stdin.end(input, 'utf8');
  });
}

async function isHealthy(url) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(900) });
    return response.ok;
  } catch { return false; }
}

async function sameFileSize(source, target) {
  try {
    const [sourceStat, targetStat] = await Promise.all([fsp.stat(source), fsp.stat(target)]);
    return sourceStat.size === targetStat.size;
  } catch {
    return false;
  }
}

function delay(milliseconds) { return new Promise((resolve) => setTimeout(resolve, milliseconds)); }

function buildVoiceInstructions(settings) {
  const base = STYLE_INSTRUCTIONS[settings.voiceStyle] || STYLE_INSTRUCTIONS['frontier-noir'];
  const temperament = TEMPERAMENT_INSTRUCTIONS[settings.voiceTemperament] || TEMPERAMENT_INSTRUCTIONS.neutral;
  const rate = Number(settings.speechRate || 0.9);
  const pitch = Number(settings.speechPitch || 0.85);
  const tempo = rate < 0.82 ? 'очень медленный темп' : (rate < 0.96 ? 'неторопливый темп' : (rate > 1.08 ? 'быстрый темп' : 'естественный темп'));
  const tone = pitch < 0.8 ? 'низкий, тёмный тон' : (pitch > 1.05 ? 'более светлый тон' : 'средний уверенный тон');
  return `${base} ${temperament} Используй ${tempo}, ${tone}, живые смысловые паузы и естественные ударения. Не добавляй слов, которых нет в исходном тексте.`;
}

function realtimeVoiceFor(settings) {
  const temperament = String(settings.voiceTemperament || 'neutral');
  const style = String(settings.voiceStyle || 'frontier-noir');
  if (temperament === 'gentle') return 'coral';
  if (temperament === 'whisper') return 'ash';
  if (temperament === 'aggressive' || temperament === 'royal' || style === 'political-fantasy') return 'onyx';
  if (style === 'absurd-cosmos') return 'nova';
  if (style === 'epic-chronicle' || style === 'space-opera') return 'verse';
  return 'echo';
}

function humanizeVoiceName(value) {
  return String(value || 'Voice').replace(/[_-]+/g, ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function openAiRetryDelay(error) {
  const message = String(error?.message || '').toLowerCase();
  if (message.includes('429') || message.includes('quota') || message.includes('лимит')) return 5 * 60_000;
  return 60_000;
}

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

module.exports = { VoiceManager, OPENAI_VOICES, SILERO_VOICES };
