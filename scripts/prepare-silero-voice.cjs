'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const MODEL_URL = 'https://models.silero.ai/models/tts/ru/v5_5_ru.pt';
const MODEL_BYTES = 145420684;
const MODEL_SHA256 = '50081637B602126EE06CB3BC8A744D25651D2DA149EE8864B9A379BFDD934437';

async function main() {
  const root = path.resolve(__dirname, '..');
  const releaseRoot = path.join(root, 'release');
  const app = path.join(releaseRoot, 'MAN.GAMES WORLD CORE-portable-win64');
  if (!fs.existsSync(path.join(app, 'MAN.GAMES WORLD CORE.exe'))) {
    throw new Error('Сначала соберите portable-приложение.');
  }
  const sileroRoot = path.join(app, 'PortableAI', 'Silero');
  const model = path.join(sileroRoot, 'v5_5_ru.pt');
  await fsp.mkdir(sileroRoot, { recursive: true });

  if (await isExpectedModel(model)) {
    process.stdout.write(`Silero v5.5 RU уже готова: ${model}\n`);
    return;
  }

  const temporary = `${model}.${process.pid}.download`;
  await fsp.rm(temporary, { force: true });
  process.stdout.write('Загрузка Silero v5.5 RU (русские женские голоса и автоударения)…\n');
  try {
    const response = await fetch(MODEL_URL, { redirect: 'follow', signal: AbortSignal.timeout(10 * 60_000) });
    if (!response.ok || !response.body) throw new Error(`Silero HTTP ${response.status}`);
    await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(temporary, { flags: 'wx' }));
    if (!await isExpectedModel(temporary)) throw new Error('Загруженная модель Silero повреждена или имеет неверную версию.');
    await fsp.rm(model, { force: true });
    await fsp.rename(temporary, model);
  } finally {
    await fsp.rm(temporary, { force: true });
  }
  process.stdout.write(`Silero v5.5 RU подготовлена: ${model}\n`);
}

async function isExpectedModel(filePath) {
  try {
    const stat = await fsp.stat(filePath);
    if (!stat.isFile() || stat.size !== MODEL_BYTES) return false;
    return await sha256(filePath) === MODEL_SHA256;
  } catch {
    return false;
  }
}

function sha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex').toUpperCase()));
  });
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
