-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('87_trophy_midwater.sql');

-- ============================================================================
-- Шаг 87: тип трофея — trophy_midwater.
--
-- Тайная рыба в аквариуме больше не `trophy`, а `trophy_midwater`: трофей
-- держится в толще воды, и поведение у него своё. Правило прежнее — тип
-- считается от редкости и метки уникальности, поэтому старый `fish_type`
-- (`trophy`) у уже пойманных рыб не мешает:
--   * тайная рыба (rarity = 'hidden') или уникальная рыба (meta.unique)
--     получает тип trophy_midwater;
--   * остальные — свой fish_type.
--
-- Схема не меняется. Тела функций aquarium_aq_fish_type, aquarium_aq_json,
-- aquarium_aq_tick и aquarium_aq_feed — supabase/rpc/aquarium_progression.sql,
-- применить этот файл после функции из репозитория.
--
-- Проверить вручную:
--   select aquarium_aq_fish_type('{"rarity":"hidden"}'::jsonb); -- trophy_midwater
-- ============================================================================

-- Отметка в учёте миграций: повторный запуск этого файла будет остановлен.
select register_migration('87_trophy_midwater.sql');
