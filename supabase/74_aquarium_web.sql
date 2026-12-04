-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('74_aquarium_web.sql');

-- ============================================================================
-- Шаг 74: аквариум из кабинета.
--
-- Шаг 73 разрешил кабинету только читать aquarium: перенос делал бот под
-- service_role. Теперь рыбу можно перетащить в аквариум прямо в кабинете,
-- поэтому нужны две RPC, доступные вошедшему игроку. Владельца берём из
-- accounts по auth.uid(), а не из аргументов: чужую сумку или аквариум
-- подставить нельзя.
--
-- Обе функции двигают одну рыбу за вызов (в сумке quantity может быть > 1),
-- сохраняют meta/origin_event_id/created_at и работают в одной транзакции.
-- ============================================================================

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
    v_limit     integer := 10;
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

    /* Одна строка сумки может хранить несколько одинаковых рыб: забираем одну. */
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
    'Кабинет: переносит одну рыбу из своей сумки в аквариум (предел 10).';

revoke all on function public.aquarium_add_item(bigint, bigint) from public, anon;
grant execute on function public.aquarium_add_item(bigint, bigint) to authenticated;

-- ---------------------------------------------------------------------------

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

    select a.* into v_row
      from aquarium a
     where a.id = p_aquarium_id
       and a.channel_id = p_channel_id
       and a.user_id = v_user
     for update of a;

    if not found then
        return jsonb_build_object('ok', false, 'code', 'not_found');
    end if;

    /* Лимит сумки зависит от уровня игрока, как в магазине. */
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

    select coalesce(nullif(v_row.meta->>'name', ''), it.name, v_row.item_id)
      into v_display
      from items it
     where it.id = v_row.item_id;

    return jsonb_build_object(
        'ok',           true,
        'name',         coalesce(v_display, v_row.item_id),
        'item_id',      v_row.item_id,
        'inventory_id', v_inventory,
        'count',        v_count
    );
end $$;

comment on function public.aquarium_remove_item(bigint, bigint) is
    'Кабинет: возвращает одну свою рыбу из аквариума в сумку.';

revoke all on function public.aquarium_remove_item(bigint, bigint) from public, anon;
grant execute on function public.aquarium_remove_item(bigint, bigint) to authenticated;

select register_migration('74_aquarium_web.sql');
