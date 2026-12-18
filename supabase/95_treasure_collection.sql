-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('95_treasure_collection.sql');

-- ============================================================================
-- Шаг 95: коллекция сокровищ и одна RPC my_collection.
--
-- Данные для коллекции уже есть: player_catch_history хранит сокровища
-- с kind = 'treasure' и item_id. Шаг подготавливает кабинет к общей коллекции:
--   1. удаляет старые рыбные RPC коллекции (my_caught_fish_stats,
--      fish_species_total, fish_species_rarity_totals, my_caught_fish_ids) —
--      их заменяет одна my_collection (тело функции — rpc/collection.sql);
--   2. заполняет items.image_path для сокровищ путём по умолчанию
--      (assets/treasure-images/<id>.webp), как шаг 29 сделал для рыб.
--
-- items_public пока по-прежнему отдаёт сокровища: из неё кабинет берёт
-- название и описание сокровищ в инвентаре. Закроем её позже, когда
-- инвентарь будет получать эти поля из другого места.
--
-- Запускать в Supabase → SQL Editor после 94_channels_rls_viewers.sql.
-- После применения перечитайте supabase/rpc/collection.sql (migrate.mjs делает
-- это сам). Скрипт идемпотентен.
-- ============================================================================

drop function if exists public.my_caught_fish_stats(bigint);
drop function if exists public.fish_species_total();
drop function if exists public.fish_species_rarity_totals();
drop function if exists public.my_caught_fish_ids(bigint);

update public.items
   set image_path = 'assets/treasure-images/' || id || '.webp'
 where kind = 'treasure'
   and (image_path is null or btrim(image_path) = '');

-- Отметка в учёте миграций.
select register_migration('95_treasure_collection.sql');
