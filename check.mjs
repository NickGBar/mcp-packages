// Проверка данных статьи: скачивает те же версии 200 пакетов, сверяет контрольные суммы и ищет признаки заново.
// Скачает около 450 МБ в out/archives, повторный запуск обходится без этого.
//
//   node check.mjs                          все пакеты
//   node check.mjs @brave/brave-search-mcp-server    одно имя: показать найденные места вместе с кодом вокруг

import { DATA, download, each, findSigns, packageInfo, readJSON, sources } from './lib.mjs';

const packages = (await readJSON(`${DATA}packages.json`)).filter(x => !x.skip);
const wanted = process.argv[2];

async function read(pkg) {
  const info = await packageInfo(pkg);
  if (!info?.url) throw new Error('этой версии больше нет');
  if (info.checksum !== pkg.checksum) throw new Error('в реестре другая контрольная сумма');
  return sources(await download(info));
}

if (wanted) {
  const pkg = packages.find(x => x.name === wanted);
  if (!pkg) throw new Error(`В выборке нет пакета ${wanted}`);
  const files = await read(pkg);
  console.log(`${pkg.registry}:${pkg.name} ${pkg.version}, репозиторий ${pkg.repo}`);
  for (const [sign, { file, line, match }] of Object.entries(findSigns(files).found)) {
    const text = files.find(f => f.path === file).text.split('\n')[line - 1];
    const at = Math.max(0, text.indexOf(match.slice(0, 20)));
    console.log(`\n${sign}: ${file}:${line}\n  ${text.slice(Math.max(0, at - 80), at + 160).trim()}`);
  }
} else {
  const results = await each(packages, 12, async pkg => {
    const { toolFiles, found } = findSigns(await read(pkg));
    return { same: toolFiles === pkg.toolFiles && JSON.stringify(found) === JSON.stringify(pkg.found) };
  });
  results.forEach((result, i) => { if (!result.same) console.log(`${packages[i].name} ${packages[i].version}: ${result.error || 'результат отличается'}`); });
  const same = results.filter(x => x.same).length;
  console.log(`Совпало ${same} из ${packages.length}`);
  process.exitCode = same === packages.length ? 0 : 1;
}
