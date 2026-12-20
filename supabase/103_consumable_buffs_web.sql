-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('103_consumable_buffs_web.sql');

-- ============================================================================
-- Шаг 103: использование расходников на сайте.
--
-- Описание баффов хранится в базе (consumable_buffs), а не приходит из браузера:
-- сайт передаёт только id строки инвентаря. Бот синхронизирует таблицу из
-- consumables.json при старте; ниже — начальные значения текущего каталога.
-- RPC use_consumable доступна вошедшему игроку и сама проверяет владельца,
-- списывает расходник, группы баффов и продление в одной транзакции.
-- ============================================================================

create table if not exists public.consumable_buffs (
    item_id    text primary key references public.items (id) on delete cascade,
    kind       text not null default 'buff' check (kind in ('buff', 'special')),
    buffs      jsonb not null default '[]'::jsonb check (jsonb_typeof(buffs) = 'array'),
    updated_at timestamptz not null default now()
);

comment on table public.consumable_buffs is
    'Описание баффов расходников для серверных RPC: синхронизируется ботом из consumables.json.';

alter table public.consumable_buffs enable row level security;
revoke all on public.consumable_buffs from anon, authenticated;
grant select, insert, update, delete on public.consumable_buffs to service_role;

insert into public.consumable_buffs (item_id, kind, buffs) values
    ('scroll_of_cleansing', 'special', '[]'::jsonb),
    ('tonic_bite', 'buff', '[{"buff_id": "tonic_bite", "stack_group": "chance", "buff_name": "Настойка клёва", "duration_seconds": 1800, "effects": [{"type": "type_modifier", "target": "fish", "value": 1.5}, {"type": "type_modifier", "target": "empty", "value": 0.7}]}]'::jsonb),
    ('incense_treasure', 'buff', '[{"buff_id": "incense_treasure", "stack_group": "chance", "buff_name": "Благовоние кладоискателя", "duration_seconds": 900, "effects": [{"type": "type_modifier", "target": "treasure", "value": 2}, {"type": "rarity_bonus", "target": "legendary", "value": 15}]}]'::jsonb),
    ('gold_dust', 'buff', '[{"buff_id": "gold_dust", "stack_group": "gold", "buff_name": "Золотая пыль", "duration_seconds": 1800, "effects": [{"type": "gold_bonus", "value": 30}]}]'::jsonb),
    ('beer', 'buff', '[{"buff_id": "elixir_insight", "stack_group": "xp", "buff_name": "Пиво", "duration_seconds": 1200, "effects": [{"type": "xp_multiplier", "value": 2}]}]'::jsonb),
    ('spirit_feast', 'buff', '[{"buff_id": "spirit_feast_gold", "stack_group": "gold", "buff_name": "Пиршество духов (золото)", "duration_seconds": 1800, "effects": [{"type": "gold_bonus", "value": 120}]}, {"buff_id": "spirit_feast_xp", "stack_group": "xp", "buff_name": "Пиршество духов (опыт)", "duration_seconds": 1800, "effects": [{"type": "xp_multiplier", "value": 3}]}]'::jsonb),
    ('poseidon_gift', 'buff', '[{"buff_id": "poseidon_gift", "stack_group": "chance", "buff_name": "Дар Посейдона", "duration_seconds": 900, "effects": [{"type": "rarity_modifier", "target": "legendary", "value": 3}, {"type": "rarity_modifier", "target": "mythic", "value": 2}]}]'::jsonb)
on conflict (item_id) do update set
    kind = excluded.kind,
    buffs = excluded.buffs,
    updated_at = now();

create or replace function public.use_consumable(p_inventory_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_uid       uuid := auth.uid();
    v_user      bigint;
    v_item      inventory%rowtype;
    v_def       consumable_buffs%rowtype;
    v_buffs     jsonb;
    v_buff      jsonb;
    v_group     text;
    v_duration  integer;
    v_groups    text[] := array[]::text[];
    v_existing  player_buffs%rowtype;
    v_started   timestamptz;
    v_ends      timestamptz;
    v_now       timestamptz := now();
    v_cap       timestamptz := now() + interval '60 minutes';
    v_results   jsonb := '[]'::jsonb;
begin
    if v_uid is null then
        raise exception 'требуется вход' using errcode = '28000';
    end if;

    select a.user_id into v_user
      from accounts a
     where a.auth_id = v_uid
     limit 1;

    if v_user is null then
        raise exception 'аккаунт не найден' using errcode = '28000';
    end if;

    if p_inventory_id is null then
        return jsonb_build_object('ok', false, 'code', 'bad_request', 'error', 'Нужен расходник.');
    end if;

    select * into v_item
      from inventory
     where id = p_inventory_id
       and user_id = v_user
     for update;

    if not found then
        return jsonb_build_object('ok', false, 'code', 'not_found',
            'error', 'Расходник не найден в инвентаре.');
    end if;

    if v_item.item_type <> 'consumable' then
        return jsonb_build_object('ok', false, 'code', 'not_consumable',
            'error', 'Это не расходник.');
    end if;

    select * into v_def
      from consumable_buffs
     where item_id = v_item.item_id;

    if not found
       or jsonb_typeof(v_def.buffs) <> 'array'
       or jsonb_array_length(v_def.buffs) = 0 then
        return jsonb_build_object('ok', false, 'code', 'no_buffs',
            'error', 'У этого расходника нет временного баффа.');
    end if;

    v_buffs := v_def.buffs;

    for v_buff in select * from jsonb_array_elements(v_buffs) loop
        v_group := coalesce(v_buff->>'stack_group', '');

        if v_group not in ('chance', 'gold', 'xp') then
            return jsonb_build_object('ok', false, 'code', 'bad_group',
                'error', 'Неизвестная группа баффа: ' || v_group);
        end if;

        if v_group = any(v_groups) then
            return jsonb_build_object('ok', false, 'code', 'duplicate_group',
                'error', 'Группа указана дважды: ' || v_group);
        end if;
        v_groups := array_append(v_groups, v_group);

        v_duration := coalesce((v_buff->>'duration_seconds')::integer, 0);
        if v_duration < 1 or v_duration > 3600 then
            return jsonb_build_object('ok', false, 'code', 'bad_duration',
                'error', 'Длительность баффа вне 1..3600 секунд.');
        end if;
    end loop;

    for v_buff in select * from jsonb_array_elements(v_buffs) loop
        v_group := v_buff->>'stack_group';

        select * into v_existing
          from player_buffs
         where channel_id = v_item.channel_id
           and user_id = v_user
           and stack_group = v_group
         for update;

        if found and v_existing.ends_at > v_now
           and v_existing.item_id <> v_item.item_id then
            return jsonb_build_object(
                'ok', false,
                'code', 'group_busy',
                'error', 'Сейчас действует другой бафф: ' || v_existing.buff_name ||
                    ' (осталось ' || greatest(
                        0,
                        ceil(extract(epoch from (v_existing.ends_at - v_now)))
                    )::integer || ' с). Предмет не потрачен.',
                'stack_group', v_group,
                'buff_name', v_existing.buff_name,
                'remaining_seconds', greatest(
                    0,
                    ceil(extract(epoch from (v_existing.ends_at - v_now)))
                )::integer
            );
        end if;
    end loop;

    insert into events (channel_id, user_id, type, message_id, payload)
    values (
        v_item.channel_id,
        v_user,
        'consumable_used',
        null,
        jsonb_build_object('item_id', v_item.item_id, 'buffs', v_buffs, 'source', 'web')
    );

    if v_item.quantity > 1 then
        update inventory
        set quantity = quantity - 1, updated_at = now()
        where id = v_item.id;
    else
        delete from inventory where id = v_item.id;
    end if;

    for v_buff in select * from jsonb_array_elements(v_buffs) loop
        v_group := v_buff->>'stack_group';
        v_duration := (v_buff->>'duration_seconds')::integer;

        select * into v_existing
          from player_buffs
         where channel_id = v_item.channel_id
           and user_id = v_user
           and stack_group = v_group;

        if found and v_existing.ends_at > v_now and v_existing.item_id = v_item.item_id then
            v_started := v_existing.started_at;
            v_ends := least(v_existing.ends_at + make_interval(secs => v_duration), v_cap);
        else
            v_started := v_now;
            v_ends := least(v_now + make_interval(secs => v_duration), v_cap);
        end if;

        insert into player_buffs (
            channel_id, user_id, buff_id, item_id, stack_group, buff_name,
            duration_seconds, effects, started_at, ends_at, origin_message_id
        ) values (
            v_item.channel_id,
            v_user,
            coalesce(nullif(v_buff->>'buff_id', ''), v_item.item_id || '_' || v_group),
            v_item.item_id,
            v_group,
            coalesce(nullif(v_buff->>'buff_name', ''), v_item.item_id),
            v_duration,
            coalesce(v_buff->'effects', '[]'::jsonb),
            v_started,
            v_ends,
            null
        )
        on conflict (channel_id, user_id, stack_group) do update set
            buff_id = excluded.buff_id,
            item_id = excluded.item_id,
            buff_name = excluded.buff_name,
            duration_seconds = excluded.duration_seconds,
            effects = excluded.effects,
            started_at = excluded.started_at,
            ends_at = excluded.ends_at,
            origin_message_id = excluded.origin_message_id;

        v_results := v_results || jsonb_build_array(jsonb_build_object(
            'buff_id', coalesce(nullif(v_buff->>'buff_id', ''), v_item.item_id || '_' || v_group),
            'stack_group', v_group,
            'buff_name', coalesce(nullif(v_buff->>'buff_name', ''), v_item.item_id),
            'ends_at', v_ends,
            'remaining_seconds', greatest(
                0,
                ceil(extract(epoch from (v_ends - v_now)))
            )::integer
        ));
    end loop;

    return jsonb_build_object('ok', true, 'item_id', v_item.item_id, 'buffs', v_results);
end $$;

comment on function public.use_consumable(bigint) is
    'Использование расходника из кабинета: проверяет владельца строки, баффы берёт из consumable_buffs, списывает предмет и пишет player_buffs одной транзакцией.';

revoke all on function public.use_consumable(bigint) from public, anon;
grant execute on function public.use_consumable(bigint) to authenticated;

select register_migration('103_consumable_buffs_web.sql');
