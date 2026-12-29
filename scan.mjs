// Шаг 3. Первые 200 подходящих пакетов по звёздам: out/picked.json → out/packages.json (1–2 минуты).

import { OUT, download, each, findSigns, packageInfo, readJSON, sources, writeJSON } from './lib.mjs';

const SIZE = 200;
const picked = (await readJSON(`${OUT}picked.json`)).slice(0, SIZE + 60); // с запасом на пропуски

const seen = await each(picked, 12, async pkg => {
  const info = await packageInfo(pkg, { repo: pkg.repo });
  if (!info) return { ...pkg, skip: 'пакета нет в npm или PyPI' };
  if (!info.linked) return { ...pkg, skip: 'пакет не ссылается на этот репозиторий' };
  if (!info.url || !info.checksum) return { ...pkg, skip: 'нет файла или контрольной суммы' };
  const archive = await download(info);
  if (!archive) return { ...pkg, skip: 'архив тяжелее 30 МБ' };
  const { version, file, checksum, install } = info;
  return { ...pkg, version, file, checksum, size: archive.length, install, ...findSigns(sources(archive)) };
});

const errors = seen.filter(x => x.error);
if (errors.length) throw new Error(`Не прочитано: ${errors.length}. ${errors.map(x => x.error).join('; ')}`);
let good = 0;
const end = seen.findIndex(x => !x.skip && ++good === SIZE);
if (end < 0) throw new Error(`Набралось только ${good} пакетов из ${SIZE}`);
await writeJSON(`${OUT}packages.json`, seen.slice(0, end + 1));
console.log(`Просмотрено ${end + 1}, подошло ${SIZE}. Цифры: node table.mjs out`);
