'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const { app, BrowserWindow, dialog, ipcMain, powerSaveBlocker, shell } = require('electron');

const PORT = 4173;
const MAN_AI_PORT = 11435;
const MAN_AI_BASE_URL = `http://127.0.0.1:${MAN_AI_PORT}`;
let mainWindow;
let portableOllamaProcess;
let mythosCore;
let backgroundServiceBlocker = null;

function readRuntimeConfig() {
  const candidates = [
    path.join(path.dirname(process.execPath), 'runtime-config.json'),
    path.join(__dirname, '..', 'runtime-config.json'),
  ];
  for (const candidate of candidates) {
    try { return JSON.parse(fs.readFileSync(candidate, 'utf8')); } catch { /* optional config */ }
  }
  return {};
}

function writableRuntimeConfigPath() {
  return app.isPackaged ? path.join(path.dirname(process.execPath), 'runtime-config.json') : path.join(__dirname, '..', 'runtime-config.json');
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1480,
    height: 930,
    minWidth: 1080,
    minHeight: 720,
    backgroundColor: '#0b0d0c',
    show: false,
    title: 'MAN.GAMES / ЯДРО МИРА',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });
  mainWindow.removeMenu();
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(`http://127.0.0.1:${PORT}`)) event.preventDefault();
  });
  mainWindow.once('ready-to-show', () => mainWindow.show());
  await waitForServer();
  await mainWindow.loadURL(`http://127.0.0.1:${PORT}`);
}

function waitForServer() {
  return new Promise((resolve, reject) => {
    let attempts = 0;
    const probe = () => {
      attempts += 1;
      const request = http.get(`http://127.0.0.1:${PORT}/api/health`, (response) => {
        response.resume();
        if (response.statusCode === 200) resolve();
        else retry();
      });
      request.on('error', retry);
      request.setTimeout(800, () => { request.destroy(); retry(); });
    };
    const retry = () => {
      if (attempts > 60) reject(new Error('Локальное ядро не запустилось.'));
      else setTimeout(probe, 150);
    };
    probe();
  });
}

ipcMain.handle('mythos:pick-directory', async (_event, title) => {
  const result = await dialog.showOpenDialog(mainWindow, { title: String(title || 'Выберите папку игры'), properties: ['openDirectory'] });
  return result.canceled ? '' : result.filePaths[0];
});

ipcMain.handle('mythos:open-path', async (_event, targetPath) => {
  const value = String(targetPath || '');
  if (!value) return 'Путь не указан.';
  return shell.openPath(value);
});

ipcMain.handle('mythos:set-data-directory', async (_event, input = {}) => {
  const rawTarget = String(input.targetPath || '').trim();
  if (!rawTarget || !path.isAbsolute(rawTarget)) throw new Error('Выберите абсолютный путь к папке историй.');
  const target = path.resolve(rawTarget);
  const source = path.resolve(process.env.MYTHOS_DATA_DIR || '');
  const migrate = input.migrate !== false;
  if (migrate && target !== source && (isInside(source, target) || isInside(target, source))) {
    throw new Error('Новая папка не должна находиться внутри текущей папки историй или содержать её.');
  }
  await fsp.mkdir(target, { recursive: true });
  const targetRegistry = path.join(target, 'Memory', 'Settlements', 'projects.json');
  if (migrate && target !== source && fs.existsSync(targetRegistry)) {
    throw new Error('В выбранной папке уже есть другая библиотека ЯДРА МИРА. Снимите перенос или выберите пустую папку.');
  }
  if (migrate && target !== source && fs.existsSync(source)) {
    await fsp.cp(source, target, { recursive: true, force: false, errorOnExist: true });
  }
  const configPath = writableRuntimeConfigPath();
  const config = { ...readRuntimeConfig(), portable: true, dataDir: target };
  const temporary = `${configPath}.${process.pid}.tmp`;
  await fsp.writeFile(temporary, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  await fsp.rename(temporary, configPath);
  return { ok: true, dataDir: target, migrated: migrate && target !== source, requiresRestart: target !== source };
});

ipcMain.handle('mythos:restart', () => {
  app.relaunch();
  app.exit(0);
  return true;
});

app.whenReady().then(async () => {
  backgroundServiceBlocker = powerSaveBlocker.start('prevent-app-suspension');
  const config = readRuntimeConfig();
  const portableRoot = app.isPackaged ? path.dirname(process.execPath) : path.join(__dirname, '..');
  const portableData = path.join(portableRoot, 'PortableData');
  process.env.MYTHOS_DESKTOP = '1';
  process.env.PORT = String(PORT);
  process.env.MYTHOS_PORTABLE_ROOT = portableRoot;
  process.env.OLLAMA_BASE_URL = MAN_AI_BASE_URL;
  process.env.OLLAMA_MODEL = 'man-ai:latest';
  const configuredDataDir = typeof config.dataDir === 'string' && path.isAbsolute(config.dataDir) && fs.existsSync(config.dataDir) ? config.dataDir : '';
  const legacyDataDir = path.join(app.getPath('documents'), 'MYTHOS Story Director', 'WorldProjects');
  const brandedDataDir = path.join(app.getPath('documents'), 'MAN.GAMES - ЯДРО МИРА', 'WorldProjects');
  process.env.MYTHOS_DATA_DIR = configuredDataDir || (fs.existsSync(legacyDataDir) ? legacyDataDir : brandedDataDir);
  const envFile = config.envFile || path.join(portableData, 'settings.env');
  if (fs.existsSync(envFile)) process.env.MYTHOS_ENV_FILE = envFile;
  const voiceAssets = config.voiceAssets || path.join(portableRoot, 'PortableAI');
  if (fs.existsSync(voiceAssets)) process.env.MYTHOS_VOICE_ASSETS = voiceAssets;
  await startPortableOllama(portableRoot);
  warmManAi().catch(() => {});
  mythosCore = require('../server.js');
  mythosCore.voiceManager.warmupSilero().catch(() => {});
  await createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
}).catch((error) => {
  dialog.showErrorBox('MAN.GAMES / ЯДРО МИРА не запустилось', error.message);
  app.quit();
});

async function startPortableOllama(portableRoot) {
  if (await isOllamaReady()) return;
  const executable = path.join(portableRoot, 'PortableAI', 'Ollama', 'ollama.exe');
  if (!fs.existsSync(executable)) return;
  const models = path.join(portableRoot, 'PortableAI', 'Ollama', 'models');
  portableOllamaProcess = spawn(executable, ['serve'], {
    cwd: path.dirname(executable),
    windowsHide: true,
    stdio: 'ignore',
    env: { ...process.env, OLLAMA_MODELS: models, OLLAMA_HOST: `127.0.0.1:${MAN_AI_PORT}` },
  });
  portableOllamaProcess.on('error', () => { portableOllamaProcess = null; });
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (await isOllamaReady()) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

function isOllamaReady() {
  return new Promise((resolve) => {
    const request = http.get(`${MAN_AI_BASE_URL}/api/tags`, (response) => { response.resume(); resolve(response.statusCode === 200); });
    request.on('error', () => resolve(false));
    request.setTimeout(600, () => { request.destroy(); resolve(false); });
  });
}

async function warmManAi() {
  if (!await isOllamaReady()) return;
  await fetch(`${MAN_AI_BASE_URL}/api/generate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'man-ai:latest', prompt: '', stream: false, keep_alive: '30m' }),
    signal: AbortSignal.timeout(180_000),
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  if (backgroundServiceBlocker !== null && powerSaveBlocker.isStarted(backgroundServiceBlocker)) powerSaveBlocker.stop(backgroundServiceBlocker);
  backgroundServiceBlocker = null;
  mythosCore?.voiceManager?.close?.();
  if (portableOllamaProcess && portableOllamaProcess.exitCode === null) portableOllamaProcess.kill();
});

function isInside(parent, child) {
  const relative = path.relative(parent, child);
  return Boolean(relative) && !relative.startsWith('..') && !path.isAbsolute(relative);
}
