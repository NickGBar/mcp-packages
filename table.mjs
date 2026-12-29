// Все цифры статьи из сохранённых данных, без сети.
//
//   node table.mjs        данные статьи (папка data)
//   node table.mjs out    ваш новый запуск (папка out). Ручные поправки к нему не применяются: их проверяли для других версий

import { DATA, OUT, readJSON } from './lib.mjs';

const own = process.argv[2] === 'out';
const DIR = own ? OUT : DATA;
const registry = await readJSON(`${DIR}registry-summary.json`);
const packages = await readJSON(`${DIR}packages.json`);
const manual = own ? { falseMatches: [], marksOnlyInSdk: [], computedDestructive: [] } : await readJSON(`${DATA}manual.json`);

const percent = (n, of) => `${n} (${Math.round((n / of) * 100)} %)`;
const count = (list, test) => list.filter(test).length;
const names = list => list.map(x => x.name).join(', ');

console.log(`РЕЕСТР, ${registry.date}
  серверов ${registry.servers}, активных ${registry.active}, из них только удалённых ${percent(registry.remoteOnly, registry.active)}
  с локальным пакетом: npm ${registry.npm}, PyPI ${registry.pypi}
  живых репозиториев GitHub ${registry.liveRepos}: без звёзд ${percent(registry.stars[0], registry.liveRepos)}, от 10 — ${registry.stars['10+']}, от 100 — ${registry.stars['100+']}, от 1000 — ${registry.stars['1000+']}`);

const sample = packages.filter(x => !x.skip);
const skipped = Object.entries(Object.groupBy(packages.filter(x => x.skip), x => x.skip)).map(([why, list]) => `${why} — ${list.length}`);
const npm = sample.filter(x => x.registry === 'npm');
console.log(`
ВЫБОРКА
  просмотрено ${packages.length}, взято ${sample.length}. Пропущены: ${skipped.join(', ')}
  npm ${npm.length}, PyPI ${sample.length - npm.length}; звёзд от ${sample.at(-1).stars} до ${sample[0].stars}
  команда при установке есть у ${count(npm, x => x.install.length)} из ${npm.length} пакетов npm`);

// Дальше только пакеты, где инструменты описаны в самом пакете, а в имени есть mcp:
// это именно серверы, а не большие программы, у которых MCP сбоку
const visible = sample.filter(x => x.toolFiles);
const servers = visible.filter(x => /mcp/i.test(x.name));
const isFalse = (x, sign) => manual.falseMatches.some(f => f.package === x.name && f.sign === sign);
const has = (x, sign) => Boolean(x.found[sign]) && !isFalse(x, sign);
const KEYS = { network: 'выход в сеть', files: 'запись файлов', commands: 'запуск программ' };
console.log(`
СЕРВЕРЫ: инструменты видны у ${visible.length}, из них с «mcp» в имени ${servers.length}`);
for (const [sign, title] of Object.entries(KEYS)) {
  console.log(`  ${title.padEnd(16)} нашёл поиск ${count(servers, x => x.found[sign])}${own ? '' : `, после ручной проверки ${percent(count(servers, x => has(x, sign)), servers.length)}`}`);
}
console.log(`  все три признака ${count(servers, x => Object.keys(KEYS).every(k => has(x, k)))}, ни одного ${count(servers, x => !Object.keys(KEYS).some(k => has(x, k)))}`);

const strong = servers.filter(x => has(x, 'commands') || has(x, 'files'));
const computed = x => manual.computedDestructive.some(c => c.package === x.name);
const silent = strong.filter(x => !x.found.marks || manual.marksOnlyInSdk.some(m => m.package === x.name));
const destructive = strong.filter(x => x.found.destructive || computed(x));
const mild = strong.filter(x => !silent.includes(x) && !destructive.includes(x));
console.log(`
ПОМЕТКИ у ${strong.length} серверов, где есть запуск программ или запись файлов
  есть инструмент с пометкой «опасный» ${percent(destructive.length, strong.length)}${own ? '' : `, из них пометка вычисляется у ${count(destructive, computed)}`}
  пометки есть, но опасных нет ${percent(mild.length, strong.length)}: ${names(mild)}
  пометок нет ${percent(silent.length, strong.length)}: ${names(silent)}`);
