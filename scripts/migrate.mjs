// Применяет SQL-шаги из supabase/ к базе бота одной командой.
//
//   npm run db:status   — что применено, что ждёт
//   npm run db:migrate  — применить неприменённые шаги и перечитать rpc/
//   npm run db:migrate -- --dry
//
// База берётся из DATABASE_URL: сначала из окружения, затем из тех же .env,
// что читает бот (%APPDATA%\fishBot\.env, ~/.config/fishBot/.env, fishBot/.env).
// Сначала всегда выполняется 00_schema_migrations.sql — он повторяемый и
// обновляет migration_order, без которого assert_migration не пропустит файл.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import postgres from 'postgres';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const SUPABASE = path.join(ROOT, 'supabase');
const MIGRATION_BASE = '00_schema_migrations.sql';
const RESET_FILE = '00_reset_db.sql';
/* Служебные файлы: шаг 0, сброс базы и backfill отметок. Это не шаги схемы. */
const SERVICE_FILES = new Set([MIGRATION_BASE, RESET_FILE, '00b_backfill_migrations.sql']);

const args = new Set(process.argv.slice(2));
const dryRun = args.has('--dry');

const statusOnly = args.has('--status');

if (args.has('--help') || args.has('-h')) {
    console.log('Использование: node scripts/migrate.mjs [--status|--dry]');
    console.log('Применяет шаги из supabase/; --status показывает счётчики, --dry — план.');
    process.exit(0);
}

/** Ищет DATABASE_URL в окружении или в .env бота. */
function readDatabaseUrl() {
    if (String(process.env.DATABASE_URL || '').trim()) return process.env.DATABASE_URL.trim();

    const candidates = [
        process.env.ENV_FILE,
        process.env.APPDATA ? path.join(process.env.APPDATA, 'fishBot', '.env') : null,
        path.join(os.homedir(), '.config', 'fishBot', '.env'),
        path.join(ROOT, '..', 'fishBot', '.env'),
        path.join(ROOT, '.env')
    ].filter(Boolean);

    for (const file of candidates) {
        if (!fs.existsSync(file)) continue;
        const match = fs.readFileSync(file, 'utf8').match(/^\s*DATABASE_URL\s*=\s*(.+)\s*$/m);
        if (match) return match[1].trim().replace(/^['"]|['"]$/g, '');
    }
    return '';
}

const databaseUrl = readDatabaseUrl();
if (!databaseUrl) {
    console.error('[db] DATABASE_URL не найден: задайте переменную окружения или .env бота.');
    process.exit(1);
}

const isLocal = /(?:^|@)(?:localhost|127\.0\.0\.1|\[::1\])(?::|\/|$)/.test(databaseUrl);
const isPooler = /:6543(?:\/|$|\?)/.test(databaseUrl);

const connectionOptions = {
    max: 1,
    idle_timeout: 5,
    connect_timeout: 15,
    // Supabase transaction pooler не поддерживает prepared statements, а файлы
    // содержат несколько выражений подряд.
    prepare: false,
    ssl: isLocal ? false : 'require',
    onnotice: () => {}
};

let sql = postgres(databaseUrl, connectionOptions);

/** Тот же адрес, но другой ролью: пароль и тенант пулера сохраняются. */
function connectionAsRole(role) {
    const parsed = new URL(databaseUrl);
    const current = decodeURIComponent(parsed.username);
    const dot = current.indexOf('.');
    parsed.username = dot >= 0 ? `${role}${current.slice(dot)}` : role;
    return postgres(parsed.toString(), connectionOptions);
}

/**
 * Supabase может создать схему под supabase_admin. Тогда DDL под postgres
 * падает с «must be owner». Если владелец схемы — другая роль и пароль
 * пулера тот же (локальный Supabase), переключаемся на неё сами.
 */
async function useSchemaOwner() {
    try {
        const [{ current_user: currentUser }] = await sql`select current_user`;
        const owners = await sql`
            select distinct pg_get_userbyid(c.relowner) as owner
              from pg_class c
             where c.oid in (
                 to_regclass('public.schema_migrations'),
                 to_regclass('public.migration_order'),
                 to_regclass('public.items')
             )
        `;
        const owner = owners
            .map((row) => String(row.owner))
            .find((name) => name && name !== currentUser);
        if (!owner) return;

        const ownerSql = connectionAsRole(owner);
        try {
            await ownerSql`select 1`;
            await sql.end({ timeout: 5 });
            sql = ownerSql;
            console.log(`[db] схема принадлежит роли ${owner}: миграции идут под ней`);
        } catch (error) {
            await ownerSql.end({ timeout: 5 }).catch(() => {});
            console.warn(`[db] не удалось войти под владельцем схемы ${owner}: ${error.message}`);
            console.warn('[db] миграции продолжат под текущей ролью, DDL может упасть');
        }
    } catch (error) {
        // На пустой базе таблиц ещё нет — создавать их может текущая роль.
    }
}

/** Файлы supabase/*.sql, кроме служебных. */
function migrationFiles() {
    return fs.readdirSync(SUPABASE)
        .filter((file) => file.endsWith('.sql'))
        .filter((file) => !SERVICE_FILES.has(file))
        .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

async function main() {
    await useSchemaOwner();

    // Повторяемый шаг 0: обновляет migration_order до текущего списка.
    await sql.unsafe(fs.readFileSync(path.join(SUPABASE, MIGRATION_BASE), 'utf8'));

    const order = await sql`select idx, filename from migration_order order by idx`;
    const orderNames = new Set(order.map((row) => row.filename));
    const applied = new Set((await sql`select filename from schema_migrations`).map((row) => row.filename));

    const files = migrationFiles();
    const unknown = files.filter((file) => !orderNames.has(file) && !applied.has(file));
    if (unknown.length) {
        console.error('[db] эти файлы не описаны в migration_order (00_schema_migrations.sql):');
        for (const file of unknown) console.error('  - ' + file);
        console.error('Добавьте строку в insert into migration_order и запустите снова.');
        process.exit(1);
    }

    const pending = order
        .map((row) => row.filename)
        .filter((file) => file !== MIGRATION_BASE && !applied.has(file))
        .filter((file) => fs.existsSync(path.join(SUPABASE, file)));

    /* Старые применённые файлы удаляют из репозитория: это не проблема. */
    const missingOnDisk = order
        .map((row) => row.filename)
        .filter((file) => !applied.has(file))
        .filter((file) => !fs.existsSync(path.join(SUPABASE, file)));
    if (missingOnDisk.length) {
        console.warn('[db] в migration_order есть файлы, которых нет на диске: ' + missingOnDisk.join(', '));
    }

    console.log(`[db] применено шагов: ${applied.size}, ждёт: ${pending.length}`);
    if (statusOnly) return;
    if (pending.length === 0) {
        console.log('[db] новых шагов нет: перечитываю функции из rpc/');
    }

    for (const file of pending) {
        if (dryRun) {
            console.log('  · ' + file);
            continue;
        }
        const started = Date.now();
        try {
            await sql.unsafe(fs.readFileSync(path.join(SUPABASE, file), 'utf8'));
            console.log(`  ✓ ${file} (${Date.now() - started} мс)`);
        } catch (error) {
            console.error(`  ✗ ${file}: ${error.message}`);
            throw error;
        }
    }

    // Тела функций из supabase/rpc/ перечитываются при каждом запуске, даже без
    // новых шагов: иначе правка RPC не доедет до базы без фиктивной миграции.
    const rpcDir = path.join(SUPABASE, 'rpc');
    if (fs.existsSync(rpcDir)) {
        const rpcFiles = fs.readdirSync(rpcDir).filter((file) => file.endsWith('.sql')).sort();
        for (const file of rpcFiles) {
            if (dryRun) {
                console.log('  · rpc/' + file);
                continue;
            }
            await sql.unsafe(fs.readFileSync(path.join(rpcDir, file), 'utf8'));
            console.log('  ↻ rpc/' + file);
        }
    }

    if (dryRun) console.log('[db] --dry: ничего не применено');
}

main()
    .catch((error) => {
        console.error('[db] остановлено:', error.message);
        process.exitCode = 1;
    })
    .finally(() => sql.end({ timeout: 5 }));
