-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('92_hidden_player_guard.sql');

-- ============================================================================
-- Шаг 92: база не даёт записать вторую копию тайной рыбы одному игроку.
--
-- Шаг 91 закрыл обычную рыбалку: бот спрашивает число копий у игрока и не
-- роллит вид, который у него уже есть. Но записать копию в обход бота всё
-- ещё можно: параллельный процесс, прямой INSERT, старый код. Этот шаг
-- ставит защиту на таблицы.
--
-- Правило: у игрока (channel_id + user_id) одна строка тайной рыбы
-- (items.rarity = 'hidden') на вид. Считаются inventory и aquarium вместе.
--
-- Перенос рыбы между inventory и aquarium — не новая копия. Функции переноса
-- копируют origin_event_id и created_at, поэтому строка узнаётся как та же
-- самая рыба, и защита её пропускает.
--
-- Тайная рыба не стакается: quantity > 1 у неё тоже запрещено.
--
-- Проверить вручную (должна быть ошибка 23505):
--   insert into inventory (channel_id, user_id, item_id, item_type, quantity, meta)
--   values (:channel, :player, 'iuy_tail', 'fish', 1, '{}'::jsonb);
-- ============================================================================

create or replace function public.hidden_player_copy_guard()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
    v_rarity  text;
    v_is_move boolean;
    -- quantity есть только у inventory: у aquarium колонки нет. Читаем строку
    -- как jsonb, чтобы функция работала на обеих таблицах.
    v_qty     integer := coalesce((to_jsonb(new)->>'quantity')::integer, 1);
    v_qty_old integer := coalesce((to_jsonb(old)->>'quantity')::integer, 1);
begin
    -- Уменьшение количества — это не новая копия (перенос в аквариум).
    if tg_table_name = 'inventory' and tg_op = 'UPDATE' and v_qty <= v_qty_old then
        return new;
    end if;

    select rarity into v_rarity from items where id = new.item_id;
    if v_rarity is distinct from 'hidden' then
        return new;
    end if;

    -- Тайная рыба всегда лежит одной штукой: в inventory quantity = 1.
    if tg_table_name = 'inventory' and v_qty > 1 then
        raise exception 'Тайная рыба % не стакается: у игрока одна копия', new.item_id
            using errcode = '23505';
    end if;

    -- Перенос той же рыбы: origin_event_id и created_at скопированы с исходной
    -- строки. Без origin (старые данные) перенос не угадываем — лучше ошибка,
    -- чем вторая копия.
    v_is_move := tg_op = 'INSERT' and new.origin_event_id is not null;

    if tg_table_name = 'inventory' then
        if exists (
            select 1
              from inventory i
             where i.channel_id = new.channel_id
               and i.user_id    = new.user_id
               and i.item_id    = new.item_id
               and i.id is distinct from new.id
               and not (v_is_move
                        and coalesce(i.quantity, 1) = 1
                        and i.origin_event_id = new.origin_event_id
                        and i.created_at = new.created_at)
        ) then
            raise exception 'У игрока уже есть тайная рыба % в инвентаре', new.item_id
                using errcode = '23505';
        end if;

        if exists (
            select 1
              from aquarium a
             where a.channel_id = new.channel_id
               and a.user_id    = new.user_id
               and a.item_id    = new.item_id
               and not (v_is_move
                        and a.origin_event_id = new.origin_event_id
                        and a.created_at = new.created_at)
        ) then
            raise exception 'У игрока уже есть тайная рыба % в аквариуме', new.item_id
                using errcode = '23505';
        end if;
    else
        if exists (
            select 1
              from aquarium a
             where a.channel_id = new.channel_id
               and a.user_id    = new.user_id
               and a.item_id    = new.item_id
               and a.id is distinct from new.id
        ) then
            raise exception 'У игрока уже есть тайная рыба % в аквариуме', new.item_id
                using errcode = '23505';
        end if;

        if exists (
            select 1
              from inventory i
             where i.channel_id = new.channel_id
               and i.user_id    = new.user_id
               and i.item_id    = new.item_id
               and not (v_is_move
                        and coalesce(i.quantity, 1) = 1
                        and i.origin_event_id = new.origin_event_id
                        and i.created_at = new.created_at)
        ) then
            raise exception 'У игрока уже есть тайная рыба % в инвентаре', new.item_id
                using errcode = '23505';
        end if;
    end if;

    return new;
end $$;

comment on function public.hidden_player_copy_guard() is
    'Не даёт записать вторую копию тайной рыбы игроку: проверяет inventory и aquarium, пропускает перенос той же рыбы (origin_event_id и created_at).';

-- Триггерная функция: её вызывает только триггер, RPC-доступ никому не нужен.
revoke all on function public.hidden_player_copy_guard() from public, anon, authenticated;

drop trigger if exists inventory_hidden_player_insert_guard on public.inventory;
create trigger inventory_hidden_player_insert_guard
    before insert on public.inventory
    for each row execute function public.hidden_player_copy_guard();

drop trigger if exists inventory_hidden_player_update_guard on public.inventory;
create trigger inventory_hidden_player_update_guard
    before update of quantity on public.inventory
    for each row execute function public.hidden_player_copy_guard();

drop trigger if exists aquarium_hidden_player_insert_guard on public.aquarium;
create trigger aquarium_hidden_player_insert_guard
    before insert on public.aquarium
    for each row execute function public.hidden_player_copy_guard();

-- Отметка в учёте миграций: повторный запуск этого файла будет остановлен.
select register_migration('92_hidden_player_guard.sql');
