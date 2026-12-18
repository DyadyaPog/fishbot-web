-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('97_close_treasures_public.sql');

-- ============================================================================
-- Шаг 97: закрытые сокровища не попадают в публичный справочник.
--
-- Шаг 95 оставил сокровища в items_public: из неё инвентарь брал название,
-- редкость и описание. Тогда через API можно было увидеть и ещё не пойманные
-- сокровища.
--
-- Теперь items_public не содержит ни рыб, ни сокровищ. Данные тех сокровищ,
-- что игрок уже ловил на канале, отдаёт my_collection (раздел treasure,
-- rpc/collection.sql) — так же, как для рыб. Непойманные виды видны только
-- числами в total и rarity_totals. Инвентарь получает данные сокровищ из
-- my_inventory (rpc/inventory.sql), кабинет — через my_channel.
--
-- Запускать в Supabase → SQL Editor после 96_price_range.sql.
-- Скрипт идемпотентен.
-- ============================================================================

drop view if exists public.items_public;

create view public.items_public as
select
    id,
    name,
    rarity,
    price,
    kind,
    level_required,
    max_uses,
    description,
    type_modifiers,
    rarity_modifiers,
    image_path,
    sprite_path
from public.items
where kind not in ('fish', 'treasure');

comment on view public.items_public is
    'Публичный справочник без рыб и сокровищ: данные пойманных видов отдаёт my_collection.';

revoke all on public.items_public from anon, authenticated;
grant select on public.items_public to authenticated;

-- Отметка в учёте миграций.
select register_migration('97_close_treasures_public.sql');
