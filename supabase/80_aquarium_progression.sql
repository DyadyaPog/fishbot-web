-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('80_aquarium_progression.sql');

-- ============================================================================
-- Шаг 80: жизнь аквариума — прогресс без престижа.
--
-- Аквариум перестаёт быть складом: рыбы производят планктон, взрослые рыбы
-- дают жемчуг, кормление растит рыбу, а жемчуг и золото покупают постоянные улучшения.
-- Всё это хранится в одной строке на игрока (канал + пользователь).
--
-- Прогресс каждой рыбы (сколько раз её покормили) лежит в aquarium.meta.aq:
--   { "meals": 0..N }
-- Размер (малёк…трофей) не дублируется: он считается по числу кормлений
-- и по весу внутри диапазона вида. Итог — максимум из двух стадий: крупная
-- пойманная рыба сразу взрослая или трофей, кормление может поднять выше.
-- Метаданные переезжают вместе с рыбой в инвентарь и обратно, поэтому прогресс
-- не теряется. Уникальные рыбы по-прежнему не размножаются: здесь нет
-- разведения, только кормление.
--
-- Тела функций — supabase/rpc/aquarium_progression.sql:
--   бот:      aquarium_settle, aquarium_feed, aquarium_upgrade;
--   кабинет:  aquarium_cabinet_status, aquarium_cabinet_feed,
--             aquarium_cabinet_upgrade.
-- Этот шаг только создаёт таблицу и доступы: тела функций лежат в rpc/.
-- ============================================================================

create table if not exists public.aquarium_state (
    channel_id   bigint        not null,
    user_id      bigint        not null,
    -- Планктон — еда. Тратится на кормление, приходит сам со временем.
    plankton     numeric(14,2) not null default 60 check (plankton >= 0),
    -- Жемчуг — валюта улучшений. Дают только взрослые рыбы.
    pearls       numeric(14,2) not null default 0 check (pearls >= 0),
    -- Сытость 0..100: чем выше, тем быстрее идёт производство.
    satiety      numeric(6,2)  not null default 100 check (satiety >= 0 and satiety <= 100),
    -- Уровни улучшений: {"feeder":0,"filter":0,"light":0,"pump":0}.
    upgrades     jsonb         not null default '{}'::jsonb,
    -- Когда последний раз считали производство: оффлайн ограничен насосом.
    last_tick_at timestamptz   not null default now(),
    primary key (channel_id, user_id),
    constraint aquarium_state_player_fk
        foreign key (channel_id, user_id)
        references public.players (channel_id, user_id)
        on delete cascade
);

comment on table public.aquarium_state is
    'Состояние аквариума игрока: планктон, жемчуг, сытость и уровни улучшений.';
comment on column public.aquarium_state.upgrades is
    'Уровни улучшений: feeder (кормушка), filter (фильтр), light (свет), pump (насос).';
comment on column public.aquarium_state.last_tick_at is
    'Последний расчёт производства; оффлайн ограничен уровнем насоса.';

-- ---------------------------------------------------------------------------
-- RLS: кабинет читает только своё состояние, пишет только бот через RPC.
-- ---------------------------------------------------------------------------

alter table public.aquarium_state enable row level security;

drop policy if exists "aquarium_state: свой" on public.aquarium_state;
create policy "aquarium_state: свой" on public.aquarium_state
    for select to authenticated
    using (exists (
        select 1 from public.accounts a
        where a.auth_id = (select auth.uid()) and a.user_id = aquarium_state.user_id
    ));

revoke all on public.aquarium_state from anon, authenticated;
grant select on public.aquarium_state to authenticated;
grant select, insert, update, delete on public.aquarium_state to service_role;

-- Отметка в учёте миграций: повторный запуск этого файла будет остановлен.
select register_migration('80_aquarium_progression.sql');
