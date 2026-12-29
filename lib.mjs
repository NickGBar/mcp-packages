// Чтение пакетов npm и PyPI без установки и запуска: скачать архив в память, сверить сумму, найти в исходниках признаки.
// Зависимостей нет, нужен только Node.js 22 или новее.

import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { gunzipSync, inflateRawSync } from 'node:zlib';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
export const DATA = `${ROOT}data/`;
export const OUT = `${ROOT}out/`;
const ARCHIVES = `${OUT}archives/`;
await mkdir(ARCHIVES, { recursive: true });

export const readJSON = async path => JSON.parse(await readFile(path, 'utf8'));
export const writeJSON = (path, value) => writeFile(path, `${JSON.stringify(value, null, 1)}\n`);
export const key = ({ registry, name }) => `${registry}:${name}`;

// ---------- Признаки ----------

// Повторы ограничены: на вход идёт чужой текст в мегабайты, и поиск не должен на нём застрять
const flag = (names, values) => new RegExp(`\\b(?:${names})["']?\\s{0,20}[:=]\\s{0,20}(?:${values})(?![\\w])`);
const jsImport = names => new RegExp(`(?:from|require\\(|import\\(|import)\\s{0,5}["'](?:node:)?(?:${names})["'/]`);
const pyImport = names => new RegExp(`^[ \\t]{0,40}(?:import|from) (?:${names})(?![\\w])`, 'm');
// Встроенная функция есть только в JavaScript. В Python fetch( — чей-то метод, например запрос к базе данных
const FETCH = /\bfetch\(/;

export const SIGNS = {
  // запуск программ
  commands: [
    jsImport('child_process|execa|cross-spawn|node-pty|zx'),
    /\b(?:Bun\.spawn|Deno\.Command)\b/,
    pyImport('subprocess|pexpect|sh'),
    /\bos\.(?:system|popen|exec[lv]\w{0,3}|spawn\w{1,4})\(/,
    /\basyncio\.create_subprocess_/,
  ],
  // запись файлов
  files: [
    // Имя с пробелом и словом после него или с «'s» — рассказ в комментарии, а не вызов
    /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream)\b(?!['’]s\b|[ \t]{1,5}(?!as\b)[a-z])/,
    // outputFile бывает и просто настройкой, поэтому нужен вызов или импорт из fs-extra
    /\boutput(?:File|Json)(?:Sync)?\s{0,3}\(/,
    /\{[^{}]{0,300}\boutput(?:File|Json)(?:Sync)?\b[^{}]{0,300}\}\s{0,5}(?:from\s{0,5}|=\s{0,5}require\()["']fs-extra["']/,
    /\.write_(?:text|bytes)\(/,
    /\bopen(?:Sync)?\([^()\n]{1,200},\s{0,5}(?:mode\s{0,5}=\s{0,5})?["'](?:[wax][bx]?\+?b?|r\+b?|rb\+)["']/,
  ],
  // выход в сеть
  network: [
    FETCH,
    /\bnew WebSocket(?:Server)?\(/,
    jsImport('axios|undici|got|ky|ofetch|superagent|cross-fetch|node-fetch|ws|https?|http2|net|tls|dgram|socket\\.io-client'),
    pyImport('requests|httpx\\w{0,3}|aiohttp|urllib3|urllib\\.request|http\\.client|websockets?|socket|curl_cffi|pycurl'),
    /\burllib\.request\b/,
    /\.(?:AsyncClient|ClientSession)\(/,
    /\.(?:get|post)\(\s{0,20}f?["']https?:/,
  ],
  // пометки инструментов из протокола MCP: любое упоминание и отдельно «опасный»
  marks: [/\b(?:readOnlyHint|read_only_hint|destructiveHint|destructive_hint|ToolAnnotations)\b/],
  destructive: [flag('destructiveHint|destructive_hint', 'true|True|!0')],
};

// По чему видно, что инструменты описаны в самом пакете, а не в зависимости или отдельной программе
const TOOLS = [
  /\.(?:registerTool|addTool|tool)\(/, /@\w{1,40}\.tool\b/, /\binputSchema["']?\s{0,5}[:=]/, /\bTool\(/,
  flag('readOnlyHint|read_only_hint', 'true|True|!0'),
];

// Описания типов (.d.ts) пропускаем: они не выполняются. Всё остальное читаем, вместе с scripts/ и тестами:
// npm и pip кладут на диск весь архив
const SOURCE = /(?<!\.d)\.(?:[cm]?[jt]s|py)$/i;
const SHEBANG = /^#!.{0,100}\b(?:node|bun|deno|python)/;

// Файлы с кодом: [{ path, text, python }]
export function sources(archive) {
  const zip = archive.toString('latin1', 0, 2) === 'PK';
  const files = [];
  for (const { name, data } of zip ? unzip(archive) : untar(gunzipSync(archive, { maxOutputLength: MAX_UNPACKED }))) {
    // У tar верхняя папка архива (package/ или имя-версия/) к делу не относится
    const path = zip ? name : name.replace(/^[^/]*\//, '');
    const start = data.toString('latin1', 0, 128);
    if (!SOURCE.test(path) && !SHEBANG.test(start)) continue;
    const python = /\.py$/i.test(path) || (!SOURCE.test(path) && /^#!.*python/.test(start));
    files.push({ path, text: data.toString('utf8'), python });
  }
  return files;
}

// Первое место каждого признака: { commands: { file, line, match }, … } и число файлов с описаниями инструментов
export function findSigns(files) {
  const found = {};
  let toolFiles = 0;
  for (const { path, text, python } of files) {
    if (TOOLS.some(re => re.test(text))) toolFiles++;
    for (const [sign, patterns] of Object.entries(SIGNS)) {
      if (found[sign]) continue;
      for (const re of patterns) {
        const m = python && re === FETCH ? null : re.exec(text);
        if (!m) continue;
        found[sign] = { file: path, line: text.slice(0, m.index).split('\n').length, match: m[0].replace(/\s+/g, ' ').trim().slice(0, 60) };
        break;
      }
    }
  }
  return { toolFiles, found };
}

// ---------- Архивы ----------

const MAX_UNPACKED = 250e6;

// Файлы из tar. Длинные имена бывают в записях pax (x) и GNU (L). Непонятная запись — ошибка:
// лучше сказать «не прочитано», чем молча не дочитать архив
function* untar(buf) {
  const text = (from, to) => buf.toString('utf8', from, to).replace(/\0[\s\S]*$/, '');
  let long = '';
  let paxSize = '';
  for (let i = 0; i + 512 <= buf.length;) {
    // Пустой блок — ещё не конец: распаковщики читают и то, что после него
    if (buf.subarray(i, i + 512).every(byte => byte === 0)) { i += 512; continue; }
    const digits = text(i + 124, i + 136).trim();
    const type = buf[i + 156] ? String.fromCharCode(buf[i + 156]) : '0';
    // Размер из записи pax относится к следующему файлу и важнее указанного в самом файле
    const size = paxSize && !'xgL'.includes(type) ? Number(paxSize) : parseInt(digits || '0', 8);
    if (!text(i, i + 100) || !/^[0-7]*$/.test(digits) || i + 512 + size > buf.length) throw new Error('непонятная запись в tar');
    const data = buf.subarray(i + 512, i + 512 + size);
    if (type === 'x' || type === 'g') {
      const pax = data.toString('utf8');
      if (type === 'g' && /(?:^|\n)\d+ (?:path|size)=/.test(pax)) throw new Error('непонятная запись pax');
      if (type === 'x') {
        long = /(?:^|\n)\d+ path=([^\n]*)\n/.exec(pax)?.[1] || '';
        paxSize = /(?:^|\n)\d+ size=(\d{1,12})\n/.exec(pax)?.[1] || '';
      }
    } else if (type === 'L') long = data.toString('utf8').replace(/\0[\s\S]*$/, '');
    else {
      const prefix = text(i + 345, i + 500);
      if (type === '0' || type === '7') yield { name: long || (prefix ? `${prefix}/` : '') + text(i, i + 100), data };
      long = '';
      paxSize = '';
    }
    i += 512 + Math.ceil(size / 512) * 512;
  }
}

// Файлы из zip (wheel) по оглавлению в конце архива: по нему же их достаёт pip
function* unzip(buf) {
  const end = buf.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0 || end + 22 > buf.length) throw new Error('у zip нет оглавления');
  const count = buf.readUInt16LE(end + 10);
  // Начало считаем от конца, как Python: перед архивом могут стоять лишние байты
  let at = end - buf.readUInt32LE(end + 12);
  const shift = at - buf.readUInt32LE(end + 16);
  if (count === 0xffff || at < 0 || shift < 0) throw new Error('непонятное оглавление zip');
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > end || buf.readUInt32LE(at) !== 0x02014b50) throw new Error('непонятная запись в zip');
    const [method, packed, size] = [buf.readUInt16LE(at + 10), buf.readUInt32LE(at + 20), buf.readUInt32LE(at + 24)];
    const [nameLength, extra, comment] = [28, 30, 32].map(offset => buf.readUInt16LE(at + offset));
    const local = buf.readUInt32LE(at + 42) + shift;
    const name = buf.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extra + comment;
    if (name.endsWith('/')) continue;
    total += size;
    if (total > MAX_UNPACKED || local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50 || ![0, 8].includes(method)) throw new Error('непонятная запись в zip');
    const from = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(from, from + packed);
    yield { name, data: method ? inflateRawSync(raw, { maxOutputLength: Math.max(size, 1) }) : raw };
  }
}

// ---------- Реестры npm и PyPI ----------

export const MAX_ARCHIVE = 30e6;
const HEADERS = { 'User-Agent': 'mcp-packages-study' };

// Запрос с повторами: сбой бывает и посреди ответа, поэтому read (чтение тела) тоже внутри попытки.
// 404 — null, остальные сбои — ошибка после трёх попыток
export async function request(url, { read = res => res.json(), seconds = 60, ...options } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { ...options, headers: { ...HEADERS, ...options.headers }, signal: AbortSignal.timeout(seconds * 1000) });
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await read(res);
    } catch (error) {
      if (attempt === 3) throw new Error(`${url}: ${error.message}`);
      await new Promise(ok => setTimeout(ok, attempt * 2000));
    }
  }
}

const NAMES = {
  npm: /^(@[a-z0-9][a-z0-9._-]{0,100}\/)?[a-z0-9][a-z0-9._-]{0,100}$/,
  pypi: /^[A-Za-z0-9]([A-Za-z0-9._-]{0,100}[A-Za-z0-9])?$/,
};
export const validName = ({ registry, name }) => Boolean(NAMES[registry]?.test(name || ''));

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Ссылается ли описание пакета именно на этот репозиторий. Иначе за популярный проект легко принять чужой пакет
const linksTo = (texts, repo) => new RegExp(`github\\.com/${escape(repo)}(?![\\w.-])`, 'i').test(texts.filter(Boolean).join(' ').replace(/\.git(?=\s|$|#)/g, ''));

// Файл PyPI, который поставит pip: wheel, а если его нет, архив с исходниками
const pypiFile = (files, type) => {
  const wheels = files.filter(f => f.packagetype === 'bdist_wheel');
  const sdist = files.find(f => f.packagetype === 'sdist');
  return type === 'sdist' ? sdist : wheels.find(f => /-none-any\.whl$/.test(f.filename)) || wheels[0] || sdist;
};

// Сведения о пакете: последняя версия или точная version. repo — репозиторий, на который пакет должен ссылаться.
// type: 'sdist' берёт у PyPI исходники вместо wheel (нужно только для compare.mjs)
export async function packageInfo({ registry, name, version }, { repo, type } = {}) {
  if (registry === 'npm') {
    const doc = await request(`https://registry.npmjs.org/${name.replace('/', '%2F')}/${version || 'latest'}`);
    if (!doc?.version) return null;
    const repoUrl = typeof doc.repository === 'string' ? doc.repository : doc.repository?.url;
    // «github:owner/name» и «owner/name» в поле repository npm понимает как GitHub
    const links = [repoUrl, doc.homepage, doc.bugs?.url].filter(Boolean).join(' ')
      .replace(/(^|\s)(?:github:)?([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)(?=\s|$)/g, '$1https://github.com/$2');
    return {
      version: doc.version, file: 'npm', url: doc.dist.tarball, linked: repo ? linksTo([links], repo) : undefined,
      checksum: doc.dist.integrity?.startsWith('sha512-') ? `sha512:${Buffer.from(doc.dist.integrity.slice(7), 'base64').toString('hex')}` : '',
      install: ['preinstall', 'install', 'postinstall'].filter(script => doc.scripts?.[script]),
    };
  }
  const doc = await request(`https://pypi.org/pypi/${encodeURIComponent(name)}/${version ? `${encodeURIComponent(version)}/` : ''}json`);
  if (!doc?.info?.version) return null;
  const file = pypiFile((doc.urls || []).filter(f => !f.yanked), type);
  const { home_page, project_url, download_url, project_urls } = doc.info;
  return {
    version: doc.info.version, file: file?.packagetype === 'bdist_wheel' ? 'wheel' : file?.packagetype, url: file?.url,
    linked: repo ? linksTo([home_page, project_url, download_url, ...Object.values(project_urls || {})], repo) : undefined,
    checksum: file?.digests?.sha256 ? `sha256:${file.digests.sha256}` : '', install: [],
  };
}

// Архив с проверенной суммой, null — тяжелее 30 МБ. Скачанное лежит в out/archives под именем суммы
export async function download({ url, checksum }) {
  const [algorithm, sum] = checksum.split(':');
  const cached = `${ARCHIVES}${sum.slice(0, 40)}`;
  let archive = await readFile(cached).catch(() => null);
  if (!archive) {
    archive = await request(url, {
      seconds: 300,
      async read(res) {
        if (Number(res.headers.get('content-length')) > MAX_ARCHIVE) { await res.body.cancel(); return 'big'; }
        return Buffer.from(await res.arrayBuffer());
      },
    });
    if (!archive) throw new Error(`${url}: файла больше нет`);
    if (archive === 'big' || archive.length > MAX_ARCHIVE) return null;
    if (createHash(algorithm).update(archive).digest('hex') !== sum) throw new Error(`${url}: контрольная сумма не совпала`);
    await writeFile(cached, archive);
  }
  // Сумму сверяем и у сохранённого файла: он мог записаться не до конца
  if (createHash(algorithm).update(archive).digest('hex') !== sum) throw new Error(`${cached}: файл испорчен, удалите его`);
  return archive;
}

// Обойти список в несколько потоков, результаты в том же порядке. Ошибка одного пакета не роняет остальные
export async function each(list, workers, run) {
  const out = [];
  let next = 0;
  await Promise.all(Array.from({ length: workers }, async () => {
    while (next < list.length) {
      const n = next++;
      out[n] = await run(list[n], n).catch(error => ({ error: error.message }));
    }
  }));
  return out;
}
