// Что меняют два решения, с которых я начал: пропускать «служебные» папки и читать у PyPI исходники вместо wheel.
// Версии пакетов и правила поиска те же, что в статье, поэтому разница только от этих решений.

import { DATA, download, each, findSigns, key, packageInfo, readJSON, sources } from './lib.mjs';

const SERVICE = /(?:^|\/)(?:node_modules|tests?|__tests__|spec|examples?|docs?|benchmarks?|scripts)\/|\.(?:test|spec)\.\w+$|(?:^|\/)(?:test_[^/]*|conftest|setup)\.py$/i;
const KEYS = ['network', 'files', 'commands'];
const packages = (await readJSON(`${DATA}packages.json`)).filter(x => !x.skip);

const before = await each(packages, 12, async pkg => {
  const info = await packageInfo(pkg, { type: 'sdist' });
  if (!info?.url) return { none: true }; // исходники не выложены
  const archive = await download(info);
  if (!archive) return { none: true };
  return findSigns(sources(archive).filter(file => !SERVICE.test(file.path)));
});

const errors = before.flatMap((x, i) => (x.error ? [`${packages[i].name}: ${x.error}`] : []));
if (errors.length) throw new Error(`Не прочитано: ${errors.join('; ')}`);

for (const registry of ['npm', 'pypi']) {
  const rows = packages.flatMap((pkg, i) => {
    if (pkg.registry !== registry || before[i].none) return [];
    const lost = KEYS.filter(k => pkg.found[k] && !before[i].found[k]);
    const extra = KEYS.filter(k => !pkg.found[k] && before[i].found[k]);
    return [{ pkg, lost, extra }];
  });
  const changed = rows.filter(x => x.lost.length || x.extra.length);
  console.log(`\n${registry === 'npm' ? 'npm, без служебных папок' : 'PyPI, исходники без служебных папок вместо wheel'}: набор признаков другой у ${changed.length} из ${rows.length}`);
  for (const { pkg, lost, extra } of changed) console.log(`  ${key(pkg)} ${pkg.version}${lost.length ? `, пропущено: ${lost}` : ''}${extra.length ? `, лишнее: ${extra}` : ''}`);
}

const table = (title, list) => console.log(`${title.padEnd(12)} серверов ${list.length}, ${KEYS.map(k => `${k} ${list.filter(x => x.found[k]).length}`).join(', ')}`);
console.log('\nОбщая таблица до ручной проверки');
const isServer = x => x.toolFiles && /mcp/i.test(x.name);
table('как сначала', packages.map((pkg, i) => (before[i].none ? pkg : { ...pkg, ...before[i] })).filter(isServer));
table('как в статье', packages.filter(isServer));
