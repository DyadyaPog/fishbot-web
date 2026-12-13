// Проверка связки кабинет ↔ SQL без запуска браузера и базы.
//
//   node scripts/check-contract.mjs
//
// 1. каждый rpc('x') и .from('y') из assets/app.js и assets/modules/** упомянут
//    в supabase/*.sql или supabase/rpc/*.sql;
// 2. все SQL-файлы есть в таблице шагов supabase/README.md;
// 3. config.js содержит числовой schemaVersion;
// 4. assets/contract.js существует и помечен как сгенерированный.
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SUPABASE = path.join(ROOT, 'supabase');


if (process.argv.includes('--help') || process.argv.includes('-h')) {
    console.log('Использование: node scripts/check-contract.mjs');
    console.log('Проверяет RPC, таблицы, SQL-файлы и сгенерированный contract.js.');
    process.exit(0);
}

const errors = [];
const warn = (message) => errors.push(message);

const moduleFiles = [];
const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.js') && entry.name !== 'contract.js') moduleFiles.push(full);
    }
};
walk(path.join(ROOT, 'assets', 'modules'));
const appSource = [
    fs.readFileSync(path.join(ROOT, 'assets', 'app.js'), 'utf8'),
    ...moduleFiles.map((file) => fs.readFileSync(file, 'utf8'))
].join('\n');
const sqlFiles = fs.readdirSync(SUPABASE).filter((file) => file.endsWith('.sql'));
/* Тела функций живут в supabase/rpc/: без них проверка не видит RPC. */
const rpcDir = path.join(SUPABASE, 'rpc');
const rpcFiles = fs.existsSync(rpcDir)
    ? fs.readdirSync(rpcDir).filter((file) => file.endsWith('.sql'))
    : [];
const sqlText = [
    ...sqlFiles.map((file) => fs.readFileSync(path.join(SUPABASE, file), 'utf8')),
    ...rpcFiles.map((file) => fs.readFileSync(path.join(rpcDir, file), 'utf8'))
].join('\n');

// 1. RPC и таблицы/вьюхи, которые зовёт страница.
const rpcNames = new Set([...appSource.matchAll(/\.rpc\(\s*'([a-z0-9_]+)'/gi)].map((m) => m[1]));
const relationNames = new Set([...appSource.matchAll(/\.from\(\s*'([a-z0-9_]+)'/gi)].map((m) => m[1]));

for (const name of rpcNames) {
    if (!sqlText.includes(name)) warn(`RPC «${name}» вызывается из кабинета, но не встречается в supabase/*.sql`);
}
for (const name of relationNames) {
    if (!sqlText.includes(name)) warn(`Таблица/вьюха «${name}» читается из кабинета, но не встречается в supabase/*.sql`);
}

// 2. Таблица шагов в README.
const readme = fs.readFileSync(path.join(SUPABASE, 'README.md'), 'utf8');
for (const file of sqlFiles) {
    if (!readme.includes(file)) warn(`Файла supabase/${file} нет в таблице шагов supabase/README.md`);
}

// 3. Версия данных в config.js.
const config = fs.readFileSync(path.join(ROOT, 'config.js'), 'utf8');
if (!/schemaVersion:\s*\d+/.test(config)) {
    warn('config.js: schemaVersion должен быть числом');
}

// 4. Сгенерированный контракт на месте.
const contractPath = path.join(ROOT, 'assets', 'contract.js');
if (!fs.existsSync(contractPath)) {
    warn('assets/contract.js отсутствует: запустите npm run contract:export в fishBot');
} else {
    const contract = fs.readFileSync(contractPath, 'utf8');
    if (!contract.includes('Сгенерировано fishBot/scripts/export-contract.mjs')) {
        warn('assets/contract.js: пропал заголовок «сгенерировано», файл правили руками');
    }
}

if (errors.length) {
    console.error(`[check] ошибок: ${errors.length}`);
    for (const message of errors) console.error('  - ' + message);
    process.exit(1);
}

console.log(`[check] ок: RPC ${rpcNames.size}, таблиц/вьюх ${relationNames.size}, SQL-файлов ${sqlFiles.length}`);
