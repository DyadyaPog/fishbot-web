-- Повторяемые RPC: снятие блокировки зависит от улучшения lock.
-- Файл перечитывается при каждой миграции и переопределяет только функцию бота
-- из 76_aquarium_lock.sql; кабинетная версия остаётся в aquarium_progression.sql.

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
    v_name      text := nullif(btrim(coalesce(p_name, '')), '');
    v_row       aquarium%rowtype;
    v_display   text;
    v_id        bigint;
    v_count     integer;
    v_upgrades  jsonb;
begin
    if coalesce(auth.role(), '') <> 'service_role' then
        raise exception 'aquarium_remove доступна только боту' using errcode = '42501';
    end if;

    if p_channel_id is null or p_user_id is null then
        return jsonb_build_object('ok', false, 'code', 'bad_request');
    end if;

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

    select upgrades into v_upgrades
      from aquarium_state
     where channel_id = p_channel_id
       and user_id = p_user_id;

    if v_row.added_at + (public.aquarium_aq_lock_hours(v_upgrades) * interval '1 hour') > now() then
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
