'use strict';

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const { detectRimWorld, bridgeSource, buildWithCsc, findCompiler } = require('../lib/rimworld-integration');

async function main() {
  const game = await detectRimWorld();
  if (!game.found) throw new Error('RimWorld не найден для проверки сборки.');
  const managed = path.join(game.gamePath, 'RimWorldWin64_Data', 'Managed');
  const compiler = await findCompiler();
  if (!compiler) throw new Error('Системный компилятор C# не найден.');
  const root = path.join(__dirname, '..', '.test-output', 'rimworld-mod');
  const sourceDir = path.join(root, 'Source');
  const assemblyDir = path.join(root, '1.6', 'Assemblies');
  await fsp.rm(root, { recursive: true, force: true });
  await Promise.all([fsp.mkdir(sourceDir, { recursive: true }), fsp.mkdir(assemblyDir, { recursive: true })]);
  const source = bridgeSource('http://127.0.0.1:4173');
  if (!source.includes('rimworld-thought-memory') || !source.includes('rimworld-job')) throw new Error('Мост не содержит сбор мыслей и значимых действий NPC.');
  if (!source.includes('speaker') || !source.includes('listener') || !source.includes('initiator')) throw new Error('Мост не сохраняет роли говорящего и собеседника.');
  if (!source.includes('rimworld-playlog')) throw new Error('Мост не помечает журнал вкладки «Социум» как доверенный источник.');
  if (source.includes('Messages.Message("ЯДРО МИРА: " + narration')) throw new Error('Мост озвучивает или показывает ещё не подтверждённый игрой текст режиссёра.');
  if (!source.includes('runInBackground')) throw new Error('Мост не включает фоновую работу при свёрнутой игре.');
  await fsp.writeFile(path.join(sourceDir, 'MythosStoryDirector.cs'), source, 'utf8');
  const result = await buildWithCsc(sourceDir, assemblyDir, managed, compiler);
  if (!result.success) throw new Error(result.message);
  process.stdout.write(`${JSON.stringify({ ok: true, gamePath: game.gamePath, dll: path.join(assemblyDir, 'MythosStoryDirector.dll') })}\n`);
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
