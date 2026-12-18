-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('100_treasure_bucket.sql');

-- ============================================================================
-- Шаг 100: отдельный бакет картинок сокровищ.
--
-- Как у рыб, но бакет свой: treasure-images, имя файла — id сокровища.
-- Заменяет адреса из шага 99.
--
-- Запускать в Supabase → SQL Editor после 99_treasure_image_urls.sql.
-- Скрипт идемпотентен.
-- ============================================================================

update public.items
   set image_path = 'https://early-river-7421.a.tuna.free/storage/v1/object/public/treasure-images/' || id || '.webp'
 where kind = 'treasure';

-- Отметка в учёте миграций.
select register_migration('100_treasure_bucket.sql');
