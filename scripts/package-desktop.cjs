'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

async function main() {
  const root = path.resolve(__dirname, '..');
  const electronExe = require('electron');
  const electronDist = path.dirname(electronExe);
  const outputRoot = path.join(root, 'release');
  const appPath = path.join(outputRoot, 'MYTHOS Story Director-portable-win64');
  const stagedPortableAi = path.join(outputRoot, '.mythos-portable-ai-staging');
  assertInside(outputRoot, appPath);
  assertInside(outputRoot, stagedPortableAi);
  if (await exists(stagedPortableAi)) throw new Error('Найдена незавершённая staging-папка PortableAI. Проверьте release вручную.');
  const existingPortableAi = path.join(appPath, 'PortableAI');
  if (await exists(existingPortableAi)) await fsp.rename(existingPortableAi, stagedPortableAi);
  await fsp.rm(appPath, { recursive: true, force: true });
  await fsp.mkdir(appPath, { recursive: true });
  await fsp.cp(electronDist, appPath, { recursive: true, force: true });
  const bundledExe = path.join(appPath, 'electron.exe');
  const productExe = path.join(appPath, 'MYTHOS Story Director.exe');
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
    name: 'mythos-story-director',
    productName: 'MYTHOS Story Director',
    version: '0.7.0',
    private: true,
    main: 'desktop/main.cjs',
  }, null, 2)}\n`, 'utf8');

  await fsp.writeFile(path.join(appPath, 'runtime-config.json'), '{\n  "portable": true\n}\n', 'utf8');
  const portableData = path.join(appPath, 'PortableData');
  const portableAi = path.join(appPath, 'PortableAI');
  await fsp.mkdir(portableData, { recursive: true });
  if (await exists(stagedPortableAi)) await fsp.rename(stagedPortableAi, portableAi);
  else await fsp.mkdir(portableAi, { recursive: true });
  const portableAiTemplate = path.join(root, 'portable-ai-template');
  if (await exists(portableAiTemplate)) await fsp.cp(portableAiTemplate, portableAi, { recursive: true, force: true });
  await fsp.writeFile(path.join(portableData, 'settings.env.example'), 'OPENAI_API_KEY=\nOPENAI_MODEL=gpt-5.6-sol\n', 'utf8');
  await fsp.writeFile(path.join(appPath, 'ПЕРЕНОСИМАЯ ВЕРСИЯ.txt'), 'MYTHOS Story Director — переносимая версия\r\n\r\n1. Копируйте всю папку целиком на флешку.\r\n2. Запускайте MYTHOS Story Director.exe. Установка не требуется.\r\n3. Хроники и живая цепочка событий по умолчанию хранятся в Документы\\MYTHOS Story Director\\WorldProjects; другую папку можно выбрать во вкладке «Настройки».\r\n4. Игры Steam обнаруживаются автоматически; путь также можно выбрать вручную.\r\n5. Ollama и qwen3:4b уже находятся в PortableAI\\Ollama и запускаются программой автоматически.\r\n6. Для срочных событий используется быстрый Piper или OpenAI Neural Voice; CosyVoice остаётся режимом локального качества. Временные WAV удаляются после воспроизведения.\r\n7. После обновления нажмите «Создать и установить новый мод», затем включите MYTHOS Story Director в RimWorld.\r\n', 'utf8');
  process.stdout.write(`${appPath}\n`);
}

function assertInside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Небезопасный путь выходной папки.');
}

async function exists(filePath) { try { await fsp.access(filePath); return true; } catch { return false; } }

main().catch((error) => { console.error(error); process.exitCode = 1; });
