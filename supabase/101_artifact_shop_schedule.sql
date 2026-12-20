-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('101_artifact_shop_schedule.sql');

-- ============================================================================
-- Шаг 101: расписание магазина артефактов в базе.
--
-- Магазин артефактов открывается и закрывается по расписанию из базы.
-- Часы бота и активность чата больше не участвуют: статус магазина
-- (открыт, до какого времени, когда откроется снова) считает SQL-функция
-- artifact_shop_status. Ручное окно set_artifact_shop_window остаётся
-- как ручное переопределение.
-- ============================================================================

-- До какого момента ручное закрытие подавляет окна расписания, которые уже
-- начались. Будущие окна (старт позже этой отметки) открываются как обычно.
alter table public.shop_state
    add column if not exists schedule_ignored_before timestamptz;

create table if not exists public.artifact_shop_schedule (
    id                  text primary key,
    -- null — все каналы.
    channel_id          bigint references public.channels (id) on delete cascade,
    enabled             boolean not null default true,
    mode                text not null default 'daily' check (mode in ('daily', 'interval')),
    -- Режим daily: время суток, дни недели (0 — воскресенье, null — все дни,
    -- пустой массив — ни одного), часовой пояс.
    time_of_day         time,
    days                smallint[],
    timezone            text,
    -- Режим interval: каждые every_hours часов после стартовой задержки.
    -- started_at — момент включения/изменения записи, от него идёт задержка.
    every_hours         numeric(8, 2),
    start_delay_minutes integer not null default 0,
    duration_minutes    integer not null default 60,
    started_at          timestamptz not null default now(),
    updated_at          timestamptz not null default now()
);

comment on table public.artifact_shop_schedule is
    'Расписание магазина артефактов: время суток или интервал в часах. Пишет админка, читает SQL-расчёт статуса.';
comment on column public.artifact_shop_schedule.channel_id is
    'Канал расписания; null — все каналы.';
comment on column public.artifact_shop_schedule.started_at is
    'Для режима interval: от этой отметки отсчитывается стартовая задержка.';
comment on column public.shop_state.schedule_ignored_before is
    'Окна расписания с началом не позже этой отметки подавлены ручным открытием или закрытием.';

alter table public.artifact_shop_schedule enable row level security;
revoke all on public.artifact_shop_schedule from anon, authenticated;
grant select, insert, update, delete on public.artifact_shop_schedule to service_role;

select register_migration('101_artifact_shop_schedule.sql');
