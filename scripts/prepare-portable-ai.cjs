'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

async function main() {
  const root = path.resolve(__dirname, '..');
  const releaseRoot = path.join(root, 'release');
  const apps = (await fsp.readdir(releaseRoot, { withFileTypes: true })).filter((entry) => entry.isDirectory() && entry.name.startsWith('MAN.GAMES WORLD CORE-portable-win64'));
  if (!apps.length) throw new Error('Сначала выполните pnpm run pack:win.');
  const target = path.join(releaseRoot, apps[0].name, 'PortableAI', 'Ollama');
  const sourceProgram = process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Ollama') : '';
  const sourceModels = process.env.USERPROFILE ? path.join(process.env.USERPROFILE, '.ollama', 'models') : '';
  if (!fs.existsSync(sourceProgram) || !fs.existsSync(sourceModels)) throw new Error('Локальная установка Ollama или модели не найдены.');
  await fsp.mkdir(target, { recursive: true });
  const model = process.env.MAN_AI_SOURCE_MODEL || 'qwen3:14b';
  const [modelName, modelTag = 'latest'] = model.split(':');
  const manifest = path.join(sourceModels, 'manifests', 'registry.ollama.ai', 'library', modelName, modelTag);
  if (!fs.existsSync(manifest)) throw new Error(`Локальная модель ${model} не найдена.`);
  process.stdout.write(`Копирование runtime MAN.AI на основе ${model}. Это может занять несколько минут.\n`);
  await fsp.cp(sourceProgram, target, { recursive: true, force: true });
  for (const name of ['app.ico', 'ollama app.exe', 'unins000.dat', 'unins000.exe', 'unins000.msg']) {
    await fsp.rm(path.join(target, name), { force: true });
  }
  const targetModels = path.join(target, 'models');
  const relativeModels = path.relative(path.resolve(target), path.resolve(targetModels));
  if (!relativeModels || relativeModels.startsWith('..') || path.isAbsolute(relativeModels)) throw new Error('Небезопасный путь каталога моделей.');
  await fsp.rm(targetModels, { recursive: true, force: true });
  const targetManifest = path.join(targetModels, 'manifests', 'registry.ollama.ai', 'library', 'man-ai', 'latest');
  await fsp.mkdir(path.dirname(targetManifest), { recursive: true });
  await fsp.copyFile(manifest, targetManifest);
  const manifestJson = JSON.parse(await fsp.readFile(manifest, 'utf8'));
  const digests = [manifestJson.config, ...(manifestJson.layers || [])].map((item) => item?.digest).filter(Boolean);
  await fsp.mkdir(path.join(targetModels, 'blobs'), { recursive: true });
  for (const digest of digests) {
    const fileName = digest.replace(':', '-');
    await fsp.copyFile(path.join(sourceModels, 'blobs', fileName), path.join(targetModels, 'blobs', fileName));
  }
  process.stdout.write(`MAN.AI подготовлена как man-ai:latest: ${target}\n`);
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
