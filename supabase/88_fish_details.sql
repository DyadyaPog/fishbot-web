-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('88_fish_details.sql');

-- ============================================================================
-- Шаг 88: данные рыбы для карточек коллекции в справочнике items.
--
-- Раньше вес, цена и тип рыбы лежали только в конфиге бота и попадали в
-- кабинет через сгенерированный contract.js — то есть в открытый файл.
-- Теперь бот пишет их в items, а кабинет читает из items_public.
--
-- sprite_path добавляется для той же вьюхи: кабинет уже запрашивает это поле
-- (картинки аквариума), но колонки в таблице не было.
--
-- Запускать в Supabase → SQL Editor после 87_trophy_midwater.sql.
-- После применения перезапустите бота: он заполнит новые поля из конфига.
-- Скрипт идемпотентен.
-- ============================================================================

alter table public.items
    add column if not exists min_weight integer;

alter table public.items
    add column if not exists max_weight integer;

alter table public.items
    add column if not exists fish_type text;

alter table public.items
    add column if not exists sprite_path text;

comment on column public.items.min_weight is
    'Минимальный вес рыбы в граммах; null у снаряжения, мусора и сокровищ.';
comment on column public.items.max_weight is
    'Максимальный вес рыбы в граммах; null у снаряжения, мусора и сокровищ.';
comment on column public.items.fish_type is
    'Тип рыбы из конфига бота: surface, midwater, bottom, predator, ambush, eel, drift, jelly.';
comment on column public.items.sprite_path is
    'Путь к спрайту предмета для сцены аквариума; null — берётся путь по id.';

-- Пересоздаём вьюху: create or replace view не умеет добавлять колонки.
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
    sprite_path,
    min_weight,
    max_weight,
    fish_type
from public.items;

comment on view public.items_public is
    'Публичная часть справочника предметов для кабинета: витринные колонки, картинки и данные рыбы для коллекции.';

revoke all on public.items_public from anon, authenticated;
grant select on public.items_public to authenticated;

-- Отметка в учёте миграций.
select register_migration('88_fish_details.sql');
