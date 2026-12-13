-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('89_fish_details_private.sql');

-- ============================================================================
-- Шаг 89: данные рыбы только по пойманным видам.
--
-- Шаг 88 добавил вес, тип и цену рыбы в items_public, и любой вошедший видел
-- их для всех рыб. Это лишнее: коллекции нужны данные только тех видов,
-- которые игрок уже поймал на своём канале.
--
-- Теперь items_public отдаёт рыбу без цены, веса и типа. Эти поля читает
-- my_caught_fish_stats (supabase/rpc/collection.sql) под правами владельца:
-- она проверяет auth.uid() и канал и возвращает строки только из истории
-- уловов игрока.
--
-- Колонки в items остаются: их заполняет бот и читает RPC.
-- Запускать в Supabase → SQL Editor после 88_fish_details.sql.
-- Скрипт идемпотентен.
-- ============================================================================

drop view if exists public.items_public;

create view public.items_public as
select
    id,
    name,
    rarity,
    /* Цену рыбы знает только её владелец после улова; снаряжение и прочее
       по-прежнему отдают цену. */
    case when kind = 'fish' then null else price end as price,
    kind,
    level_required,
    max_uses,
    description,
    type_modifiers,
    rarity_modifiers,
    image_path,
    sprite_path
from public.items;

comment on view public.items_public is
    'Публичная часть справочника предметов для кабинета: без цены, веса и типа рыбы. Данные пойманной рыбы отдаёт my_caught_fish_stats.';

revoke all on public.items_public from anon, authenticated;
grant select on public.items_public to authenticated;

-- Отметка в учёте миграций.
select register_migration('89_fish_details_private.sql');
