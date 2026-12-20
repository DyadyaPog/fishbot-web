-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('102_consumable_shop.sql');

-- ============================================================================
-- Шаг 102: платные расходники в обычном магазине.
--
-- Обёртка buy_item и тело buy_item_impl разрешают покупать consumable с ценой > 0.
-- Расходники не экипируются, а повторная покупка складывается в тот же стак.
-- Свиток очищения и золотая пыль остаются с ценой 0 и в магазин не попадают.
-- ============================================================================

-- Обёртка: те же строки витрины, что у shop_items, плюс расходники с ценой.
create or replace function buy_item(
    p_item_id         text,
    p_channel_id      bigint,
    p_user_id         bigint default null,
    p_quantity        integer default 1,
    p_username        text default null,
    p_message_id      text default null,
    p_inventory_limit integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_in_shop boolean;
begin
    if p_item_id is null or btrim(p_item_id) = '' or p_channel_id is null then
        return jsonb_build_object(
            'ok', false,
            'code', 'bad_request',
            'error', 'Нужны канал и предмет.'
        );
    end if;

    -- Ровно те же строки, что отдаёт shop_items(): снаряжение и платные расходники.
    select exists (
        select 1
        from items i
        where i.id = p_item_id
          and i.kind in ('rod', 'line', 'hook', 'bait', 'consumable')
          and i.rarity <> 'starter'
          and coalesce(i.price, 0) > 0
    ) into v_in_shop;

    if not v_in_shop then
        return jsonb_build_object(
            'ok', false,
            'code', 'not_found',
            'error', 'Этого предмета нет в магазине.'
        );
    end if;

    return buy_item_impl(
        p_item_id, p_channel_id, p_user_id, p_quantity,
        p_username, p_message_id, p_inventory_limit
    );
end $$;

comment on function buy_item(text, bigint, bigint, integer, text, text, integer) is
    'Покупка снаряжения и расходников: проверка витрины, затем buy_item_impl.';

-- Тело покупки: разрешаем расходники и не надеваем их как снаряжение.
create or replace function buy_item_impl(
    p_item_id         text,
    p_channel_id      bigint,
    p_user_id         bigint default null,
    p_quantity        integer default 1,
    p_username        text default null,
    p_message_id      text default null,
    p_inventory_limit integer default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_uid          uuid := auth.uid();
    v_role         text := auth.role();
    v_user_id      bigint;
    v_player       players%rowtype;
    v_item         items%rowtype;
    v_row          inventory%rowtype;
    v_exists       boolean := false;
    v_qty          integer;
    v_price        integer;
    v_total        integer;
    v_balance      integer;
    v_level        integer;
    v_limit        integer;
    v_slots        integer;
    v_uses         numeric;
    v_meta         jsonb;
    v_inventory_id bigint;
    v_result       jsonb;
    v_equipped     boolean := false;
begin
    if p_channel_id is null or p_item_id is null or btrim(p_item_id) = '' then
        return jsonb_build_object(
            'ok', false,
            'code', 'bad_request',
            'error', 'Нужны канал и предмет.'
        );
    end if;

    -- Кабинет вызывает RPC от имени вошедшего игрока; service_role — бот.
    if coalesce(v_role, '') = 'service_role' then
        v_user_id := p_user_id;
        if v_user_id is null then
            return jsonb_build_object(
                'ok', false,
                'code', 'bad_request',
                'error', 'Для service_role нужен p_user_id.'
            );
        end if;
    else
        if v_uid is null then
            raise exception 'требуется вход через Twitch' using errcode = '28000';
        end if;

        select a.user_id into v_user_id
        from accounts a
        where a.auth_id = v_uid;

        if not found then
            raise exception 'аккаунт не привязан к игроку' using errcode = '28000';
        end if;

        if p_user_id is not null and p_user_id <> v_user_id then
            raise exception 'нельзя купить предмет другому игроку' using errcode = '42501';
        end if;
    end if;

    v_qty := least(999, greatest(1, coalesce(p_quantity, 1)));

    select * into v_item
    from items
    where id = p_item_id
      and kind in ('rod', 'line', 'hook', 'bait', 'consumable');

    if not found then
        return jsonb_build_object(
            'ok', false,
            'code', 'not_found',
            'error', 'Предмет не найден в магазине.'
        );
    end if;

    if v_item.rarity = 'starter' then
        return jsonb_build_object(
            'ok', false,
            'code', 'starter',
            'error', format('Предмет «%s» является стартовым и не может быть куплен.', v_item.name)
        );
    end if;

    select * into v_player
    from players
    where channel_id = p_channel_id
      and user_id = v_user_id
    for update;

    if not found then
        return jsonb_build_object(
            'ok', false,
            'code', 'player_not_found',
            'error', 'Игрок не найден на этом канале.'
        );
    end if;

    v_level := level_from_xp(v_player.xp);
    if v_level < greatest(1, coalesce(v_item.level_required, 1)) then
        return jsonb_build_object(
            'ok', false,
            'code', 'level_too_low',
            'error', format(
                '«%s» требует %s ур. Ваш уровень: %s.',
                v_item.name,
                greatest(1, coalesce(v_item.level_required, 1)),
                v_level
            ),
            'level', v_level,
            'requiredLevel', greatest(1, coalesce(v_item.level_required, 1))
        );
    end if;

    select * into v_row
    from inventory
    where channel_id = p_channel_id
      and user_id = v_user_id
      and item_id = v_item.id
      and item_type = v_item.kind
    order by id
    limit 1;

    v_exists := found;

    -- Лимит слотов считает бот (уровень, артефакты, ручные настройки).
    -- Клиенту кабинета доверять нельзя: он получает лимит по уровню.
    if coalesce(v_role, '') = 'service_role'
       and p_inventory_limit is not null
       and p_inventory_limit > 0 then
        v_limit := p_inventory_limit;
    else
        v_limit := 10 + least(10, greatest(0, v_level / 5));
    end if;

    if not v_exists then
        select count(*) into v_slots
        from inventory i
        where i.channel_id = p_channel_id
          and i.user_id = v_user_id
          and i.item_type <> 'artifact';

        if v_slots + 1 > v_limit then
            return jsonb_build_object(
                'ok', false,
                'code', 'no_space',
                'error', format('В инвентаре нет места! (Лимит: %s)', v_limit),
                'inventoryLimit', v_limit
            );
        end if;
    end if;

    v_price := greatest(0, coalesce(v_item.price, 0));
    v_total := v_price * v_qty;

    if v_player.balance < v_total then
        return jsonb_build_object(
            'ok', false,
            'code', 'insufficient_funds',
            'error', format(
                'Недостаточно средств! Нужно %s, а у вас %s.',
                v_total,
                v_player.balance
            ),
            'totalPrice', v_total,
            'balance', v_player.balance
        );
    end if;

    -- Заряды, метаданные и стекинг — в общей функции upsert_item_inventory.
    v_result := upsert_item_inventory(
        p_channel_id, v_user_id, v_item, v_qty, nullif(p_message_id, '')
    );

    if not (v_result->>'ok')::boolean then
        return v_result;
    end if;

    v_inventory_id := (v_result->>'inventoryId')::bigint;
    v_uses := case
        when v_result->>'uses' is null then null
        else (v_result->>'uses')::numeric
    end;

    -- Деньги списываем только после успешной записи в инвентарь.
    update players
    set balance = balance - v_total
    where channel_id = p_channel_id
      and user_id = v_user_id
    returning balance into v_balance;

    -- Снаряжение надевается сразу; расходники не экипируются.
    if v_item.kind <> 'consumable' then
        update inventory
        set is_equipped = false,
            updated_at = now()
        where channel_id = p_channel_id
          and user_id = v_user_id
          and item_type = v_item.kind
          and is_equipped
          and id <> v_inventory_id;

        update inventory
        set is_equipped = true,
            updated_at = now()
        where id = v_inventory_id;

        v_equipped := true;
    end if;

    insert into events (channel_id, user_id, type, message_id, payload)
    values (
        p_channel_id,
        v_user_id,
        'purchase',
        nullif(p_message_id, ''),
        jsonb_strip_nulls(jsonb_build_object(
            'username', coalesce(nullif(p_username, ''), v_player.username),
            'itemId', v_item.id,
            'itemType', v_item.kind::text,
            'rarity', v_item.rarity,
            'quantity', v_qty,
            'price', v_price,
            'totalPrice', v_total,
            'uses', v_uses,
            'maxUses', v_item.max_uses,
            'equipped', v_equipped,
            'metadata', jsonb_build_object('name', v_item.name)
        ))
    );

    return jsonb_build_object(
        'ok', true,
        'inventoryId', v_inventory_id,
        'itemId', v_item.id,
        'name', v_item.name,
        'itemType', v_item.kind::text,
        'rarity', v_item.rarity,
        'quantity', v_qty,
        'price', v_price,
        'totalPrice', v_total,
        'balance', v_balance,
        'uses', v_uses,
        'maxUses', v_item.max_uses,
        'equipped', v_equipped
    );
end $$;

comment on function buy_item_impl(text, bigint, bigint, integer, text, text, integer) is
    'Покупка предмета: уровень, место в инвентаре, деньги, заряды, стаки, инвентарь и событие одной транзакцией; расходники не экипируются.';

revoke all on function buy_item_impl(text, bigint, bigint, integer, text, text, integer)
    from public, anon, authenticated;
grant execute on function buy_item_impl(text, bigint, bigint, integer, text, text, integer)
    to service_role;

revoke all on function buy_item(text, bigint, bigint, integer, text, text, integer)
    from public, anon;
grant execute on function buy_item(text, bigint, bigint, integer, text, text, integer)
    to authenticated, service_role;

select register_migration('102_consumable_shop.sql');
