-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('93_realtime_bot_status.sql');

-- ============================================================================
-- Шаг 93: статус бота и сигнал «бот жив» приходят в кабинет по Realtime.
-- ============================================================================

drop policy if exists "channels: чтение" on public.channels;
create policy "channels: своё" on public.channels
    for select to authenticated
    using (exists (
        select 1
          from public.accounts a
         where a.auth_id = (select auth.uid())
           and a.user_id = channels.id
    ));

revoke all on public.channels from anon, authenticated;
grant select (
    id, login, display_name, bot_status, bot_banned,
    bot_requested_at, bot_joined_at, bot_badge_requested_at, bot_badge_at
) on public.channels to authenticated;

drop policy if exists "bot_heartbeat: чтение" on public.bot_heartbeat;
create policy "bot_heartbeat: чтение" on public.bot_heartbeat
    for select to authenticated using (true);

revoke all on public.bot_heartbeat from anon, authenticated;
grant select on public.bot_heartbeat to authenticated;

do $$
begin
    if not exists (
        select 1 from pg_publication_tables
         where pubname = 'supabase_realtime'
           and schemaname = 'public'
           and tablename = 'channels'
    ) then
        alter publication supabase_realtime add table public.channels;
    end if;

    if not exists (
        select 1 from pg_publication_tables
         where pubname = 'supabase_realtime'
           and schemaname = 'public'
           and tablename = 'bot_heartbeat'
    ) then
        alter publication supabase_realtime add table public.bot_heartbeat;
    end if;
end $$;

select register_migration('93_realtime_bot_status.sql');
