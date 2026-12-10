-- ============================================================================
-- Шаг 83: перенос привязки после смены Twitch-провайдера.
--
-- Если человек входил раньше через встроенный провайдер `twitch`, Supabase
-- создал один auth-пользователь. Вход через `custom:twitch` создаёт второй.
-- В accounts.auth_id записан первый, поэтому claim_profile() падает с
-- «Twitch ID уже привязан к другому аккаунту», хотя это тот же человек.
--
-- Здесь claim_profile() переносит привязку на текущий вход, но только если у
-- старого входа в auth.identities есть тот же Twitch ID от другого провайдера.
-- Чужой Twitch ID так подставить нельзя: identities заполняет только провайдер.
-- Если Twitch ID у старого входа другой, остаётся прежняя ошибка.
--
-- Тело функции повторяет 82_custom_twitch_provider.sql.
-- Запускать после 82_custom_twitch_provider.sql. Скрипт идемпотентен.
-- ============================================================================

select assert_migration('83_twitch_relink.sql');

create or replace function claim_profile()
returns bigint
language plpgsql
security definer
set search_path = public
as $$
declare
    v_uid         uuid := auth.uid();
    v_twitch_text text;
    v_twitch      bigint;
    v_username    text;
    v_provider    text;
    v_owner       uuid;
begin
    if v_uid is null then
        raise exception 'требуется вход через Twitch' using errcode = '28000';
    end if;

    -- identities заполняет только провайдер; raw_user_meta_data — нет.
    select coalesce(
               nullif(i.identity_data->>'provider_id', ''),
               nullif(i.identity_data->>'sub', ''),
               case when i.id::text ~ '^[0-9]+$' then i.id::text end
           ),
           coalesce(
               i.identity_data->>'user_name',
               i.identity_data->>'preferred_username',
               i.identity_data->>'nickname'
           ),
           i.provider
      into v_twitch_text, v_username, v_provider
      from auth.identities i
     where i.user_id = v_uid
       and i.provider in ('twitch', 'custom:twitch')
     limit 1;

    if v_twitch_text is null or btrim(v_twitch_text) !~ '^[0-9]+$' then
        raise exception 'в профиле нет Twitch ID (provider_id)' using errcode = '22023';
    end if;
    v_twitch := btrim(v_twitch_text)::bigint;

    select a.auth_id into v_owner
      from accounts a
     where a.user_id = v_twitch;

    if found then
        if v_owner is not null and v_owner <> v_uid then
            -- Дубль после смены провайдера: старый вход принадлежит тому же
            -- Twitch ID, но пришёл от другого провайдера. Переносим привязку.
            if exists (
                select 1
                  from auth.identities i
                 where i.user_id = v_owner
                   and coalesce(
                           nullif(i.identity_data->>'provider_id', ''),
                           nullif(i.identity_data->>'sub', ''),
                           case when i.id::text ~ '^[0-9]+$' then i.id::text end
                       ) = v_twitch_text
                   and i.provider is distinct from v_provider
            ) then
                v_owner := null;
            else
                raise exception 'Twitch ID % уже привязан к другому аккаунту', v_twitch
                    using errcode = '23505';
            end if;
        end if;

        update accounts
           set auth_id  = v_uid,
               username = coalesce(nullif(v_username, ''), username)
         where user_id = v_twitch;
    else
        if exists (select 1 from accounts a where a.auth_id = v_uid) then
            raise exception 'этот вход уже привязан к другому Twitch ID' using errcode = '23505';
        end if;

        insert into accounts (user_id, auth_id, username)
        values (v_twitch, v_uid, nullif(v_username, ''));
    end if;

    return v_twitch;
end $$;

comment on function claim_profile() is
    'Привязывает Twitch ID вошедшего (auth.identities) к accounts.auth_id и возвращает Twitch ID.';

revoke all on function claim_profile() from public, anon;
grant execute on function claim_profile() to authenticated;

select register_migration('83_twitch_relink.sql');
