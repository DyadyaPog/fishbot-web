-- Удаление канала из админ-панели.
--
-- Функция только для service_role: панель работает на машине владельца бота
-- ключом бота, кабинет стримера её не видит. Тело живёт здесь, а не в
-- номерном шаге: новых таблиц и колонок нет, поэтому исправление функции не
-- требует новой миграции.

create or replace function public.admin_delete_bot_channel(p_channel_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_row public.channels;
begin
    if auth.role() is distinct from 'service_role' then
        raise exception 'удалять каналы может только бот' using errcode = '42501';
    end if;

    if p_channel_id is null then
        raise exception 'не указан канал' using errcode = '22023';
    end if;

    -- Две таблицы хранят channel_id без внешнего ключа на channels, поэтому
    -- каскад их не тронет: чистим явно, чтобы после удаления не осталось мусора.
    delete from public.chance_refresh_requests where channel_id = p_channel_id;
    delete from public.processed_message_actions where channel_id = p_channel_id;

    -- Все остальные связанные строки уходят каскадом: прямые ссылки на channels
    -- (players, shop_state, abyss_*, leviathan_hunts, aquarium, announcements,
    -- player_feedback) и ссылки на players (inventory, catches, events,
    -- player_chances, player_buffs, aquarium_state). abyss_dives удаляется
    -- через abyss_seasons, leviathan_damage — через leviathan_hunts.
    -- admin_audit_log остаётся: ссылка на канал в нём становится null.
    delete from public.channels
     where id = p_channel_id
    returning * into v_row;

    if v_row.id is null then
        raise exception 'канал % не найден в channels', p_channel_id using errcode = 'P0002';
    end if;

    return jsonb_build_object(
        'ok', true,
        'channelId', v_row.id,
        'login', v_row.login,
        'displayName', v_row.display_name
    );
end $$;

comment on function public.admin_delete_bot_channel(bigint) is
    'Удаляет канал и связанные строки из админ-панели (только service_role).';

revoke all on function public.admin_delete_bot_channel(bigint) from public, anon, authenticated;
grant execute on function public.admin_delete_bot_channel(bigint) to service_role;
