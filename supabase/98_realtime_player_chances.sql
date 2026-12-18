-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('98_realtime_player_chances.sql');

-- ============================================================================
-- Шаг 98: шансы улова приходят в кабинет по Realtime.
--
-- После request_chances_refresh бот пересчитывает шансы и обновляет строку
-- player_chances. Кабинет больше не опрашивает таблицу каждые 2 секунды, а
-- слушает postgres_changes. Для этого таблица должна быть в публикации
-- supabase_realtime; RLS-политика «player_chances: свой» уже отдаёт игроку
-- только его строки.
--
-- Запускать в Supabase → SQL Editor после 97_close_treasures_public.sql.
-- Скрипт идемпотентен.
-- ============================================================================

do $$
begin
    if not exists (
        select 1 from pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = 'player_chances'
    ) then
        alter publication supabase_realtime add table public.player_chances;
    end if;
end $$;

comment on table public.player_chances is
    'Шансы улова игрока на канале: снимок расчёта бота для кабинета; изменения приходят по Realtime.';

-- Отметка в учёте миграций: повторный запуск этого файла будет остановлен.
select register_migration('98_realtime_player_chances.sql');
