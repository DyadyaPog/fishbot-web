-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('70_query_bundles.sql');

-- ============================================================================
-- Шаг 70: парные чтения для команд.
--
-- Задача — меньше обращений к базе на одну команду: бот получает всё, что
-- нужно для решения, одним вызовом функции, а не пятью-семью SELECT.
-- Новых таблиц нет, старые функции не переопределяются и не удаляются.
--
--   leviathan_state_json() — состояние охоты одним объектом (закрывает
--                            просроченные охоты, как это делал
--                            leviathanGetState в боте);
--   fish_prepare()         — игрок + инвентарь + баффы (cast_bundle, шаг 67) +
--                            настройки канала + состояние Левиафана:
--                            всё чтение `!fish` одним запросом;
--   abyss_status()         — настройки канала, сезон, прогресс, кошелёк и
--                            состояние Левиафана для `!бездна`, `!вниз`,
--                            `!всплыть`; инвентарь и ids коллекции для лицензии —
--                            по флагам.
--
-- Бот сам решает, что делать с данными (RNG, шансы, цены), поэтому функции
-- только читают. Исключение — закрытие просроченных охот и сезонов: это
-- поддержание порядка, а не игровая логика.
--
-- Запускать в Supabase → SQL Editor после 69_sell_all_loot_instance_unique.sql.
-- Перед запуском один раз выполните 00_schema_migrations.sql: он добавит файл
-- в migration_order. Скрипт идемпотентен.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Состояние Левиафана одним объектом.
--
-- Повторяет SELECT из src/db/leviathan.js (getState): активная охота, только
-- что закрывшиеся, вклад игрока, активность за окно, охоты за сутки,
-- последняя завершённая охота, сезон, глубина, оплата лицензии и отличия
-- настроек канала. Просроченные охоты переводятся в 'escaped' здесь же:
-- иначе проклятие и объявление ухода не сработают до следующего `!fish`.
--
-- p_active_minutes — окно «активные игроки» (1..1440 минут, по умолчанию 60).
-- ---------------------------------------------------------------------------
create or replace function leviathan_state_json(
    p_channel_id     bigint,
    p_user_id        bigint default null,
    p_active_minutes integer default 60,
    p_close_expired  boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_minutes integer := least(1440, greatest(1, coalesce(p_active_minutes, 60)));
    v_closed  jsonb := '[]'::jsonb;
    v_active  jsonb;
    v_damage  integer := 0;
    v_casts   integer := 0;
    v_players integer := 0;
    v_today   integer := 0;
    v_last    jsonb;
    v_season  bigint;
    v_config  jsonb := '{}'::jsonb;
    v_depth   integer := 0;
    v_license timestamptz;
begin
    if p_channel_id is null then
        return null;
    end if;

    -- Просроченные охоты закрываются тем же запросом, что и чтение.
    -- p_close_expired = false — только чтение: закрытие и проклятие остаются
    -- за `!fish`, иначе `!бездна` съела бы событие ухода.
    if coalesce(p_close_expired, true) then
        with closed as (
            update leviathan_hunts
               set state = 'escaped'
             where channel_id = p_channel_id
               and state = 'active'
               and ends_at <= now()
            returning to_jsonb(leviathan_hunts) as hunt
        )
        select coalesce(jsonb_agg(hunt), '[]'::jsonb)
          into v_closed
          from closed;
    end if;

    select
        (select to_jsonb(a)
           from leviathan_hunts a
          where a.channel_id = p_channel_id
            and a.state = 'active'
            and a.ends_at > now()
          limit 1),
        (select d.damage
           from leviathan_damage d
           join leviathan_hunts h on h.id = d.hunt_id
          where h.channel_id = p_channel_id
            and h.state = 'active'
            and h.ends_at > now()
            and d.user_id = p_user_id),
        (select d.casts
           from leviathan_damage d
           join leviathan_hunts h on h.id = d.hunt_id
          where h.channel_id = p_channel_id
            and h.state = 'active'
            and h.ends_at > now()
            and d.user_id = p_user_id),
        (select count(distinct c.user_id)
           from catches c
          where c.channel_id = p_channel_id
            and c.caught_at >= now() - make_interval(mins => v_minutes)),
        (select count(*)
           from leviathan_hunts h
          where h.channel_id = p_channel_id
            and h.started_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc')),
        (select to_jsonb(l)
           from leviathan_hunts l
          where l.channel_id = p_channel_id
            and l.state in ('killed', 'escaped')
          order by l.ends_at desc nulls last
          limit 1),
        (select s.id
           from abyss_seasons s
          where s.channel_id = p_channel_id and s.status = 'active'
          order by s.season_no desc
          limit 1),
        (select cc.settings
           from abyss_channel_config cc
          where cc.channel_id = p_channel_id),
        (select p.depth
           from abyss_progress p
           join abyss_seasons s on s.id = p.season_id
          where p.channel_id = p_channel_id
            and p.user_id = p_user_id
            and s.status = 'active'),
        (select w.license_paid_at
           from abyss_wallets w
          where w.channel_id = p_channel_id and w.user_id = p_user_id)
      into v_active, v_damage, v_casts, v_players, v_today, v_last,
           v_season, v_config, v_depth, v_license;

    return jsonb_build_object(
        'active',         v_active,
        'closed',         v_closed,
        'player_damage',  coalesce(v_damage, 0),
        'player_casts',   coalesce(v_casts, 0),
        'active_players', coalesce(v_players, 0),
        'hunts_today',    coalesce(v_today, 0),
        'last_hunt',      v_last,
        'season_id',      v_season,
        'channel_config', coalesce(v_config, '{}'::jsonb),
        'depth',          coalesce(v_depth, 0),
        'license_paid_at', v_license
    );
end $$;

comment on function leviathan_state_json(bigint, bigint, integer, boolean) is
    'Состояние охоты Левиафана одним объектом; по умолчанию сама же закрывает просроченные охоты.';

revoke all on function leviathan_state_json(bigint, bigint, integer, boolean) from public, anon, authenticated;
grant execute on function leviathan_state_json(bigint, bigint, integer, boolean) to service_role;

-- ---------------------------------------------------------------------------
-- Всё чтение `!fish` одним ответом.
--
-- cast_bundle (шаг 67) уже отдаёт игрока, инвентарь и активные баффы. Здесь к ним
-- добавляется состояние Левиафана (с настройками канала внутри), которое бот
-- раньше читал отдельным запросом. Итог: один вызов вместо четырёх.
-- ---------------------------------------------------------------------------
create or replace function fish_prepare(
    p_channel_id     bigint,
    p_user_id        bigint,
    p_active_minutes integer default 60
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_leviathan jsonb;
begin
    -- Без шага 64 (таблиц Левиафана нет) заброс работает без события,
    -- как и раньше: бот получает null и просто не показывает охоту.
    begin
        v_leviathan := leviathan_state_json(p_channel_id, p_user_id, p_active_minutes);
    exception when undefined_table then
        v_leviathan := null;
    end;

    -- Настройки канала отдельно не кладём: они уже внутри состояния
    -- Левиафана (channel_config), а больше `!fish` их нигде не читает.
    return cast_bundle(p_channel_id, p_user_id) || jsonb_build_object(
        'leviathan', v_leviathan
    );
end $$;

comment on function fish_prepare(bigint, bigint, integer) is
    'Игрок, инвентарь, баффы и состояние Левиафана (с настройками канала) одним чтением на заброс.';

revoke all on function fish_prepare(bigint, bigint, integer) from public, anon, authenticated;
grant execute on function fish_prepare(bigint, bigint, integer) to service_role;

-- ---------------------------------------------------------------------------
-- Статус Бездны одним ответом.
--
-- Заменяет цепочку abyssGetChannelConfig → abyssGetCurrentSeason →
-- abyssGetProgress + abyssGetWallet + leviathanInfo (и чтение инвентаря для
-- `!вниз`). Лестница сюда не входит: её размер задаёт конфиг, который бот
-- узнаёт из этого же ответа, поэтому лидерборд читается отдельно с нужным
-- limit.
--
-- p_with_inventory — вернуть ещё и инвентарь (нужна `!вниз` для проверки места
-- под глубинный улов); `!бездна` и `!всплыть` её не запрашивают.
-- ---------------------------------------------------------------------------
create or replace function abyss_status(
    p_channel_id      bigint,
    p_user_id         bigint,
    p_with_inventory  boolean default false,
    p_with_caught_ids boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_season    jsonb;
    v_progress  jsonb;
    v_wallet    jsonb;
    v_inventory jsonb := '[]'::jsonb;
    v_caught    jsonb := '[]'::jsonb;
    v_leviathan jsonb;
begin
    if p_channel_id is null then
        return null;
    end if;

    -- Просроченный сезон закрывается здесь же: отдельного запроса на это
    -- больше не нужно (раньше getCurrentSeason делал UPDATE, затем SELECT).
    update abyss_seasons
       set status = 'closed',
           closed_at = now(),
           settings = settings || jsonb_build_object('close_reason', 'expired')
     where channel_id = p_channel_id
       and status = 'active'
       and ends_at is not null
       and ends_at <= now();

    select to_jsonb(s)
      into v_season
      from abyss_seasons s
     where s.channel_id = p_channel_id and s.status = 'active'
     order by s.season_no desc
     limit 1;

    if v_season is not null then
        select to_jsonb(p)
          into v_progress
          from abyss_progress p
         where p.channel_id = p_channel_id
           and p.season_id = (v_season->>'id')::bigint
           and p.user_id = p_user_id;
    end if;

    select to_jsonb(w)
      into v_wallet
      from abyss_wallets w
     where w.channel_id = p_channel_id and w.user_id = p_user_id;

    if coalesce(p_with_inventory, false) then
        select coalesce(jsonb_agg(to_jsonb(i) order by i.id), '[]'::jsonb)
          into v_inventory
          from inventory i
         where i.channel_id = p_channel_id and i.user_id = p_user_id;
    end if;

    -- Коллекция для лицензии Бездны: те же distinct item_id из журнала
    -- уловов, что отдавал abyssCaughtItemIds. Спрашивается только когда
    -- лицензия вообще проверяет коллекцию (флаг ставят `!вниз` и `!бездна`).
    if coalesce(p_with_caught_ids, false) then
        select coalesce(jsonb_agg(distinct h.item_id), '[]'::jsonb)
          into v_caught
          from player_catch_history h
         where h.channel_id = p_channel_id
           and h.user_id = p_user_id
           and h.item_id is not null;
    end if;

    -- Без шага 64 таблиц охоты нет: статус Бездны остаётся рабочим.
    -- p_close_expired = false: просроченную охоту закрывает `!fish`, он же
    -- накладывает проклятие; иначе Бездна молча съедала бы это событие.
    begin
        v_leviathan := leviathan_state_json(p_channel_id, p_user_id, 60, false);
    exception when undefined_table then
        -- null, а не {}: бот покажет статус без строки Левиафана, как и
        -- раньше, когда leviathanInfo падал и ошибка глушилась.
        v_leviathan := null;
    end;

    return jsonb_build_object(
        'channel_config', coalesce((
            select cc.settings
              from abyss_channel_config cc
             where cc.channel_id = p_channel_id
        ), '{}'::jsonb),
        'season',    v_season,
        'progress',  v_progress,
        'wallet',    v_wallet,
        'inventory', v_inventory,
        'caught_item_ids', v_caught,
        'leviathan', case when v_leviathan is null then null else jsonb_build_object(
            'active',         v_leviathan->'active',
            'player_damage',  v_leviathan->'player_damage',
            'active_players', v_leviathan->'active_players',
            'hunts_today',    v_leviathan->'hunts_today',
            'last_hunt',      v_leviathan->'last_hunt'
        ) end
    );
end $$;

comment on function abyss_status(bigint, bigint, boolean, boolean) is
    'Настройки канала, сезон, прогресс, кошелёк и Левиафан одним чтением; инвентарь и ids коллекции — по флагам.';

revoke all on function abyss_status(bigint, bigint, boolean, boolean) from public, anon, authenticated;
grant execute on function abyss_status(bigint, bigint, boolean, boolean) to service_role;

-- Отметка в учёте миграций: повторный запуск этого файла будет остановлен.
select register_migration('70_query_bundles.sql');
