-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('72_command_bundles.sql');

-- ============================================================================
-- Шаг 72: вещи, которые команды делали лишними запросами.
--
--   cleanse_artifact_bundle()   — cleanse_artifact (шаг 15) плюс обновлённая
--                                 строка инвентаря в том же ответе: `!очистить`
--                                 больше не перечитывает инвентарь после очистки;
--   cleanse_artifact_by_name()  — поиск артефакта по названию/id и очистка
--                                 одним запросом;
--   equip_item_by_name()        — поиск снаряжения по названию/id и
--                                 экипировка одним запросом;
--   admin_adjust_balance()      — админское изменение баланса с порогом 0
--                                 внутри транзакции: `!обезжирить` не считает
--                                 баланс в боте и не «уезжает» при гонке;
--   inventory_view()            — инвентарь с ценами + игрок + активные баффы
--                                 одним ответом: `!инвентарь` больше не читает
--                                 инвентарь дважды (цены и rigging).
--
-- Механика не дублируется: bundle вызывает уже существующий cleanse_artifact,
-- цены берёт из inventory_sell_prices (шаг 32), баффы — тем же фильтром, что
-- cast_bundle (шаг 67). Новых таблиц нет, ничего не удаляется.
--
-- Запускать в Supabase → SQL Editor после 71_sell_items_batch.sql.
-- Перед запуском один раз выполните 00_schema_migrations.sql: он добавит файл
-- в migration_order. Скрипт идемпотентен.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Очистка артефакта вместе с обновлённой строкой инвентаря.
--
-- Повторяет ответ cleanse_artifact (все ключи сохраняются: ok, method, cost,
-- curseChance, cursed, effects, name, balance) и при успехе добавляет item —
-- ту же строку inventory, что прочитал бы бот после очистки. Порядок и
-- правила (свиток, гадалка, риск, списание монет, событие) остаются в шаге 15:
-- здесь только чтение результата.
-- ---------------------------------------------------------------------------
create or replace function cleanse_artifact_bundle(
    p_inventory_id bigint,
    p_username     text default null,
    p_message_id   text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_result jsonb;
    v_row    inventory%rowtype;
begin
    v_result := cleanse_artifact(p_inventory_id, p_username, p_message_id);

    -- Отказ (не найден, не артефакт, нет свитка и денег) возвращается как есть:
    -- строку показывать нечего.
    if v_result is null or coalesce((v_result->>'ok')::boolean, false) is not true then
        return v_result;
    end if;

    select * into v_row
      from inventory
     where id = p_inventory_id;

    return v_result || jsonb_build_object('item', to_jsonb(v_row));
end $$;

comment on function cleanse_artifact_bundle(bigint, text, text) is
    'cleanse_artifact плюс обновлённая строка инвентаря: `!очистить` без повторного чтения инвентаря.';

revoke all on function cleanse_artifact_bundle(bigint, text, text) from public, anon, authenticated;
grant execute on function cleanse_artifact_bundle(bigint, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- Очистка артефакта по названию или id одним запросом.
--
-- Раньше бот читал всю инвентарь, искал строку и только потом звал RPC: два
-- запроса вместо одного. Здесь артефакт ищется в пределах канала и игрока
-- (та же логика, что в findArtifactRow), после чего вызывается cleanse_artifact
-- (шаг 15) — механика, цены и ролл остаются там.
--
-- Возвращает ответ cleanse_artifact_bundle (ok/method/cost/curseChance/name/
-- balance плюс item) либо { ok: false, code: 'not_found' }.
-- ---------------------------------------------------------------------------
create or replace function cleanse_artifact_by_name(
    p_channel_id bigint,
    p_user_id    bigint,
    p_query      text,
    p_username   text default null,
    p_message_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_query  text := lower(btrim(coalesce(p_query, '')));
    v_item   inventory%rowtype;
    v_result jsonb;
begin
    select * into v_item
      from inventory
     where channel_id = p_channel_id
       and user_id    = p_user_id
       and item_type  = 'artifact'
       and (lower(item_id) = v_query
            or lower(coalesce(meta->>'name', '')) = v_query
            or (v_query ~ '^[0-9]+$' and id = v_query::bigint))
     order by id
     limit 1;

    if not found then
        return jsonb_build_object('ok', false, 'code', 'not_found');
    end if;

    v_result := cleanse_artifact(v_item.id, p_username, p_message_id);

    if v_result is null or coalesce((v_result->>'ok')::boolean, false) is not true then
        return v_result;
    end if;

    select * into v_item from inventory where id = v_item.id;
    return v_result || jsonb_build_object('item', to_jsonb(v_item));
end $$;

comment on function cleanse_artifact_by_name(bigint, bigint, text, text, text) is
    'Поиск артефакта по названию/id и очистка одним запросом (`!очистить`).';

revoke all on function cleanse_artifact_by_name(bigint, bigint, text, text, text) from public, anon, authenticated;
grant execute on function cleanse_artifact_by_name(bigint, bigint, text, text, text) to service_role;

-- ---------------------------------------------------------------------------
-- Экипировка по названию или id одним запросом.
--
-- Раньше бот читал инвентарь, находил строку и делал два UPDATE: теперь всё это
-- в одном RPC. Слоты снаряжения — те же, что EQUIPMENT_TYPES в боте
-- (rod/line/hook/bait). Правило прежнее: сначала снимается всё надетое
-- в этом слоте, затем надевается найденный предмет.
--
-- Возвращает { ok, name, item } либо { ok: false, code:
-- 'not_found' | 'not_equippable' | 'bad_query' }.
-- ---------------------------------------------------------------------------
create or replace function equip_item_by_name(
    p_channel_id bigint,
    p_user_id    bigint,
    p_query      text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_query text := lower(btrim(coalesce(p_query, '')));
    v_item  inventory%rowtype;
begin
    if v_query = '' then
        return jsonb_build_object('ok', false, 'code', 'bad_query');
    end if;

    select * into v_item
      from inventory
     where channel_id = p_channel_id
       and user_id    = p_user_id
       and (lower(item_id) = v_query
            or lower(coalesce(meta->>'name', '')) = v_query)
     order by id
     limit 1;

    if not found then
        return jsonb_build_object('ok', false, 'code', 'not_found');
    end if;

    if v_item.item_type not in ('rod', 'line', 'hook', 'bait') then
        return jsonb_build_object(
            'ok',   false,
            'code', 'not_equippable',
            'name', coalesce(v_item.meta->>'name', v_item.item_id)
        );
    end if;

    update inventory
       set is_equipped = false,
           updated_at  = now()
     where channel_id = p_channel_id
       and user_id    = p_user_id
       and item_type  = v_item.item_type
       and is_equipped;

    update inventory
       set is_equipped = true,
           updated_at  = now()
     where id = v_item.id;

    select * into v_item from inventory where id = v_item.id;

    return jsonb_build_object(
        'ok',   true,
        'name', coalesce(v_item.meta->>'name', v_item.item_id),
        'item', to_jsonb(v_item)
    );
end $$;

comment on function equip_item_by_name(bigint, bigint, text) is
    'Поиск снаряжения по названию/id и экипировка одним запросом (`!equip`).';

revoke all on function equip_item_by_name(bigint, bigint, text) from public, anon, authenticated;
grant execute on function equip_item_by_name(bigint, bigint, text) to service_role;

-- ---------------------------------------------------------------------------
-- Админское изменение баланса одной транзакцией.
--
-- Порог 0 и «сколько реально изменилось» считаются здесь, а не в боте:
-- между чтением и записью баланс мог измениться покупкой или забросом.
-- Возвращает:
--   ok            — удалось ли изменить баланс;
--   balance       — новый баланс;
--   applied       — фактический прирост (может быть меньше p_delta, если
--                   списание упиралось в 0);
--   code/error    — player_not_found, если игрока на канале нет.
--
-- Событие не пишется: `!обезжирить` и раньше менял только баланс.
-- ---------------------------------------------------------------------------
create or replace function admin_adjust_balance(
    p_channel_id bigint,
    p_user_id    bigint,
    p_delta      integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_old bigint;
    v_new bigint;
begin
    select p.balance
      into v_old
      from players p
     where p.channel_id = p_channel_id
       and p.user_id    = p_user_id
     for update;

    if v_old is null then
        return jsonb_build_object(
            'ok', false,
            'code', 'player_not_found',
            'error', 'Игрок не найден на этом канале.'
        );
    end if;

    -- Нижний порог — 0: списываем ровно столько, сколько есть.
    v_new := greatest(0, v_old + coalesce(p_delta, 0));

    if v_new <> v_old then
        update players
           set balance = v_new
         where channel_id = p_channel_id
           and user_id    = p_user_id;
    end if;

    return jsonb_build_object(
        'ok', true,
        'balance', v_new,
        'applied', v_new - v_old
    );
end $$;

comment on function admin_adjust_balance(bigint, bigint, integer) is
    'Админское изменение баланса с порогом 0 в одной транзакции (для `!обезжирить`).';

revoke all on function admin_adjust_balance(bigint, bigint, integer) from public, anon, authenticated;
grant execute on function admin_adjust_balance(bigint, bigint, integer) to service_role;

-- ---------------------------------------------------------------------------
-- Инвентарь с ценами, игрок и активные баффы одним ответом.
--
-- Заменяет два чтения `!инвентарь`: getInventoryWithPrices (инвентарь + цены) и
-- cast_bundle (игрок + инвентарь + баффы). Раньше инвентарь передавалась дважды;
-- здесь она одна, с ценой продажи из inventory_sell_prices (шаг 32) — те же
-- числа, что начислит sell_item. Порядок строк тот же, что у
-- getInventoryWithPrices: item_type, id.
-- ---------------------------------------------------------------------------
create or replace function inventory_view(
    p_channel_id bigint,
    p_user_id    bigint
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
    select jsonb_build_object(
        'player', (
            select to_jsonb(p) || jsonb_build_object('level', level_from_xp(p.xp))
              from players p
             where p.channel_id = p_channel_id
               and p.user_id    = p_user_id
        ),
        'inventory', coalesce((
            select jsonb_agg(
                       to_jsonb(i)
                       || jsonb_build_object('sell_price', coalesce(sp.sell_price, 0)::integer)
                       order by i.item_type, i.id
                   )
              from inventory i
              left join inventory_sell_prices(p_channel_id, p_user_id) sp
                     on sp.inventory_id = i.id
             where i.channel_id = p_channel_id
               and i.user_id    = p_user_id
        ), '[]'::jsonb),
        'buffs', coalesce((
            select jsonb_agg(to_jsonb(b) order by b.stack_group)
              from player_buffs b
             where b.channel_id = p_channel_id
               and b.user_id    = p_user_id
               and b.ends_at    > now()
        ), '[]'::jsonb)
    );
$$;

comment on function inventory_view(bigint, bigint) is
    'Инвентарь с ценами, игрок и активные баффы одним ответом (чтение `!инвентарь`).';

revoke all on function inventory_view(bigint, bigint) from public, anon, authenticated;
grant execute on function inventory_view(bigint, bigint) to service_role;

-- ---------------------------------------------------------------------------
-- Ремонт списка предметов одной транзакцией.
--
-- Внутри вызывается repair_item (шаг 21): цена, списание золота, запись
-- прочности и событие остаются его правилами, поэтому расчёт здесь не
-- дублируется. Порядок обхода — как в цикле `!repair`: при нехватке денег
-- остальные строки уже не чинятся (insufficient_funds), прочие ошибки список
-- не прерывают.
--
-- Возвращает только то, что нужно чату:
--   items   — [{ name, uses, max_uses }];
--   errors  — [{ error }] (по одной записи на неудачную строку);
--   spent   — сколько золота списано всего;
--   balance — баланс после последнего успешного ремонта.
-- ---------------------------------------------------------------------------
create or replace function repair_items(
    p_inventory_ids jsonb,
    p_message_id    text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_entry   jsonb;
    v_result  jsonb;
    v_items   jsonb := '[]'::jsonb;
    v_errors  jsonb := '[]'::jsonb;
    v_spent   integer := 0;
    v_balance integer;
begin
    for v_entry in select * from jsonb_array_elements(coalesce(p_inventory_ids, '[]'::jsonb)) loop
        v_result := repair_item((v_entry #>> '{}')::bigint, p_message_id);

        if coalesce((v_result->>'ok')::boolean, false) is not true then
            v_errors := v_errors || jsonb_build_array(jsonb_build_object(
                'error', v_result->>'error'
            ));
            -- Нет денег — дальше чинить нечего, как и в цикле бота.
            exit when v_result->>'code' = 'insufficient_funds';
            continue;
        end if;

        v_items := v_items || jsonb_build_array(jsonb_build_object(
            'name',     v_result->>'name',
            'uses',     v_result->'uses',
            'max_uses', v_result->'maxUses'
        ));
        v_spent := v_spent + coalesce((v_result->>'cost')::integer, 0);
        v_balance := coalesce((v_result->>'balance')::integer, v_balance);
    end loop;

    return jsonb_build_object(
        'items',   v_items,
        'errors',  v_errors,
        'spent',   v_spent,
        'balance', v_balance
    );
end $$;

comment on function repair_items(jsonb, text) is
    'Ремонт списка предметов одной транзакцией: `!repair` без аргументов не делает RPC на каждый предмет.';

revoke all on function repair_items(jsonb, text) from public, anon, authenticated;
grant execute on function repair_items(jsonb, text) to service_role;

-- Отметка в учёте миграций: повторный запуск этого файла будет остановлен.
select register_migration('72_command_bundles.sql');
