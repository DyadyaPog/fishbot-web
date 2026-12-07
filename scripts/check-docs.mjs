#!/usr/bin/env node
/**
 * Проверяет документацию кабинета без базы и зависимостей.
 *
 *   node scripts/check-docs.mjs          — проверить;
 *   node scripts/check-docs.mjs --help   — эта справка.
 *
 * Сверяет раздел «Скрипты» README со всеми scripts/*.mjs,
 * порядок и полноту таблицы миграций в supabase/README.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const README = path.join(ROOT, 'README.md');
const SUPABASE = path.join(ROOT, 'supabase');
const MIGRATIONS_README = path.join(SUPABASE, 'README.md');

if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('Использование: node scripts/check-docs.mjs');
    console.log('Проверяет список скриптов в README и таблицу миграций.');
    process.exit(0);
}

function section(markdown, start, end) {
    const from = markdown.indexOf(start);
    const to = markdown.indexOf(end, from + start.length);
    if (from === -1 || to === -1) throw new Error(`нет раздела «${start}» … «${end}»`);
    return markdown.slice(from + start.length, to);
}

function firstCells(block) {
    return block.split(/\r?\n/)
        .map((line) => line.match(/^\|\s*`([^`]+)`\s*\|/)?.[1].trim())
        .filter(Boolean);
}

const errors = [];
const scripts = fs.readdirSync(path.join(ROOT, 'scripts'))
    .filter((name) => name.endsWith('.mjs'))
    .sort();
const readme = fs.readFileSync(README, 'utf8');
const scriptSection = section(readme, '## Скрипты', '## Настройка');
const documented = new Set(
    firstCells(scriptSection)
        .filter((cell) => cell.startsWith('node scripts/'))
        .map((cell) => cell.match(/^node scripts\/([a-z0-9._-]+\.mjs)/i)?.[1])
        .filter(Boolean)
);
for (const file of scripts) {
    if (!documented.has(file)) errors.push(`в README нет скрипта «${file}»`);
}
for (const file of documented) {
    if (!scripts.includes(file)) errors.push(`в README лишний скрипт «${file}»`);
}

const files = fs.readdirSync(SUPABASE).filter((name) => name.endsWith('.sql')).sort();
const migrationReadme = fs.readFileSync(MIGRATIONS_README, 'utf8');
const rows = [];
for (const line of migrationReadme.split(/\r?\n/)) {
    if (!line.startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((cell) => cell.trim());
    if (!/^(?:R|\d+[a-z]?)$/.test(cells[0])) continue;
    const names = [...(cells[1] || '').matchAll(/`([^`]+\.sql)`/g)].map((match) => match[1]);
    if (names.length) rows.push({ number: cells[0], names });
}

const seen = new Map();
let previous = -Infinity;
for (const row of rows) {
    const rank = row.number === 'R' ? -1
        : Number(row.number.replace(/[a-z]$/, '')) + (row.number.endsWith('b') ? 0.5 : 0);
    if (rank < previous) errors.push(`миграции в README идут не по порядку: ${row.number}`);
    previous = rank;
    for (const name of row.names) {
        if (seen.has(name)) errors.push(`миграция «${name}» указана дважды`);
        seen.set(name, row.number);
        const prefix = name.match(/^(\d+)([a-z]?)_/);
        const expected = prefix ? `${Number(prefix[1])}${prefix[2]}` : name;
        if (row.number !== 'R' && expected !== row.number) {
            errors.push(`«${name}» стоит в строке ${row.number}, а номер файла ${expected}`);
        }
    }
}
for (const file of files) {
    if (!seen.has(file)) errors.push(`в supabase/README.md нет миграции «${file}»`);
}
for (const name of seen.keys()) {
    if (!files.includes(name)) errors.push(`в supabase/README.md лишняя миграция «${name}»`);
}

if (errors.length) {
    console.error('[docs] найдены расхождения:');
    for (const error of errors) console.error('  - ' + error);
    process.exit(1);
}
console.log(`[docs] ок: ${scripts.length} скриптов и ${files.length} SQL-файлов описаны`);
