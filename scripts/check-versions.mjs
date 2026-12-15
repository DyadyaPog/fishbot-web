#!/usr/bin/env node
/**
 * Проверяет, что у каждого файла за ключом версии (`?v=` в index.html)
 * версия поднята, если файл изменился. Без поднятой версии браузер и CDN
 * GitHub Pages отдают старый файл из кэша.
 *
 *   node scripts/check-versions.mjs                 — проверить;
 *   node scripts/check-versions.mjs --base <ref>    — сравнить с указанной ревизией;
 *   node scripts/check-versions.mjs --help          — эта справка.
 *
 * База сравнения: --base, затем CHECK_BASE, затем GITHUB_BASE_REF (origin/<ref>),
 * затем origin/main, затем HEAD~1. Сравнивается база с рабочей копией.
 *
 * Файлы за ключом:
 *   - assets/app.js?v=N — сам app.js и все модули из assets/modules/**;
 *   - assets/style.css?v=N, assets/aquarium/main.js?v=N и другие адреса
 *     с ?v= в index.html — сам файл.
 * Код 0 — всё в порядке или сравнивать не с чем; код 1 — версия не поднята.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const INDEX = path.join(ROOT, 'index.html');
const MODULES_PREFIX = 'assets/modules/';

if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('Использование: node scripts/check-versions.mjs [--base <ref>]');
    console.log('Сверяет версии (?v=) в index.html: изменился файл — версия должна вырасти.');
    process.exit(0);
}

function git(args) {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
}

function gitQuiet(args) {
    try {
        return git(args).trim();
    } catch {
        return '';
    }
}

function argValue(name) {
    const index = process.argv.indexOf(name);
    return index > -1 ? String(process.argv[index + 1] || '') : '';
}

function isCommit(ref) {
    if (!ref || /^0+$/.test(ref)) return false;
    return Boolean(gitQuiet(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]));
}

function resolveBase() {
    const candidates = [
        argValue('--base'),
        process.env.CHECK_BASE || '',
        process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : '',
        'origin/main',
        'HEAD~1'
    ];
    for (const candidate of candidates) {
        if (!isCommit(candidate)) continue;
        /* Общая точка веток: коммиты из чужой ветки не считаются изменениями. */
        const common = gitQuiet(['merge-base', candidate, 'HEAD']);
        return common || gitQuiet(['rev-parse', '--verify', `${candidate}^{commit}`]);
    }
    return '';
}

/* Адреса с ключом версии в index.html: путь файла → номер версии. */
function parseVersions(html) {
    const map = new Map();
    for (const match of html.matchAll(/(?:src|href)="(assets\/[^"?#]+)\?v=(\d+)"/g)) {
        map.set(match[1], Number(match[2]));
    }
    return map;
}

function watchedFiles(asset) {
    /* app.js подтягивает модули с тем же ?v=, поэтому они за одним ключом. */
    if (asset !== 'assets/app.js') return [asset];
    const files = new Set([asset]);
    const dir = path.join(ROOT, 'assets', 'modules');
    const walk = (current) => {
        if (!fs.existsSync(current)) return;
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) walk(full);
            else files.add(path.relative(ROOT, full).split(path.sep).join('/'));
        }
    };
    walk(dir);
    return [...files];
}

const base = resolveBase();
if (!base) {
    console.log('[versions] пропуск: нет ревизии для сравнения');
    process.exit(0);
}

let baseHtml = '';
try {
    baseHtml = git(['show', `${base}:index.html`]);
} catch {
    console.log('[versions] пропуск: в базовой ревизии нет index.html');
    process.exit(0);
}

const headVersions = parseVersions(fs.readFileSync(INDEX, 'utf8'));
const baseVersions = parseVersions(baseHtml);

const changed = new Set(
    git(['diff', '--name-only', base])
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean)
);

const errors = [];
let checked = 0;
for (const [asset, version] of headVersions) {
    const before = baseVersions.has(asset) ? baseVersions.get(asset) : 0;
    const touched = watchedFiles(asset).filter((file) => changed.has(file)).sort();
    checked += 1;
    if (!touched.length) continue;
    if (version > before) continue;
    const label = asset === 'assets/app.js' ? 'assets/app.js (и модули assets/modules/**)' : asset;
    errors.push(`изменились файлы за версией ${label}, но ?v= в index.html не поднят: было ${before}, стало ${version}`);
    for (const file of touched) errors.push(`    ${file}`);
}

if (errors.length) {
    console.error('[versions] найдены расхождения:');
    for (const error of errors) console.error(`  - ${error}`);
    console.error('Поднимите ?v= у нужного файла в index.html: браузер и GitHub Pages закэшируют новую версию.');
    process.exit(1);
}

console.log(`[versions] ок: проверено ${checked} версионированных адресов (база ${base.slice(0, 7)})`);
