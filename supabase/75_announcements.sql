-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('75_announcements.sql');

-- ============================================================================
-- Шаг 75: объявления на канал и общие для всех.
--
-- Объявление показывается в кабинете само, без перезагрузки страницы
-- (подписка Supabase Realtime). Пишет его админ/бот (service_role),
-- кабинет только читает по RLS.
--
-- Область действия:
--   * на конкретный канал — channel_id задан;
--   * общее для всех каналов — channel_id is null.
--
-- Жизненный цикл:
--   * если заданы starts_at/ends_at — активно в этом окне;
--   * иначе (ends_at is null) — пока админ не проставит completed_at;
--   * completed_at всегда завершает объявление.
--
-- Запускать в Supabase → SQL Editor после 73_aquarium.sql.
-- ============================================================================

create table if not exists public.announcements (
    id           bigserial       primary key,
    -- null = объявление общее для всех каналов.
    channel_id   bigint          references public.channels (id) on delete cascade,
    title        text            not null,
    body         text            not null,
    -- Тип/серьёзность объявления: info, notice, warning, critical.
    -- Бот использует его для частоты повтора в чате.
    type         text            not null default 'info',
    -- Окно активности. null у starts_at = активно сразу,
    -- null у ends_at = без ограничения по времени.
    starts_at    timestamptz,
    ends_at      timestamptz,
    -- Отметка админа «выполнено»: после неё объявление не показывается.
    completed_at timestamptz,
    completed_by text,
    created_by   text,
    metadata     jsonb,
    completion_message text,
    completion_broadcast_all boolean not null default false,
    completion_sent_at timestamptz,
    created_at   timestamptz     not null default now(),

    constraint announcements_time_check
        check (ends_at is null or starts_at < ends_at),
    constraint announcements_type_check
        check (type in ('info', 'notice', 'warning', 'critical'))
);

comment on table public.announcements is
    'Объявления для кабинета: на канал (channel_id) или общие (channel_id is null). Пишет service_role, кабинет читает по RLS и получает обновления по Realtime.';
comment on column public.announcements.channel_id is
    'Канал объявления; null — объявление общее для всех каналов.';
comment on column public.announcements.starts_at is
    'Начало активности; null — активно сразу (можно задать на будущее).';
comment on column public.announcements.ends_at is
    'Конец активности; null — без ограничения по времени.';
comment on column public.announcements.completed_at is
    'Отметка админа «выполнено»: после неё объявление не показывается, даже если окно ещё открыто.';
comment on column public.announcements.completed_by is
    'Кто из админов отметил объявление выполненным.';
comment on column public.announcements.created_by is
    'Кто создал объявление (админ/бот).';
comment on column public.announcements.metadata is
    'Дополнительные данные объявления (на будущее).';
comment on column public.announcements.type is
    'Тип/серьёзность объявления: info, notice, warning, critical. Бот пишет в чат по разным правилам.';

-- Индекс под запросы кабинета: объявления канала (и общие) по времени создания.
create index if not exists idx_announcements_channel_created
    on public.announcements (channel_id, created_at desc);

-- RLS: кабинет читает объявления своих каналов и общие. Пишет только service_role.
alter table public.announcements enable row level security;

drop policy if exists "announcements: чтение" on public.announcements;
create policy "announcements: чтение" on public.announcements
    for select to authenticated
    using (
        channel_id is null
        or exists (
            select 1
              from public.players p
              join public.accounts a on a.user_id = p.user_id
             where p.channel_id = announcements.channel_id
               and a.auth_id = (select auth.uid())
        )
    );

revoke all on public.announcements from anon, authenticated;
grant select on public.announcements to authenticated;

grant select, insert, update, delete on public.announcements to service_role;
grant usage, select on sequence public.announcements_id_seq to service_role;

-- Realtime: кабинет узнаёт об изменениях сразу, без обновления страницы.
do $$
begin
    if not exists (
        select 1
          from pg_publication_tables
         where pubname = 'supabase_realtime'
           and schemaname = 'public'
           and tablename = 'announcements'
    ) then
        alter publication supabase_realtime add table public.announcements;
    end if;
end $$;

-- Отметка в учёте миграций: повторный запуск этого файла будет остановлен.
select register_migration('75_announcements.sql');