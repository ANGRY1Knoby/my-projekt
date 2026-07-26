'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const VERSION = '0.11.0';

async function main() {
  const root = path.resolve(__dirname, '..');
  const app = path.join(root, 'release', 'MAN.GAMES WORLD CORE-portable-win64');
  if (!fs.existsSync(path.join(app, 'MAN.GAMES WORLD CORE.exe'))) throw new Error('Сначала выполните pnpm run pack:win.');
  const output = path.join(root, 'release', `github-release-v${VERSION}`);
  const staging = path.join(root, 'release', `.installer-core-v${VERSION}`);
  assertInside(path.join(root, 'release'), output);
  assertInside(path.join(root, 'release'), staging);
  await fsp.rm(output, { recursive: true, force: true });
  await fsp.rm(staging, { recursive: true, force: true });
  await fsp.mkdir(output, { recursive: true });
  await fsp.mkdir(staging, { recursive: true });

  for (const entry of await fsp.readdir(app, { withFileTypes: true })) {
    if (['PortableAI', 'PortableData'].includes(entry.name)) continue;
    const source = path.join(app, entry.name);
    const target = path.join(staging, entry.name);
    if (entry.isDirectory()) await fsp.cp(source, target, { recursive: true, force: true });
    else await fsp.copyFile(source, target);
  }
  await overlayCurrentApplication(root, staging);
  const piperSource = path.join(app, 'PortableAI', 'Piper');
  if (!fs.existsSync(piperSource)) throw new Error('В portable-сборке отсутствует Piper.');
  await fsp.cp(piperSource, path.join(staging, 'PortableAI', 'Piper'), { recursive: true, force: true });
  const sileroSource = path.join(app, 'PortableAI', 'Silero');
  if (!fs.existsSync(path.join(sileroSource, 'v5_5_ru.pt'))) throw new Error('В portable-сборке отсутствует Silero v5.5 RU.');
  await fsp.cp(sileroSource, path.join(staging, 'PortableAI', 'Silero'), { recursive: true, force: true });
  await fsp.mkdir(path.join(staging, 'PortableData'), { recursive: true });
  await fsp.copyFile(path.join(app, 'PortableData', 'settings.env.example'), path.join(staging, 'PortableData', 'settings.env.example'));

  const coreZip = path.join(output, `MAN.GAMES-WORLD-CORE-v${VERSION}-core.zip`);
  const archive = spawnSync('tar.exe', ['-a', '-c', '-f', coreZip, '-C', staging, '.'], { stdio: 'inherit', windowsHide: true });
  if (archive.status !== 0) throw new Error('Не удалось создать ZIP программного ядра.');
  const coreHash = await sha256(coreZip);

  const template = await fsp.readFile(path.join(root, 'installer', 'ManGamesSetup.cs'), 'utf8');
  if (!template.includes('__CORE_SHA256__')) throw new Error('В шаблоне установщика отсутствует маркер SHA-256.');
  const generatedSource = path.join(staging, 'ManGamesSetup.generated.cs');
  await fsp.writeFile(generatedSource, template.replace('__CORE_SHA256__', coreHash), 'utf8');
  const setupExe = path.join(output, 'MAN.GAMES-WORLD-CORE-Setup.exe');
  const csc = path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const compile = spawnSync(csc, [
    '/nologo', '/target:winexe', '/optimize+', `/out:${setupExe}`,
    '/reference:System.Windows.Forms.dll',
    '/reference:System.Drawing.dll',
    '/reference:System.IO.Compression.dll',
    '/reference:System.IO.Compression.FileSystem.dll',
    generatedSource,
  ], { stdio: 'inherit', windowsHide: true });
  if (compile.status !== 0) throw new Error('Не удалось собрать установщик.');

  const manifest = {
    version: VERSION,
    setup: { file: path.basename(setupExe), sha256: await sha256(setupExe), bytes: (await fsp.stat(setupExe)).size },
    core: { file: path.basename(coreZip), sha256: coreHash, bytes: (await fsp.stat(coreZip)).size },
    baseRelease: 'v0.6.0',
    bundledModel: 'MAN.AI',
    modelSource: 'qwen3:14b',
  };
  await fsp.writeFile(path.join(output, 'release-manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  await fsp.rm(staging, { recursive: true, force: true });
  process.stdout.write(`${JSON.stringify({ ok: true, output, ...manifest }, null, 2)}\n`);
}

async function overlayCurrentApplication(root, staging) {
  const appRoot = path.join(staging, 'resources', 'app');
  assertInside(staging, appRoot);
  for (const folder of ['desktop', 'lib', 'public']) {
    const target = path.join(appRoot, folder);
    await fsp.rm(target, { recursive: true, force: true });
    await fsp.cp(path.join(root, folder), target, { recursive: true, force: true });
  }
  const scriptsRoot = path.join(appRoot, 'scripts');
  await fsp.rm(scriptsRoot, { recursive: true, force: true });
  await fsp.mkdir(scriptsRoot, { recursive: true });
  await Promise.all([
    fsp.copyFile(path.join(root, 'scripts', 'speak.ps1'), path.join(scriptsRoot, 'speak.ps1')),
    fsp.copyFile(path.join(root, 'scripts', 'play-wav.ps1'), path.join(scriptsRoot, 'play-wav.ps1')),
    fsp.copyFile(path.join(root, 'server.js'), path.join(appRoot, 'server.js')),
  ]);
  await fsp.writeFile(path.join(appRoot, 'package.json'), `${JSON.stringify({
    name: 'man-games-world-core',
    productName: 'MAN.GAMES WORLD CORE',
    version: VERSION,
    private: true,
    main: 'desktop/main.cjs',
  }, null, 2)}\n`, 'utf8');
}

async function sha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex').toUpperCase()));
  });
}

function assertInside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Небезопасный путь сборки.');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
