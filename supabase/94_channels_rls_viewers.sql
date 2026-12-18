-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('94_channels_rls_viewers.sql');

-- ============================================================================
-- Шаг 94: зритель с инвентарём снова видит свои каналы.
--
-- В шаге 93 политика «channels: своё» разрешала чтение строки канала только
-- если Twitch ID вошедшего равен channels.id. Это верно для стримера своего
-- канала, но обычный зритель имеет строки в players/inventory на чужих
-- каналах и терял доступ к channels, поэтому my_channels возвращал пусто.
-- Здесь политика повторяет логику shop_state: канал виден, если у вошедшего
-- есть строка в players на этом канале, либо это его собственный канал.
-- ============================================================================

drop policy if exists "channels: чтение" on public.channels;
drop policy if exists "channels: своё" on public.channels;

create policy "channels: своё" on public.channels
    for select to authenticated
    using (
        exists (
            select 1
              from public.accounts a
             where a.auth_id = (select auth.uid())
               and a.user_id = channels.id
        )
        or exists (
            select 1
              from public.players p
              join public.accounts a on a.user_id = p.user_id
             where p.channel_id = channels.id
               and a.auth_id = (select auth.uid())
        )
    );

revoke all on public.channels from anon, authenticated;
grant select (
    id, login, display_name, bot_status, bot_banned,
    bot_requested_at, bot_joined_at, bot_badge_requested_at, bot_badge_at
) on public.channels to authenticated;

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

select register_migration('94_channels_rls_viewers.sql');
