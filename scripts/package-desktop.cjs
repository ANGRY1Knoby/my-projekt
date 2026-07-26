'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

async function main() {
  const root = path.resolve(__dirname, '..');
  const electronExe = require('electron');
  const electronDist = path.dirname(electronExe);
  const outputRoot = path.join(root, 'release');
  const appPath = path.join(outputRoot, 'MAN.GAMES WORLD CORE-portable-win64');
  const legacyAppPath = path.join(outputRoot, 'MYTHOS Story Director-portable-win64');
  const stagedPortableAi = path.join(outputRoot, '.world-core-portable-ai-staging');
  const stagedPortableData = path.join(outputRoot, '.world-core-portable-data-staging');
  assertInside(outputRoot, appPath);
  assertInside(outputRoot, legacyAppPath);
  assertInside(outputRoot, stagedPortableAi);
  assertInside(outputRoot, stagedPortableData);
  if (await exists(stagedPortableAi) || await exists(stagedPortableData)) throw new Error('Найдена незавершённая staging-папка portable-данных. Проверьте release вручную.');
  let existingPortableAi = path.join(appPath, 'PortableAI');
  if (!await exists(existingPortableAi)) existingPortableAi = path.join(legacyAppPath, 'PortableAI');
  if (await exists(existingPortableAi)) await fsp.rename(existingPortableAi, stagedPortableAi);
  const existingPortableData = path.join(appPath, 'PortableData');
  if (await exists(existingPortableData)) await fsp.rename(existingPortableData, stagedPortableData);
  await fsp.rm(appPath, { recursive: true, force: true });
  await fsp.mkdir(appPath, { recursive: true });
  await fsp.cp(electronDist, appPath, { recursive: true, force: true });
  const bundledExe = path.join(appPath, 'electron.exe');
  const productExe = path.join(appPath, 'MAN.GAMES WORLD CORE.exe');
  await fsp.rename(bundledExe, productExe);

  const appRoot = path.join(appPath, 'resources', 'app');
  await fsp.mkdir(appRoot, { recursive: true });
  for (const folder of ['desktop', 'lib', 'public']) {
    await fsp.cp(path.join(root, folder), path.join(appRoot, folder), { recursive: true, force: true });
  }
  await fsp.mkdir(path.join(appRoot, 'scripts'), { recursive: true });
  await Promise.all([
    fsp.copyFile(path.join(root, 'scripts', 'speak.ps1'), path.join(appRoot, 'scripts', 'speak.ps1')),
    fsp.copyFile(path.join(root, 'scripts', 'play-wav.ps1'), path.join(appRoot, 'scripts', 'play-wav.ps1')),
  ]);
  await fsp.copyFile(path.join(root, 'server.js'), path.join(appRoot, 'server.js'));
  await fsp.writeFile(path.join(appRoot, 'package.json'), `${JSON.stringify({
    name: 'man-games-world-core',
    productName: 'MAN.GAMES WORLD CORE',
    version: '0.11.0',
    private: true,
    main: 'desktop/main.cjs',
  }, null, 2)}\n`, 'utf8');

  await fsp.writeFile(path.join(appPath, 'runtime-config.json'), '{\n  "portable": true\n}\n', 'utf8');
  const portableData = path.join(appPath, 'PortableData');
  const portableAi = path.join(appPath, 'PortableAI');
  if (await exists(stagedPortableData)) await fsp.rename(stagedPortableData, portableData);
  else await fsp.mkdir(portableData, { recursive: true });
  if (await exists(stagedPortableAi)) await fsp.rename(stagedPortableAi, portableAi);
  else await fsp.mkdir(portableAi, { recursive: true });
  const legacyPortableData = path.join(legacyAppPath, 'PortableData');
  if (await exists(legacyPortableData)) await fsp.cp(legacyPortableData, portableData, { recursive: true, force: false });
  const portableAiTemplate = path.join(root, 'portable-ai-template');
  if (await exists(portableAiTemplate)) await fsp.cp(portableAiTemplate, portableAi, { recursive: true, force: true });
  await cleanupPortableAi(portableAi);
  await fsp.writeFile(path.join(portableData, 'settings.env.example'), 'OPENAI_API_KEY=\nOPENAI_MODEL=gpt-5.6-sol\n', 'utf8');
  await fsp.writeFile(path.join(appPath, 'ПЕРЕНОСИМАЯ ВЕРСИЯ.txt'), 'MAN.GAMES / ЯДРО МИРА — переносимая версия\r\n\r\n1. Копируйте всю папку целиком на флешку.\r\n2. Запускайте MAN.GAMES WORLD CORE.exe. Установка не требуется.\r\n3. Хроники и живая цепочка событий по умолчанию хранятся в Документы\\MAN.GAMES - ЯДРО МИРА\\WorldProjects; другую папку можно выбрать во вкладке «Настройки».\r\n4. Игры Steam обнаруживаются автоматически; путь также можно выбрать вручную.\r\n5. MAN.AI уже находится в PortableAI\\Ollama и запускается программой автоматически на отдельном локальном порту.\r\n6. Для срочных событий используется быстрый Piper или OpenAI Neural Voice; CosyVoice остаётся режимом локального качества. Удаление временных WAV настраивается во вкладке «Настройки».\r\n7. После обновления нажмите «Создать и установить новый мод», затем включите MAN.GAMES / ЯДРО МИРА в RimWorld.\r\n', 'utf8');
  if (await exists(legacyAppPath)) {
    try {
      await fsp.rm(legacyAppPath, { recursive: true, force: true });
    } catch (error) {
      if (!['EBUSY', 'EPERM'].includes(error.code)) throw error;
      await fsp.writeFile(path.join(legacyAppPath, 'ЭТА ВЕРСИЯ УСТАРЕЛА.txt'), 'Закройте MYTHOS Story Director и запускайте новую сборку: ..\\MAN.GAMES WORLD CORE-portable-win64\\MAN.GAMES WORLD CORE.exe\r\n', 'utf8').catch(() => {});
      process.stderr.write('Старая сборка сейчас запущена и будет удалена после её закрытия при следующей пересборке.\n');
    }
  }
  process.stdout.write(`${appPath}\n`);
}

function assertInside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Небезопасный путь выходной папки.');
}

async function exists(filePath) { try { await fsp.access(filePath); return true; } catch { return false; } }

async function cleanupPortableAi(portableAi) {
  const removableDirectories = [
    path.join(portableAi, 'CosyVoice', '__pycache__'),
    path.join(portableAi, 'Silero', '__pycache__'),
    path.join(portableAi, 'CosyVoice', 'repository', '.git'),
    path.join(portableAi, 'CosyVoice', 'repository', '.github'),
    path.join(portableAi, 'CosyVoice', 'repository', 'docker'),
    path.join(portableAi, 'CosyVoice', 'repository', 'examples'),
    path.join(portableAi, 'Python', '.temp'),
    path.join(portableAi, 'Python', 'cpython-3.10-windows-x86_64-none'),
  ];
  for (const target of removableDirectories) await fsp.rm(target, { recursive: true, force: true });

  const output = path.join(portableAi, 'CosyVoice', 'output');
  if (await exists(output)) {
    for (const entry of await fsp.readdir(output, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.wav')) await fsp.rm(path.join(output, entry.name), { force: true });
    }
  }

  const sileroOutput = path.join(portableAi, 'Silero', 'output');
  if (await exists(sileroOutput)) {
    for (const entry of await fsp.readdir(sileroOutput, { withFileTypes: true })) {
      if (entry.isFile() && entry.name.toLowerCase().endsWith('.wav')) await fsp.rm(path.join(sileroOutput, entry.name), { force: true });
    }
  }

  for (const name of ['app.ico', 'ollama app.exe', 'unins000.dat', 'unins000.exe', 'unins000.msg']) {
    await fsp.rm(path.join(portableAi, 'Ollama', name), { force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
