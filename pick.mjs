// Шаг 2. Репозитории и звёзды: out/registry.json → out/picked.json и out/registry-summary.json (3–5 минут).
// Нужен токен GitHub без особых прав: GITHUB_TOKEN=$(gh auth token) node pick.mjs

import { OUT, each, readJSON, request, validName, writeJSON } from './lib.mjs';

const TOKEN = process.env.GITHUB_TOKEN;
if (!TOKEN) throw new Error('Нужен GITHUB_TOKEN: звёзды берутся из GitHub GraphQL API');

const all = await readJSON(`${OUT}registry.json`);
const summary = { date: new Date().toISOString().slice(0, 10), servers: all.length, active: 0, remoteOnly: 0, npm: 0, pypi: 0, repos: 0, liveRepos: 0, stars: {} };

// Репозиторий → его записи с пакетом, который запускается на компьютере
const repos = new Map();
for (const { server, _meta } of all) {
  const meta = _meta?.['io.modelcontextprotocol.registry/official'];
  if (meta && meta.status !== 'active') continue;
  summary.active++;
  if (!server.packages?.length) { summary.remoteOnly++; continue; }
  const found = server.packages.find(p => ['npm', 'pypi'].includes(p.registryType) && p.transport?.type === 'stdio');
  const pkg = found && { registry: found.registryType, name: found.identifier };
  if (!pkg || !validName(pkg)) continue;
  summary[pkg.registry]++;
  const repo = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(server.repository?.url || '')?.[1];
  if (!repo) continue;
  const id = repo.toLowerCase();
  if (!repos.has(id)) repos.set(id, { repo, entries: [] });
  repos.get(id).entries.push({ server: server.name, url: id, ...pkg });
}
summary.repos = repos.size;

// На один репозиторий бывает несколько записей, в том числе от чужих людей. Первым берём сервер владельца репозитория
// (io.github.<владелец>/…), потом записи с именем домена, и только потом чужие
const rank = (entry, repo) => {
  const owner = /^io\.github\.([^/]+)\//i.exec(entry.server)?.[1].toLowerCase();
  return !owner ? 1 : owner === repo.split('/')[0].toLowerCase() ? 0 : 2;
};
// Репозитории переименовывают, и в реестре остаются записи со старым адресом. Они уступают записям с нынешним
const outdated = (entry, repo) => Number(entry.url !== repo.toLowerCase());

async function stars(slugs) {
  const variables = Object.fromEntries(slugs.flatMap((slug, i) => slug.split('/').map((part, j) => [`${'on'[j]}${i}`, part])));
  const query = `query(${Object.keys(variables).map(name => `$${name}: String!`).join(', ')}) {
    ${slugs.map((_, i) => `r${i}: repository(owner: $o${i}, name: $n${i}) { nameWithOwner stargazerCount isArchived isFork }`).join('\n')} }`;
  const { data, message } = await request('https://api.github.com/graphql', {
    method: 'POST', headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ query, variables }),
  });
  if (!data) throw new Error(message || 'GitHub не ответил');
  return slugs.map((_, i) => data[`r${i}`]);
}

const list = [...repos.values()];
const chunks = [];
for (let i = 0; i < list.length; i += 50) chunks.push(list.slice(i, i + 50));
const answers = await each(chunks, 4, chunk => stars(chunk.map(x => x.repo)));
const lost = answers.filter(a => a.error);
if (lost.length) throw new Error(`GitHub не ответил про ${lost.length} групп по 50: ${lost[0].error}`);

const live = new Map();
answers.flat().forEach((github, i) => {
  if (!github || github.isArchived || github.isFork) return;
  const repo = github.nameWithOwner;
  if (!live.has(repo)) live.set(repo, { stars: github.stargazerCount, entries: [] });
  live.get(repo).entries.push(...list[i].entries);
});
const picked = [...live].map(([repo, { stars, entries }]) => {
  const [best] = entries.sort((a, b) => outdated(a, repo) - outdated(b, repo) || rank(a, repo) - rank(b, repo) || a.server.length - b.server.length);
  return { repo, stars, registry: best.registry, name: best.name };
}).sort((a, b) => b.stars - a.stars);
summary.liveRepos = picked.length;
summary.stars = { 0: picked.filter(x => x.stars === 0).length, ...Object.fromEntries([1, 10, 100, 1000].map(n => [`${n}+`, picked.filter(x => x.stars >= n).length])) };

await writeJSON(`${OUT}picked.json`, picked);
await writeJSON(`${OUT}registry-summary.json`, summary);
console.log(summary);
