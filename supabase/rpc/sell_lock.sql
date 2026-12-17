-- Замок на рыбе от продажи.
--
-- Флаг хранится в meta.sell_locked = true у строки inventory. Meta
-- переносится в aquarium и обратно, поэтому замок не теряется при
-- перемещении рыбы между инвентарём и аквариумом.
--
-- Закрытый замок запрещает продажу везде: в кабинете (sell_item,
-- inventory_sell_prices) и в чате (sell_item, sell_all_loot,
-- sell_items_batch — она вызывает sell_item).

create or replace function set_sell_locked(
    p_inventory_id bigint,
    p_locked       boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_uid    uuid := auth.uid();
    v_row    inventory%rowtype;
    v_locked boolean := coalesce(p_locked, true);
begin
    if v_uid is null and coalesce(auth.role(), '') <> 'service_role' then
        raise exception 'требуется вход через Twitch' using errcode = '28000';
    end if;

    select i.* into v_row
      from inventory i
     where i.id = p_inventory_id
       and (
           coalesce(auth.role(), '') = 'service_role'
           or exists (
               select 1 from accounts a
               where a.auth_id = v_uid and a.user_id = i.user_id
           )
       )
     for update;

    if not found then
        raise exception 'рыба не найдена' using errcode = 'P0002';
    end if;

    if v_row.item_type <> 'fish' then
        raise exception 'заблокировать продажу можно только у рыбы' using errcode = '22023';
    end if;

    update inventory
       set meta = case
               when v_locked then meta || '{"sell_locked": true}'::jsonb
               else meta - 'sell_locked'
           end,
           updated_at = now()
     where id = v_row.id;

    return jsonb_build_object(
        'ok', true,
        'inventory_id', v_row.id,
        'sell_locked', v_locked
    );
end $$;

comment on function set_sell_locked(bigint, boolean) is
    'Закрывает или открывает замок продажи на рыбе игрока (meta.sell_locked); владелец проверяется по auth.uid().';

revoke all on function set_sell_locked(bigint, boolean) from public, anon;
grant execute on function set_sell_locked(bigint, boolean) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- inventory_sell_prices(): у рыбы с замком цены продажи нет (null).
-- ---------------------------------------------------------------------------

create or replace function inventory_sell_prices(
    p_channel_id bigint,
    p_user_id    bigint default null
)
returns table (
    inventory_id   bigint,
    sell_price     integer,
    refund_ends_at timestamptz,
    server_now     timestamptz
)
language plpgsql
security definer
stable
set search_path = public
as $$
declare
    v_role text := auth.role();
    v_user bigint;
begin
    if coalesce(v_role, '') = 'service_role' then
        v_user := p_user_id;
    else
        select a.user_id into v_user
        from accounts a
        where a.auth_id = auth.uid();
    end if;

    if v_user is null then
        return;
    end if;

    return query
    select i.id,
           case
               when it.rarity = 'hidden' then null
               when i.meta->>'sell_locked' = 'true' then null
               else sell_price_of(i.item_id, i.item_type, i.meta, i.quantity, i.created_at)
           end,
           case
               -- У артефактов полного возврата нет: таймер кабинету не нужен.
               when i.item_type in ('rod', 'line', 'hook', 'bait')
                   then i.created_at + interval '5 minutes'
           end,
           now()
      from inventory i
      left join items it on it.id = i.item_id
     where i.channel_id = p_channel_id
       and i.user_id = v_user;
end $$;

comment on function inventory_sell_prices(bigint, bigint) is
    'Цены продажи предметов игрока на канале для кабинета и !bag. Тайная и заблокированная рыба не продаётся, артефакты без окна полного возврата.';

revoke all on function inventory_sell_prices(bigint, bigint) from public, anon;
grant execute on function inventory_sell_prices(bigint, bigint) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- sell_item(): рыбу с замком продать нельзя.
-- ---------------------------------------------------------------------------

create or replace function sell_item(
    p_inventory_id bigint,
    p_quantity     integer default null,
    p_message_id   text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_uid        uuid := auth.uid();
    v_message_id text := case when auth.uid() is null then nullif(p_message_id, '') end;
    v_row        inventory%rowtype;
    v_item       items%rowtype;
    v_meta       jsonb;
    v_available  integer;
    v_qty        integer;
    v_buyback    boolean;
    v_uses       numeric;
    v_max_uses   numeric;
    v_remaining  numeric;
    v_price      integer;
    v_balance    integer;
begin
    if v_uid is null and auth.role() is distinct from 'service_role' then
        raise exception 'требуется вход через Twitch' using errcode = '28000';
    end if;

    select i.* into v_row
      from inventory i
     where i.id = p_inventory_id
       and (
           coalesce(auth.role(), '') = 'service_role'
           or exists (
               select 1 from accounts a
               where a.auth_id = v_uid and a.user_id = i.user_id
           )
       )
     for update;

    if not found then
        raise exception 'предмет не найден' using errcode = 'P0002';
    end if;

    if v_row.is_equipped then
        raise exception 'сначала снимите предмет' using errcode = '22023';
    end if;

    select * into v_item from items where id = v_row.item_id;
    if not found then
        raise exception 'предмет отсутствует в каталоге' using errcode = 'P0002';
    end if;

    -- Тайная редкость — пасхалка, а не источник золота.
    if v_item.rarity = 'hidden' then
        raise exception 'тайную рыбу продать нельзя' using errcode = '22023';
    end if;

    -- Замок продажи из кабинета: рыба не продаётся, пока замок закрыт.
    if v_row.item_type = 'fish' and v_row.meta->>'sell_locked' = 'true' then
        raise exception 'рыба заблокирована для продажи' using errcode = '22023';
    end if;

    v_meta := coalesce(v_row.meta, '{}'::jsonb);

    if v_row.item_type = 'artifact'
       and jsonb_typeof(v_meta->'cursed') = 'boolean'
       and (v_meta->>'cursed')::boolean then
        raise exception 'проклятый артефакт продать нельзя' using errcode = '22023';
    end if;

    v_available := greatest(1, coalesce(v_row.quantity, 1));
    v_qty := case
        when p_quantity is null or p_quantity <= 0 then v_available
        else least(v_available, p_quantity)
    end;

    v_buyback := v_row.item_type in ('rod', 'line', 'hook', 'bait', 'artifact');
    v_price := sell_price_of(v_row.item_id, v_row.item_type, v_meta, v_qty, v_row.created_at);

    if jsonb_typeof(v_meta->'uses') = 'number' then
        v_uses := (v_meta->>'uses')::numeric;
    elsif jsonb_typeof(v_meta->'durability') = 'number' then
        v_uses := (v_meta->>'durability')::numeric;
    end if;
    if jsonb_typeof(v_meta->'max_uses') = 'number' then
        v_max_uses := (v_meta->>'max_uses')::numeric;
    end if;

    if v_buyback
       and v_max_uses is not null and v_max_uses > 0
       and v_uses is not null and v_uses <> -1 then
        v_remaining := v_uses - least(v_uses, v_qty * v_max_uses);

        if v_remaining <= 0 then
            delete from inventory where id = v_row.id;
        else
            update inventory
               set meta       = jsonb_set(v_meta, '{uses}', to_jsonb(v_remaining)),
                   quantity   = greatest(1, ceil(v_remaining / v_max_uses)::integer),
                   updated_at = now()
             where id = v_row.id;
        end if;
    elsif v_available > v_qty then
        update inventory
           set quantity = v_available - v_qty,
               updated_at = now()
         where id = v_row.id;
    else
        delete from inventory where id = v_row.id;
    end if;

    update players p
       set balance = p.balance + v_price
     where p.channel_id = v_row.channel_id
       and p.user_id    = v_row.user_id
    returning p.balance into v_balance;

    -- Событие пишет только кабинет (продажа без message_id). Бот передаёт
    -- message_id и логирует продажу сам, одним агрегированным событием.
    if v_message_id is null then
        insert into events (channel_id, user_id, type, message_id, payload)
        values (
            v_row.channel_id, v_row.user_id, 'inventory_sell', v_message_id,
            jsonb_strip_nulls(jsonb_build_object(
                'inventoryId', v_row.id,
                'itemId',      v_row.item_id,
                'itemType',    v_row.item_type,
                'quantity',    v_qty,
                'gold',        v_price,
                'uses',        v_uses,
                'max_uses',    v_max_uses,
                'source',      case when v_message_id is null then 'web' else 'bot' end
            ))
        );
    end if;

    return jsonb_build_object(
        'ok',       true,
        'gold',     v_price,
        'balance',  coalesce(v_balance, 0),
        'name',     v_item.name,
        'quantity', v_qty
    );
end $$;

comment on function sell_item(bigint, integer, text) is
    'Продаёт предмет (или часть стака) по правилам !sell. Тайная и заблокированная рыба не продаётся. Событие пишет только кабинет; бот логирует агрегированно.';

revoke all on function sell_item(bigint, integer, text) from public, anon;
grant execute on function sell_item(bigint, integer, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- sell_all_loot(): рыба с замком остаётся в инвентаре.
-- ---------------------------------------------------------------------------

create or replace function sell_all_loot(
    p_channel_id bigint,
    p_user_id    bigint default null,   -- бот под service_role
    p_message_id text   default null    -- как у sell_item: null = кабинет
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_uid           uuid    := auth.uid();
    v_message_id    text    := case when auth.uid() is null then nullif(p_message_id, '') end;
    v_user          bigint;
    v_row           inventory%rowtype;
    v_total         integer := 0;
    v_sold          integer := 0;
    v_rows          integer := 0;
    v_fish          integer := 0;
    v_fish_gold     integer := 0;
    v_treasure      integer := 0;
    v_treasure_gold integer := 0;
    v_unique        integer := 0;
    v_hidden        integer := 0;
    v_balance       integer;
    v_meta          jsonb;
    v_qty           integer;
    v_price         integer;
    v_items         jsonb   := '[]'::jsonb;
begin
    -- Игрок: бот присылает p_user_id, кабинет определяется по auth.uid().
    if coalesce(auth.role(), '') = 'service_role' then
        v_user := p_user_id;
    else
        select a.user_id into v_user
        from accounts a
        where a.auth_id = v_uid;
    end if;

    if v_user is null then
        raise exception 'требуется вход через Twitch' using errcode = '28000';
    end if;

    -- Что остаётся в инвентаре. Признаки уникальности — как в боте: справочник
    -- items.is_unique или метка экземпляра meta.unique. Сначала уникальные,
    -- тайные — из остатка: так же считает sell.command.js.
    select count(*) filter (
               where it.rarity = 'hidden'
                 and not coalesce(it.is_unique, false)
                 and coalesce(i.meta->>'unique', 'false') <> 'true'
           ),
           count(*) filter (
               where coalesce(it.is_unique, false)
                  or coalesce(i.meta->>'unique', 'false') = 'true'
           )
      into v_hidden, v_unique
      from inventory i
      join items it on it.id = i.item_id
     where i.channel_id = p_channel_id
       and i.user_id    = v_user
       and i.item_type in ('fish', 'treasure')
       and not i.is_equipped;

    for v_row in
        select i.*
          from inventory i
          join items it on it.id = i.item_id
         where i.channel_id = p_channel_id
           and i.user_id    = v_user
           and i.item_type in ('fish', 'treasure')
           and not i.is_equipped
           and it.rarity is distinct from 'hidden'
           and not coalesce(it.is_unique, false)
           and coalesce(i.meta->>'unique', 'false') <> 'true'
           and coalesce(i.meta->>'sell_locked', 'false') <> 'true'
         order by i.id
         for update of i
    loop
        v_meta  := coalesce(v_row.meta, '{}'::jsonb);
        v_qty   := greatest(1, coalesce(v_row.quantity, 1));
        v_price := sell_price_of(v_row.item_id, v_row.item_type, v_meta, v_qty, v_row.created_at);

        delete from inventory where id = v_row.id;

        v_total := v_total + v_price;
        v_sold  := v_sold + v_qty;
        v_rows  := v_rows + 1;

        if v_row.item_type = 'fish' then
            v_fish      := v_fish + v_qty;
            v_fish_gold := v_fish_gold + v_price;
        else
            v_treasure      := v_treasure + v_qty;
            v_treasure_gold := v_treasure_gold + v_price;
        end if;

        v_items := v_items || jsonb_build_object(
            'inventoryId', v_row.id,
            'itemId',      v_row.item_id,
            'itemType',    v_row.item_type,
            'quantity',    v_qty,
            'gold',        v_price
        );

        -- Событие пишет только кабинет. Бот передаёт message_id и логирует
        -- продажу сам, одним агрегированным inventory_sell.
        if v_message_id is null then
            insert into events (channel_id, user_id, type, message_id, payload)
            values (
                v_row.channel_id, v_row.user_id, 'inventory_sell', v_message_id,
                jsonb_strip_nulls(jsonb_build_object(
                    'inventoryId', v_row.id,
                    'itemId',      v_row.item_id,
                    'itemType',    v_row.item_type,
                    'quantity',    v_qty,
                    'gold',        v_price,
                    'source',      'web'
                ))
            );
        end if;
    end loop;

    -- Баланс — одним обновлением на всю продажу.
    if v_rows > 0 then
        update players p
           set balance = p.balance + v_total
         where p.channel_id = p_channel_id
           and p.user_id    = v_user
        returning p.balance into v_balance;
    end if;

    if v_balance is null then
        select p.balance into v_balance
        from players p
        where p.channel_id = p_channel_id
          and p.user_id    = v_user;
    end if;

    return jsonb_build_object(
        'ok',      true,
        'sold',    v_sold,
        'rows',    v_rows,
        'gold',    v_total,
        'balance', coalesce(v_balance, 0),
        'by_type', jsonb_build_object(
            'fish',     jsonb_build_object('count', v_fish,     'gold', v_fish_gold),
            'treasure', jsonb_build_object('count', v_treasure, 'gold', v_treasure_gold)
        ),
        'items',   v_items,
        'skipped', jsonb_build_object('unique', v_unique, 'hidden', v_hidden)
    );
end $$;

comment on function sell_all_loot(bigint, bigint, text) is
    'Продаёт всю обычную рыбу и сокровища игрока (кроме уникальных, тайных и заблокированных), начисляет золото одним обновлением. Уникальность — по items.is_unique и meta.unique, как в sell.command.js.';

revoke all on function sell_all_loot(bigint, bigint, text) from public, anon;
grant execute on function sell_all_loot(bigint, bigint, text) to authenticated, service_role;
