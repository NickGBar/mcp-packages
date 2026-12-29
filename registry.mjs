// Шаг 1. Весь реестр MCP → out/registry.json (около 100 МБ, 2–5 минут).
//
// Реестр отдаёт записи страницами по 100 штук, по алфавиту. Курсором может быть любое имя, поэтому алфавит
// разрезан на части, и восемь потоков читают их одновременно.

import { writeFile } from 'node:fs/promises';
import { OUT, request } from './lib.mjs';

const API = 'https://registry.modelcontextprotocol.io/v0/servers?limit=100&version=latest';
// Почти все имена начинаются с io.github.<владелец>, поэтому эта часть нарезана мельче. Прописные буквы идут раньше строчных
const letters = [...'ACEGJKMPSTWabcdefghijklmnopqrstuvwxyz'].map(c => `io.github.${c}`);
const bounds = ['', 'c', 'com.c', 'com.g', 'com.m', 'com.r', 'com.w', 'd', 'e', 'i', 'io.github.', ...letters, 'io.h', 'm', 'o', 's'].sort();

const servers = new Map();
const parts = bounds.map((from, i) => ({ cursor: from, end: bounds[i + 1] }));
let pages = 0;

async function readPart({ cursor, end }) {
  for (;;) {
    const { servers: list = [], metadata } = await request(`${API}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
    for (const entry of list) servers.set(entry.server.name, entry);
    if (++pages % 100 === 0) console.log(`страниц ${pages}, серверов ${servers.size}`);
    const next = metadata?.nextCursor;
    if (!next || next === cursor || (end && list.some(entry => entry.server.name >= end))) return;
    cursor = next;
  }
}

await Promise.all(Array.from({ length: 8 }, async () => { while (parts.length) await readPart(parts.shift()); }));
await writeFile(`${OUT}registry.json`, JSON.stringify([...servers.values()]));
console.log(`Готово: ${servers.size} серверов, ${pages} страниц`);
