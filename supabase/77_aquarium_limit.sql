-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('77_aquarium_limit.sql');

-- ============================================================================
-- Шаг 77: предел рыб — на игрока (канал + пользователь).
--
-- База — 10 рыб. Купленные слоты лежат в players.aquarium_extra_slots:
-- покупка появится позже, а функция уже читает колонку и складывает её с
-- базой. Бот и кабинет получают готовое число в ответе RPC, а не передают
-- его сами; потолок — 100 (столько показывает сцена кабинета).
--
-- Проверить вручную (выдать один слот игроку):
--   update public.players
--      set aquarium_extra_slots = aquarium_extra_slots + 1
--    where channel_id = 1 and user_id = 42;
-- ============================================================================

-- Дополнительные слоты покупаются на игрока (канал + пользователь).
alter table public.players
    add column if not exists aquarium_extra_slots integer not null default 0
    check (aquarium_extra_slots >= 0);

comment on column public.players.aquarium_extra_slots is
    'Купленные дополнительные слоты аквариума сверх базовых 10 (шаг 77).';

-- Тот же поиск занятости уникальной рыбы/трофея, что и у inventory:
-- (channel_id, item_id), см. idx_inventory_channel_item в 38_extra_indexes.sql.
create index if not exists idx_aquarium_channel_item
    on public.aquarium (channel_id, item_id);

create or replace function public.aquarium_limit(
    p_channel_id bigint,
    p_user_id    bigint default null
)
returns integer
language sql
stable
security definer
set search_path = public
as $$
    select least(
        100,
        10 + coalesce((
            select p.aquarium_extra_slots
              from players p
             where p.channel_id = p_channel_id
               and p.user_id = p_user_id
        ), 0)
    );
$$;

comment on function public.aquarium_limit(bigint, bigint) is
    'Предел рыб игрока: 10 базовых + купленные players.aquarium_extra_slots, не больше 100.';

revoke all on function public.aquarium_limit(bigint, bigint) from public, anon, authenticated;
grant execute on function public.aquarium_limit(bigint, bigint) to service_role;

-- ---------------------------------------------------------------------------
-- aquarium_capacity(): предел для кабинета. Владельца берём из auth.uid(),
-- клиент не присылает user_id.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_capacity(p_channel_id bigint)
returns integer
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_user bigint;
begin
    if auth.uid() is null then
        raise exception 'нужен вход через Twitch' using errcode = '42501';
    end if;

    select a.user_id into v_user
      from public.accounts a
     where a.auth_id = auth.uid();

    return public.aquarium_limit(p_channel_id, v_user);
end $$;

comment on function public.aquarium_capacity(bigint) is
    'Кабинет: сколько рыб помещается в аквариум игрока на этом канале.';

revoke all on function public.aquarium_capacity(bigint) from public, anon, authenticated;
-- Устарела: кабинет берёт предел из my_channel (aquarium_state.limit). Внешним ролям не выдаётся.

-- ---------------------------------------------------------------------------
-- aquarium_add(): лимит больше не аргумент. Старую четырёхаргументную версию
-- убираем, чтобы не осталось двух источников и неоднозначных вызовов.
-- ---------------------------------------------------------------------------
drop function if exists public.aquarium_add(bigint, bigint, text, integer);

create or replace function public.aquarium_add(
    p_channel_id bigint,
    p_user_id    bigint,
    p_name       text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_limit   integer;
    v_name    text := nullif(btrim(coalesce(p_name, '')), '');
    v_row     inventory%rowtype;
    v_display text;
    v_count   integer;
    v_id      bigint;
begin
    if coalesce(auth.role(), '') <> 'service_role' then
        raise exception 'aquarium_add доступна только боту' using errcode = '42501';
    end if;

    if p_channel_id is null or p_user_id is null then
        return jsonb_build_object('ok', false, 'code', 'bad_request');
    end if;

    /* Сначала начисляем производство по старому составу. */
    perform public.aquarium_aq_tick(p_channel_id, p_user_id);

    v_limit := public.aquarium_limit(p_channel_id, p_user_id);

    -- «Последняя пойманная» — свежая по времени улова. По названию — имя
    -- из meta, иначе из справочника items, иначе item_id; сравнение без
    -- учёта регистра, поэтому «Окунь» и «окунь» — одна рыба.
    select i.* into v_row
      from inventory i
      left join items it on it.id = i.item_id
     where i.channel_id = p_channel_id
       and i.user_id = p_user_id
       and i.item_type = 'fish'
       and (v_name is null
            or lower(coalesce(i.meta->>'name', it.name, i.item_id)) = lower(v_name)
            or i.item_id = v_name)
     order by i.created_at desc, i.id desc
     limit 1
     for update of i;

    -- Пусто: рыбы нет (сокровища и снаряжение отсекает item_type = 'fish'
    -- в выборке выше — в аквариум они не попадают).
    if not found then
        return jsonb_build_object('ok', false, 'code', 'not_found', 'name', v_name);
    end if;

    -- Блокировка игрока: два одновременных «добавить» иначе оба увидели бы
    -- 9 рыб и положили одиннадцатую.
    perform 1 from players
     where channel_id = p_channel_id and user_id = p_user_id
     for update;

    select count(*) into v_count
      from aquarium
     where channel_id = p_channel_id
       and user_id = p_user_id;

    if v_count >= v_limit then
        return jsonb_build_object(
            'ok', false, 'code', 'limit', 'limit', v_limit, 'count', v_count
        );
    end if;

    select it.name into v_display
      from items it
     where it.id = v_row.item_id;
    v_display := coalesce(
        nullif(v_row.meta->>'name', ''), v_display, v_row.item_id
    );

    -- Одна рыба — одна строка: quantity в аквариуме нет, параметры рыбы
    -- (вес, цена, дата улова) и так у каждой строки свои.
    insert into aquarium (
        channel_id, user_id, item_id, item_type,
        meta, origin_event_id, created_at
    )
    values (
        p_channel_id, p_user_id, v_row.item_id, v_row.item_type,
        v_row.meta, v_row.origin_event_id, v_row.created_at
    )
    returning id into v_id;

    delete from inventory where id = v_row.id;

    return jsonb_build_object(
        'ok',          true,
        'aquarium_id', v_id,
        'name',        v_display,
        'item_id',     v_row.item_id,
        'count',       v_count + 1,
        'limit',       v_limit
    );
end $$;

comment on function public.aquarium_add(bigint, bigint, text) is
    'Переносит рыбу из инвентаря в аквариум одной транзакцией (последнюю пойманную или по названию); предел берёт из aquarium_limit.';

revoke all on function public.aquarium_add(bigint, bigint, text) from public, anon, authenticated;
grant execute on function public.aquarium_add(bigint, bigint, text) to service_role;

-- ---------------------------------------------------------------------------
-- aquarium_add_item(): кабинет, предел из aquarium_limit.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_add_item(
    p_channel_id   bigint,
    p_inventory_id bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user      bigint;
    v_row       inventory%rowtype;
    v_limit     integer;
    v_count     integer;
    v_aquarium  bigint;
    v_display   text;
begin
    if auth.uid() is null then
        raise exception 'нужен вход через Twitch' using errcode = '42501';
    end if;

    select a.user_id into v_user
      from accounts a
     where a.auth_id = auth.uid();

    if v_user is null then
        raise exception 'профиль не найден' using errcode = '42501';
    end if;

    /* Сначала начисляем производство по старому составу, иначе новая рыба
       посчитается за прошедшее время, в котором её ещё не было. */
    perform public.aquarium_aq_tick(p_channel_id, v_user);

    v_limit := public.aquarium_limit(p_channel_id, v_user);

    select i.* into v_row
      from inventory i
     where i.id = p_inventory_id
       and i.channel_id = p_channel_id
       and i.user_id = v_user
       and i.item_type = 'fish'
     for update of i;

    if not found then
        return jsonb_build_object('ok', false, 'code', 'not_found');
    end if;

    perform 1 from players
     where channel_id = p_channel_id and user_id = v_user
     for update;

    select count(*) into v_count
      from aquarium
     where channel_id = p_channel_id
       and user_id = v_user;

    if v_count >= v_limit then
        return jsonb_build_object(
            'ok', false, 'code', 'limit', 'limit', v_limit, 'count', v_count
        );
    end if;

    insert into aquarium (
        channel_id, user_id, item_id, item_type,
        meta, origin_event_id, created_at
    )
    values (
        p_channel_id, v_user, v_row.item_id, v_row.item_type,
        v_row.meta, v_row.origin_event_id, v_row.created_at
    )
    returning id into v_aquarium;

    /* Одна строка инвентаря может хранить несколько одинаковых рыб: забираем одну. */
    if v_row.quantity > 1 then
        update inventory
           set quantity = quantity - 1,
               updated_at = now()
         where id = v_row.id;
    else
        delete from inventory where id = v_row.id;
    end if;

    select coalesce(nullif(v_row.meta->>'name', ''), it.name, v_row.item_id)
      into v_display
      from items it
     where it.id = v_row.item_id;

    return jsonb_build_object(
        'ok',          true,
        'aquarium_id', v_aquarium,
        'name',        coalesce(v_display, v_row.item_id),
        'item_id',     v_row.item_id,
        'count',       v_count + 1,
        'limit',       v_limit
    );
end $$;

comment on function public.aquarium_add_item(bigint, bigint) is
    'Кабинет: переносит одну рыбу из своей инвентаря в аквариум; предел берёт из aquarium_limit.';

revoke all on function public.aquarium_add_item(bigint, bigint) from public, anon;
grant execute on function public.aquarium_add_item(bigint, bigint) to authenticated;

-- Отметка в учёте миграций: повторный запуск этого файла будет остановлен.
select register_migration('77_aquarium_limit.sql');
