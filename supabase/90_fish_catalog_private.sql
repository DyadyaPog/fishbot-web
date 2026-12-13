-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('90_fish_catalog_private.sql');

-- ============================================================================
-- Шаг 90: закрытые рыбы не попадают в публичный справочник.
--
-- Шаг 89 убрал у рыбы цену, вес и тип, но оставил имя, редкость и картинку.
-- По ним закрытую карточку можно было раскрыть через API.
--
-- Теперь items_public содержит только не-рыбу. Список и данные пойманных
-- видов отдаёт my_caught_fish_stats (проверяет auth.uid() и канал), а общее
-- число видов — fish_species_total без имён и редкости. Колонки items
-- остаются: их заполняет бот и читает RPC.
--
-- Запускать в Supabase → SQL Editor после 89_fish_details_private.sql.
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
where kind <> 'fish';

comment on view public.items_public is
    'Публичный справочник без рыб: данные пойманных видов отдаёт my_caught_fish_stats.';

revoke all on public.items_public from anon, authenticated;
grant select on public.items_public to authenticated;

-- Отметка в учёте миграций.
select register_migration('90_fish_catalog_private.sql');
