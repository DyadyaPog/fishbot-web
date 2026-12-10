-- ============================================================================
-- Шаг 82: вход через свой Twitch-провайдер без почты.
--
-- Встроенный провайдер Supabase всегда добавляет scope user:read:email,
-- поэтому кабинет просит у Twitch почту. Свой провайдер (custom:twitch,
-- OIDC) входит только со scope openid, и почта не запрашивается.
--
-- После смены провайдера в auth.identities появляется provider = 'custom:twitch',
-- а функции ниже искали только 'twitch' и не находили профиль. Здесь обе
-- функции принимают оба значения: старые аккаунты со встроенным провайдером
-- продолжают работать.
--
-- Тела функций повторяют 46_bot_access_and_hardening.sql (bot_caller_twitch и
-- claim_profile из шага 49), меняется только условие по провайдеру.
--
-- Запускать в Supabase → SQL Editor после 81_aquarium_endgame.sql.
-- Скрипт идемпотентен.
-- ============================================================================

select assert_migration('82_custom_twitch_provider.sql');

-- ---------------------------------------------------------------------------
-- bot_caller_twitch(): Twitch ID и логин вошедшего
-- ---------------------------------------------------------------------------
-- Повторяет разбор профиля из claim_profile(), но ничего не пишет: RPC нужен
-- только для проверки владельца канала. Клиентам функция не выдаётся — только
-- security definer-обёрткам ниже.

create or replace function bot_caller_twitch()
returns table (twitch_id bigint, login text, display_name text)
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_uid         uuid := auth.uid();
    v_twitch_text text;
    v_twitch      bigint;
    v_login       text;
    v_display     text;
begin
    if v_uid is null then
        raise exception 'требуется вход через Twitch' using errcode = '28000';
    end if;

    -- provider_id из identities не редактируется пользователем. В старых
    -- версиях Supabase ID провайдера лежит в identities.id, поэтому берём его
    -- как запасной вариант. Свой провайдер кладёт ID в sub.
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
           coalesce(
               i.identity_data->>'preferred_username',
               i.identity_data->>'user_name',
               i.identity_data->>'nickname'
           )
      into v_twitch_text, v_login, v_display
      from auth.identities i
     where i.user_id = v_uid
       and i.provider in ('twitch', 'custom:twitch')
     limit 1;

    if v_twitch_text is null or btrim(v_twitch_text) !~ '^[0-9]+$' then
        raise exception 'в профиле нет Twitch ID (provider_id)' using errcode = '22023';
    end if;
    v_twitch := btrim(v_twitch_text)::bigint;

    -- Логин канала = логин пользователя на Twitch, поэтому # и регистр убираем.
    v_login := lower(regexp_replace(coalesce(v_login, ''), '^#', ''));
    if v_login !~ '^[a-z0-9_]{2,25}$' then
        raise exception 'в профиле нет логина Twitch' using errcode = '22023';
    end if;

    return query select v_twitch, v_login, nullif(btrim(coalesce(v_display, v_login)), '');
end $$;

comment on function bot_caller_twitch() is
    'Twitch ID и логин вошедшего: владелец канала для RPC подключения бота.';

revoke all on function bot_caller_twitch() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- claim_profile(): привязка Twitch ID вошедшего к accounts
-- ---------------------------------------------------------------------------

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
           )
      into v_twitch_text, v_username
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
            raise exception 'Twitch ID % уже привязан к другому аккаунту', v_twitch
                using errcode = '23505';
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

-- Отметка в учёте миграций: повторный запуск этого файла будет остановлен.
select register_migration('82_custom_twitch_provider.sql');
