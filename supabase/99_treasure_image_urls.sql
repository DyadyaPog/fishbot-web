-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('99_treasure_image_urls.sql');

-- ============================================================================
-- Шаг 99: публичные URL картинок сокровищ.
--
-- Как у рыб: полный адрес в Supabase Storage, бакет fish-images-full,
-- имя файла — id сокровища.
--
-- Запускать в Supabase → SQL Editor после 98_realtime_player_chances.sql.
-- Скрипт идемпотентен.
-- ============================================================================

update public.items
   set image_path = 'https://early-river-7421.a.tuna.free/storage/v1/object/public/fish-images-full/' || id || '.webp'
 where kind = 'treasure';

-- Отметка в учёте миграций.
select register_migration('99_treasure_image_urls.sql');
