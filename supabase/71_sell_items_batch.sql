-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('71_sell_items_batch.sql');

-- ============================================================================
-- Шаг 71: продажа по имени одним вызовом.
--
-- Не путать с шагами 65/68/69: те переписывают `sell_all_loot` — команду
-- `!sell` без аргументов, которая сметает всю рыбу и сокровища. Здесь другая
-- команда, `!sell [название]`: она продаёт только подходящие строки и
-- оставляет остальное, поэтому список строк приходит от бота.
--
-- Раньше `!sell [название]` вызывал `sell_item` на каждую подходящую строку
-- склада: три рыбы — три обращения к базе. Здесь появляется
-- `sell_items_batch`, которая принимает список строк и продаёт их в одной
-- транзакции, по-прежнему вызывая `sell_item` для каждой внутри базы.
--
-- Почему обёртка, а не копия правил: цену, частичный стак, прочность,
-- тайную рыбу, проклятые артефакты и баланс считает `sell_item`
-- (шаг 32). Здесь только цикл, разбор ошибок и одно агрегированное
-- событие — ровно то, что раньше делал `sell.command.js` в JS.
--
-- Запускать в Supabase → SQL Editor после 70_query_bundles.sql.
-- Перед запуском один раз выполните 00_schema_migrations.sql: он добавит файл
-- в migration_order. Скрипт идемпотентен.
-- ============================================================================

create or replace function sell_items_batch(
    p_channel_id bigint,
    p_user_id    bigint,
    p_items      jsonb,
    p_message_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_list       jsonb := coalesce(p_items, '[]'::jsonb);
    v_entry      jsonb;
    v_id         bigint;
    v_qty        integer;
    v_item_id    text;
    v_item_type  text;
    v_unique     boolean;
    v_result     jsonb;
    v_error      text;
    v_gold       integer;
    v_sold       integer;
    v_balance    integer;
    v_items      jsonb := '[]'::jsonb;
    v_errors     jsonb := '[]'::jsonb;
    v_sold_total integer := 0;
    v_gold_total integer := 0;
    v_message    text := nullif(btrim(coalesce(p_message_id, '')), '');
begin
    if coalesce(auth.role(), '') <> 'service_role' then
        raise exception 'sell_items_batch доступна только боту' using errcode = '42501';
    end if;

    if p_channel_id is null or p_user_id is null then
        return jsonb_build_object('ok', false, 'code', 'bad_request');
    end if;

    -- postgres.js может упаковать массив строкой: принимаем оба вида.
    if p_items is not null and jsonb_typeof(p_items) = 'string' then
        v_list := (p_items #>> '{}')::jsonb;
    end if;
    if jsonb_typeof(v_list) <> 'array' then
        return jsonb_build_object('ok', false, 'code', 'bad_request');
    end if;

    -- Порядок важен: количество по имени распределяется по строкам так же,
    -- как это делал бот в цикле.
    for v_entry in
        select value
          from jsonb_array_elements(v_list) with ordinality as t(value, ord)
         order by t.ord
    loop
        v_id := nullif(btrim(coalesce(v_entry->>'inventory_id', '')), '')::bigint;
        v_qty := nullif(btrim(coalesce(v_entry->>'quantity', '')), '')::integer;

        if v_id is null then
            v_errors := v_errors || jsonb_build_array(jsonb_build_object(
                'inventory_id', null,
                'error', 'не указан номер строки'
            ));
            continue;
        end if;

        v_item_id := null;
        v_item_type := null;
        v_unique := false;
        -- Уникальность — как в шаге 69: справочник items.is_unique или метка
        -- экземпляра meta.unique. Бот фильтрует такую рыбу до вызова, но
        -- проверка в базе страхует от старого клиента и устаревшего каталога.
        select i.item_id, i.item_type,
               coalesce(it.is_unique, false)
                 or coalesce(i.meta->>'unique', 'false') = 'true'
          into v_item_id, v_item_type, v_unique
          from inventory i
          left join items it on it.id = i.item_id
         where i.id = v_id
           and i.channel_id = p_channel_id
           and i.user_id = p_user_id;

        if not found then
            v_errors := v_errors || jsonb_build_array(jsonb_build_object(
                'inventory_id', v_id,
                'error', 'предмет не найден'
            ));
            continue;
        end if;

        if v_unique then
            v_errors := v_errors || jsonb_build_array(jsonb_build_object(
                'inventory_id', v_id,
                'item_id', v_item_id,
                'error', 'уникальную рыбу продать нельзя'
            ));
            continue;
        end if;

        -- Ошибка одной строки (надела, проклят, нет в каталоге) не отменяет
        -- продажу остальных: она попадает в errors, как «остальное не продано».
        v_error := null;
        v_result := null;
        begin
            v_result := sell_item(v_id, v_qty, v_message);
        exception when others then
            v_error := sqlerrm;
        end;

        if v_error is not null or v_result is null then
            v_errors := v_errors || jsonb_build_array(jsonb_build_object(
                'inventory_id', v_id,
                'item_id', v_item_id,
                'error', coalesce(v_error, 'база не вернула результат')
            ));
            continue;
        end if;

        v_gold := coalesce((v_result->>'gold')::integer, 0);
        v_sold := coalesce((v_result->>'quantity')::integer, 0);
        v_balance := coalesce((v_result->>'balance')::integer, v_balance);
        v_sold_total := v_sold_total + v_sold;
        v_gold_total := v_gold_total + v_gold;

        v_items := v_items || jsonb_build_array(jsonb_build_object(
            'inventory_id', v_id,
            'item_id',      v_item_id,
            'item_type',    v_item_type,
            'quantity',     v_sold,
            'gold',         v_gold
        ));
    end loop;

    -- Одно событие на всю продажу — тот же вид, что писал бот:
    -- { source: 'bot', items: [{ inventoryId, itemId, itemType, quantity, gold }] }.
    -- Без message_id (вызов не от бота) события уже пишет сам sell_item
    -- построчно; второе, агрегированное, было бы дублем.
    if v_message is not null and jsonb_array_length(v_items) > 0 then
        insert into events (channel_id, user_id, type, message_id, payload)
        values (
            p_channel_id, p_user_id, 'inventory_sell', v_message,
            jsonb_build_object(
                'source', 'bot',
                'items', (
                    select coalesce(jsonb_agg(jsonb_build_object(
                               'inventoryId', item->'inventory_id',
                               'itemId',      item->'item_id',
                               'itemType',    item->'item_type',
                               'quantity',    item->'quantity',
                               'gold',        item->'gold'
                           )), '[]'::jsonb)
                      from jsonb_array_elements(v_items) as item
                )
            )
        );
    end if;

    return jsonb_build_object(
        'ok',      true,
        'items',   v_items,
        'errors',  v_errors,
        'sold',    v_sold_total,
        'gold',    v_gold_total,
        'balance', coalesce(v_balance, 0)
    );
end $$;

comment on function sell_items_batch(bigint, bigint, jsonb, text) is
    'Продаёт список строк склада одной транзакцией (правила sell_item), не трогает уникальную рыбу и пишет одно событие продажи.';

revoke all on function sell_items_batch(bigint, bigint, jsonb, text) from public, anon, authenticated;
grant execute on function sell_items_batch(bigint, bigint, jsonb, text) to service_role;

-- Отметка в учёте миграций: повторный запуск этого файла будет остановлен.
select register_migration('71_sell_items_batch.sql');
