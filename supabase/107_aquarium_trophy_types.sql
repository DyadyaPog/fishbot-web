-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('107_aquarium_trophy_types.sql');

-- ============================================================================
-- Шаг 107: признак трофея отделён от типа рыбы, бонус задан по типу.
--
-- Раньше aquarium_aq_fish_type сводил любую тайную или уникальную рыбу
-- к trophy_midwater: донный трофей терял свой тип в экономике, а кормление
-- запрещалось проверкой типа. Теперь:
--   * aquarium_aq_is_trophy(meta) — признак трофея: rarity = 'hidden' или
--     meta.unique = true; по нему запрещено кормление в aquarium_aq_feed;
--   * aquarium_aq_fish_type(meta) сохраняет любой трофейный тип с префиксом
--     trophy (trophy_midwater, trophy_bottom); пустой или нетрофейный
--     тип падает в trophy_midwater;
--   * aquarium_aq_trophy_pearl_base(type) — база жемчуга трофея по типу
--     (сейчас у обоих типов 100 💎/ч); её вызывает aquarium_aq_fish_pearl_units;
--   * счётчик трофеев в aquarium_aq_json и aquarium_aq_tick считает всех
--     трофеев по признаку, а не по одному типу.
--
-- Тип по-прежнему задаёт и поведение в сцене (fish_type из meta), и бонус.
-- Схема не меняется. Тела функций — supabase/rpc/aquarium_progression.sql,
-- а сгенерированная aquarium_aq_trophy_pearl_base — в
-- supabase/rpc/aquarium_00_trophy_types.sql. Источник трофейных типов —
-- fishBot/src/config/aquarium-trophy-types.js (npm run contract:export).
--
-- Проверить вручную:
--   select aquarium_aq_is_trophy('{"rarity":"hidden"}'::jsonb); -- true
--   select aquarium_aq_fish_type('{"rarity":"hidden","fish_type":"trophy_bottom"}'::jsonb); -- trophy_bottom
-- ============================================================================

-- Отметка в учёте миграций: повторный запуск этого файла будет остановлен.
select register_migration('107_aquarium_trophy_types.sql');
