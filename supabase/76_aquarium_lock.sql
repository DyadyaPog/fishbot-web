-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('76_aquarium_lock.sql');

-- ============================================================================
-- Шаг 76: 12-часовой кулдаун на рыбу в аквариуме.
--
-- Рыба, которую только что запустили в аквариум, 12 часов «заблокирована»:
-- её нельзя выловить обратно в инвентарь и нельзя с ней ничего делать (пометить,
-- переименовать и т. п.). Блокировка проверяется в RPC aquarium_remove /
-- aquarium_remove_item, поэтому команды бота и действия кабинета не проходят.
--
-- Для отсчёта добавлена колонка added_at (время добавления в аквариум);
-- created_at остаётся временем улова и при переносе сохраняется.
-- Запускать в Supabase → SQL Editor после 75_announcements.sql.
-- ============================================================================

alter table public.aquarium
    add column if not exists added_at timestamptz not null default now();

comment on column public.aquarium.added_at is
    'Время, когда рыба попала в аквариум: 12 часов после него рыба заблокирована (нельзя выловить).';

-- added_at заполняется значением по умолчанию (now()) при вставке, поэтому
-- aquarium_add / aquarium_add_item переопределять не нужно.

-- ---------------------------------------------------------------------
-- aquarium_remove(): блокировка 12 часов.
-- ---------------------------------------------------------------------

create or replace function public.aquarium_remove(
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
    v_name    text := nullif(btrim(coalesce(p_name, '')), '');
    v_row     aquarium%rowtype;
    v_display text;
    v_id      bigint;
    v_count   integer;
begin
    if coalesce(auth.role(), '') <> 'service_role' then
        raise exception 'aquarium_remove доступна только боту' using errcode = '42501';
    end if;

    if p_channel_id is null or p_user_id is null then
        return jsonb_build_object('ok', false, 'code', 'bad_request');
    end if;

    /* Сначала начисляем производство по старому составу. */
    perform public.aquarium_aq_tick(p_channel_id, p_user_id);

    select a.* into v_row
      from aquarium a
      left join items it on it.id = a.item_id
     where a.channel_id = p_channel_id
       and a.user_id = p_user_id
       and (v_name is null
            or lower(coalesce(a.meta->>'name', it.name, a.item_id)) = lower(v_name)
            or a.item_id = v_name)
     order by a.id desc
     limit 1
     for update of a;

    if not found then
        return jsonb_build_object('ok', false, 'code', 'not_found', 'name', v_name);
    end if;

    select it.name into v_display
      from items it
     where it.id = v_row.item_id;
    v_display := coalesce(
        nullif(v_row.meta->>'name', ''), v_display, v_row.item_id
    );

    -- 12-часовая блокировка: рыба, которую только что запустили, не вылавливается.
    if v_row.added_at + interval '12 hours' > now() then
        return jsonb_build_object(
            'ok',      false,
            'code',    'locked',
            'name',    v_display,
            'item_id', v_row.item_id
        );
    end if;

    insert into inventory (
        channel_id, user_id, item_id, item_type, quantity,
        meta, origin_event_id, is_equipped, created_at
    )
    values (
        p_channel_id, p_user_id, v_row.item_id, v_row.item_type, 1,
        v_row.meta, v_row.origin_event_id, false,
        v_row.created_at
    )
    returning id into v_id;

    delete from aquarium where id = v_row.id;

    select count(*) into v_count
      from aquarium
     where channel_id = p_channel_id
       and user_id = p_user_id;

    return jsonb_build_object(
        'ok',           true,
        'name',         v_display,
        'item_id',      v_row.item_id,
        'inventory_id', v_id,
        'count',        v_count
    );
end $$;

comment on function public.aquarium_remove(bigint, bigint, text) is
    'Возвращает рыбу из аквариума в инвентарь одной транзакцией (последнюю добавленную или по названию), дата улова сохраняется; рыба заблокирована 12 часов после добавления.';

-- ---------------------------------------------------------------------
-- aquarium_remove_item(): кабинет, блокировка 12 часов.
-- ---------------------------------------------------------------------

create or replace function public.aquarium_remove_item(
    p_channel_id  bigint,
    p_aquarium_id bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user      bigint;
    v_row       aquarium%rowtype;
    v_player    players%rowtype;
    v_inventory bigint;
    v_count     integer;
    v_level     integer;
    v_limit     integer;
    v_slots     integer;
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

    /* Сначала начисляем производство по старому составу, иначе убранная рыба
       «исчезнет» из расчёта за прошедшее время, в котором она ещё была. */
    perform public.aquarium_aq_tick(p_channel_id, v_user);

    select a.* into v_row
      from aquarium a
     where a.id = p_aquarium_id
       and a.channel_id = p_channel_id
       and a.user_id = v_user
     for update of a;

    if not found then
        return jsonb_build_object('ok', false, 'code', 'not_found');
    end if;

    select coalesce(nullif(v_row.meta->>'name', ''), it.name, v_row.item_id)
      into v_display
      from items it
     where it.id = v_row.item_id;

    -- 12-часовая блокировка: недавно запущенную рыбу нельзя вернуть в инвентарь.
    if v_row.added_at + interval '12 hours' > now() then
        return jsonb_build_object(
            'ok',      false,
            'code',    'locked',
            'name',    coalesce(v_display, v_row.item_id),
            'item_id', v_row.item_id
        );
    end if;

    select p.* into v_player
      from players p
     where p.channel_id = p_channel_id
       and p.user_id = v_user;

    if not found then
        v_level := 1;
    else
        v_level := level_from_xp(v_player.xp);
    end if;

    v_limit := 10 + least(10, greatest(0, v_level / 5));

    select count(*) into v_slots
      from inventory i
     where i.channel_id = p_channel_id
       and i.user_id = v_user
       and i.item_type <> 'artifact';

    if v_slots + 1 > v_limit then
        return jsonb_build_object(
            'ok', false, 'code', 'no_space',
            'limit', v_limit, 'count', v_slots
        );
    end if;

    insert into inventory (
        channel_id, user_id, item_id, item_type, quantity,
        meta, origin_event_id, is_equipped, created_at
    )
    values (
        p_channel_id, v_user, v_row.item_id, v_row.item_type, 1,
        v_row.meta, v_row.origin_event_id, false, v_row.created_at
    )
    returning id into v_inventory;

    delete from aquarium where id = v_row.id;

    select count(*) into v_count
      from aquarium
     where channel_id = p_channel_id
       and user_id = v_user;

    return jsonb_build_object(
        'ok',           true,
        'name',         coalesce(v_display, v_row.item_id),
        'item_id',      v_row.item_id,
        'inventory_id', v_inventory,
        'count',        v_count
    );
end $$;

comment on function public.aquarium_remove_item(bigint, bigint) is
    'Кабинет: возвращает одну свою рыбу из аквариума в инвентарь; рыба заблокирована 12 часов после добавления.';

-- ---------------------------------------------------------------------
-- aquarium_list(): добавляем added_at.
-- ---------------------------------------------------------------------

create or replace function public.aquarium_list(
    p_channel_id bigint,
    p_user_id    bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_rows jsonb;
begin
    if coalesce(auth.role(), '') <> 'service_role' then
        raise exception 'aquarium_list доступна только боту' using errcode = '42501';
    end if;

    if p_channel_id is null or p_user_id is null then
        return '[]'::jsonb;
    end if;

    select coalesce(jsonb_agg(jsonb_build_object(
               'id',              a.id,
               'item_id',         a.item_id,
               'item_type',       a.item_type,
               'meta',            a.meta,
               'origin_event_id', a.origin_event_id,
               'created_at',      a.created_at,
               'added_at',        a.added_at,
               'name',            coalesce(
                                      nullif(a.meta->>'name', ''),
                                      it.name,
                                      a.item_id
                                  )
           ) order by a.id), '[]'::jsonb)
      into v_rows
      from aquarium a
      left join items it on it.id = a.item_id
     where a.channel_id = p_channel_id
       and a.user_id = p_user_id;

    return v_rows;
end $$;

comment on function public.aquarium_list(bigint, bigint) is
    'Рыбы в аквариуме канала по порядку добавления: id, предмет, мета, дата улова, время добавления и название.';

-- Отметка в учёте миграций: повторный запуск этого файла будет остановлен.
select register_migration('76_aquarium_lock.sql');
