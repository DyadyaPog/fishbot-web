#!/usr/bin/env node
/**
 * Минификация статики кабинета для публикации.
 *
 * Собирает в `_site/` только файлы сайта (как в pages.yml): index.html, help.html,
 * config.js и вся папка assets/. Минифицирует .js/.css/.html, остальные файлы
 * копирует как есть. Имена файлов и ?v= не меняются — кэш-бастинг остаётся прежним.
 *
 * Запуск: npm run build  (из fishBot-web/)
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { minify as terser } from 'terser';
import { minify as htmlMinify } from 'html-minifier-terser';
import CleanCSSModule from 'clean-css';

const CleanCSS = CleanCSSModule.CleanCSS || CleanCSSModule;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, '_site');
const SITE_ENTRIES = ['index.html', 'help.html', 'config.js', 'assets'];
const SKIP_DIRS = new Set(['node_modules', '.venv', '__pycache__', '.git']);

async function walk(dir) {
    const out = [];
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
        if (SKIP_DIRS.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...await walk(full));
        else out.push(full);
    }
    return out;
}

async function ensureDir(file) {
    await fs.mkdir(path.dirname(file), { recursive: true });
}

async function minifyFile(src, dst) {
    const ext = path.extname(src).toLowerCase();
    if (ext === '.js' && !src.endsWith('.min.js')) {
        const code = await fs.readFile(src, 'utf8');
        const result = await terser(code, { module: true, compress: true, mangle: true, format: { comments: false } });
        if (!result.code) throw new Error(`terser: empty output for ${src}`);
        await ensureDir(dst);
        await fs.writeFile(dst, result.code, 'utf8');
        return;
    }
    if (ext === '.css') {
        const code = await fs.readFile(src, 'utf8');
        const result = new CleanCSS({ level: 1 }).minify(code);
        if (result.errors?.length) throw new Error(`clean-css: ${result.errors.join('; ')}`);
        await ensureDir(dst);
        await fs.writeFile(dst, result.styles, 'utf8');
        return;
    }
    if (ext === '.html') {
        const code = await fs.readFile(src, 'utf8');
        const out = await htmlMinify(code, {
            collapseWhitespace: true,
            removeComments: true,
            removeRedundantAttributes: true,
            removeEmptyAttributes: true,
            minifyJS: false,
            minifyCSS: false
        });
        await ensureDir(dst);
        await fs.writeFile(dst, out, 'utf8');
        return;
    }
    await ensureDir(dst);
    await fs.copyFile(src, dst);
}

async function main() {
    await fs.rm(OUT, { recursive: true, force: true });
    await fs.mkdir(OUT, { recursive: true });
    for (const entry of SITE_ENTRIES) {
        const src = path.join(ROOT, entry);
        const stat = await fs.stat(src);
        const files = stat.isDirectory() ? await walk(src) : [src];
        for (const file of files) {
            const rel = path.relative(ROOT, file);
            await minifyFile(file, path.join(OUT, rel));
        }
    }
    console.log(`[minify] готово: ${OUT}`);
}

main().catch((err) => {
    console.error('[minify] ошибка:', err);
    process.exit(1);
});
