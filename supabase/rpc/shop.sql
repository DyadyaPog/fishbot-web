-- Магазин кабинета: витрина и окно магазина артефактов.
--
-- shop_items(p_rarity) — каталог снаряжения, расходников и артефактов по редкости
-- (перенесено из шага 28 сюда, чтобы тело функции можно было править без
-- нового номера миграции).
--
-- my_shop(p_rarity) — один ответ для вкладки «Магазин»:
--   shop_state — окно и ближайшее открытие магазина по каналам игрока:
--                [{ channel_id, artifact_open_until, artifact_next_open_at }];
--   items      — витрина с готовыми полями карточки: весь каталог при
--                p_rarity = null или только выбранная редкость.

drop function if exists public.shop_items(text);

create or replace function public.shop_items(p_rarity text default null)
returns table (
    item_id          text,
    name             text,
    description      text,
    rarity           text,
    price            integer,
    level_required   integer,
    kind             text,
    artifact_type    text,
    effects          jsonb,
    curse_effects    jsonb,
    curse_chance     numeric,
    type_modifiers   jsonb,
    rarity_modifiers jsonb
)
language sql
stable
security definer
set search_path = public
as $$
    select
        i.id,
        i.name,
        i.description,
        i.rarity,
        i.price,
        i.level_required,
        i.kind::text,
        c.artifact_type,
        c.effects,
        c.curse_effects,
        c.curse_chance,
        i.type_modifiers,
        i.rarity_modifiers
    from items i
    left join artifact_catalog c on c.item_id = i.id
    where (
            i.kind in ('rod', 'line', 'hook', 'bait', 'artifact')
            or (i.kind = 'consumable' and coalesce(i.price, 0) > 0)
          )
      and (p_rarity is null or i.rarity = lower(p_rarity))
    order by
        case i.kind
            when 'rod' then 1
            when 'line' then 2
            when 'hook' then 3
            when 'bait' then 4
            when 'consumable' then 5
            when 'artifact' then 6
            else 7
        end,
        i.price,
        i.id;
$$;

comment on function public.shop_items(text) is
    'Витрина магазина по редкости: снаряжение, платные расходники и артефакты с ценой, описанием, уровнем, типом артефакта, возможными статами и модификаторами снаряжения.';

revoke all on function public.shop_items(text) from public, anon, authenticated;
grant execute on function public.shop_items(text) to service_role;

create or replace function public.my_shop(p_rarity text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_user  bigint;
    v_items jsonb;
begin
    if auth.uid() is null then
        raise exception 'требуется вход' using errcode = '28000';
    end if;

    select a.user_id into v_user
      from accounts a
     where a.auth_id = auth.uid()
     limit 1;

    if v_user is null then
        raise exception 'аккаунт не найден' using errcode = '28000';
    end if;

    select coalesce(jsonb_agg(
               jsonb_build_object(
                   'id',               s.item_id,
                   'name',             s.name,
                   'description',      s.description,
                   'rarity',           s.rarity,
                   'price',            s.price,
                   'levelRequired',    s.level_required,
                   'kind',             s.kind,
                   'artifactType',     s.artifact_type,
                   'effects',          s.effects,
                   'curseChance',      s.curse_chance,
                   'type_modifiers',   s.type_modifiers,
                   'rarity_modifiers', s.rarity_modifiers
               )
               order by s.ord
           ), '[]'::jsonb)
      into v_items
      from shop_items(p_rarity) with ordinality as s(
          item_id, name, description, rarity, price, level_required, kind,
          artifact_type, effects, curse_effects, curse_chance,
          type_modifiers, rarity_modifiers, ord
      );

    return jsonb_build_object(
        'shop_state', coalesce((
            select jsonb_agg(
                       jsonb_build_object(
                           'channel_id',             c.channel_id,
                           'artifact_open_until',    c.status->>'open_until',
                           'artifact_next_open_at',  c.status->>'next_open_at'
                       )
                       order by c.channel_id
                   )
              from (
                  select p.channel_id, artifact_shop_status(p.channel_id) as status
                    from players p
                   where p.user_id = v_user
              ) c
        ), '[]'::jsonb),
        'items', v_items
    );
end $$;

comment on function public.my_shop(text) is
    'Магазин кабинета одним ответом: окно и ближайшее открытие магазина артефактов по каналам игрока (расчёт базы) и витрина.';

revoke all on function public.my_shop(text) from public, anon;
grant execute on function public.my_shop(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Статус магазина артефактов: окно и ближайшее открытие считает база
-- ---------------------------------------------------------------------------

create or replace function public.set_artifact_shop_window(
    p_channel_id bigint,
    p_minutes    integer default 0
)
returns timestamptz
language plpgsql
security definer
set search_path = public
as $$
declare
    v_minutes integer := least(240, greatest(0, coalesce(p_minutes, 0)));
    v_now     timestamptz := now();
    v_until   timestamptz;
begin
    if coalesce(auth.role(), '') <> 'service_role' then
        raise exception 'окно магазина меняет только бот или админка' using errcode = '42501';
    end if;

    v_until := case
        when v_minutes > 0 then v_now + (v_minutes * interval '1 minute')
        else v_now
    end;

    -- Ручное действие подавляет уже начавшиеся окна расписания; будущие
    -- окна (старт позже v_now) открываются как обычно.
    insert into shop_state (channel_id, artifact_open_until, schedule_ignored_before, updated_at)
    values (p_channel_id, v_until, v_now, v_now)
    on conflict (channel_id) do update
    set artifact_open_until     = excluded.artifact_open_until,
        schedule_ignored_before = excluded.schedule_ignored_before,
        updated_at              = excluded.updated_at;

    return v_until;
end $$;

comment on function public.set_artifact_shop_window(bigint, integer) is
    'Ручное окно магазина: открыть на N минут или закрыть (0); подавляет уже начавшиеся окна расписания.';

revoke all on function public.set_artifact_shop_window(bigint, integer) from public, anon, authenticated;
grant execute on function public.set_artifact_shop_window(bigint, integer) to service_role;

create or replace function public.artifact_shop_status(p_channel_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_now            timestamptz := now();
    v_manual_until   timestamptz;
    v_ignored_before timestamptz;
    v_open_until     timestamptz;
    v_next_open      timestamptz;
    v_entry          artifact_shop_schedule%rowtype;
    v_duration       interval;
    v_tz             text;
    v_local          timestamp;
    v_day            date;
    v_candidate      timestamptz;
    v_period_sec     double precision;
    v_first          timestamptz;
    v_steps          double precision;
    v_start          timestamptz;
    v_i              integer;
begin
    select s.artifact_open_until, s.schedule_ignored_before
      into v_manual_until, v_ignored_before
      from shop_state s
     where s.channel_id = p_channel_id;

    if v_manual_until is not null and v_manual_until > v_now then
        v_open_until := v_manual_until;
    end if;

    for v_entry in
        select *
          from artifact_shop_schedule e
         where e.enabled
           and (e.channel_id is null or e.channel_id = p_channel_id)
    loop
        v_duration := make_interval(mins => greatest(1, least(240, coalesce(v_entry.duration_minutes, 60))));

        if v_entry.mode = 'interval' then
            v_period_sec := greatest(0.1, coalesce(v_entry.every_hours, 6)) * 3600;
            v_first := v_entry.started_at
                     + make_interval(mins => greatest(0, coalesce(v_entry.start_delay_minutes, 0)));

            if v_now < v_first then
                if v_next_open is null or v_first < v_next_open then
                    v_next_open := v_first;
                end if;
            else
                v_steps := floor(extract(epoch from (v_now - v_first)) / v_period_sec);
                v_start := v_first + make_interval(secs => v_steps * v_period_sec);

                if v_now < v_start + v_duration
                   and (v_ignored_before is null or v_start > v_ignored_before) then
                    if v_open_until is null or v_start + v_duration > v_open_until then
                        v_open_until := v_start + v_duration;
                    end if;
                end if;

                -- Ближайшее открытие строго после сейчас.
                v_candidate := v_first + make_interval(secs => (v_steps + 1) * v_period_sec);
                if v_next_open is null or v_candidate < v_next_open then
                    v_next_open := v_candidate;
                end if;
            end if;
        else
            v_tz := coalesce(nullif(btrim(coalesce(v_entry.timezone, '')), ''), 'UTC');
            if v_entry.time_of_day is not null then
                v_local := v_now at time zone v_tz;

                -- Ближайшее будущее открытие: ищем по местным датам вперёд.
                for v_i in 0..8 loop
                    v_day := (v_local + make_interval(days => v_i))::date;
                    if (v_entry.days is null or extract(dow from v_day)::int = any(v_entry.days::int[])) then
                        v_candidate := (v_day + v_entry.time_of_day) at time zone v_tz;
                        if v_candidate > v_now and (v_next_open is null or v_candidate < v_next_open) then
                            v_next_open := v_candidate;
                        end if;
                    end if;
                end loop;

                -- Открытое сейчас окно: сегодня или вчера по местной дате.
                for v_i in -1..0 loop
                    v_day := (v_local + make_interval(days => v_i))::date;
                    if (v_entry.days is null or extract(dow from v_day)::int = any(v_entry.days::int[])) then
                        v_candidate := (v_day + v_entry.time_of_day) at time zone v_tz;
                        if v_candidate <= v_now and v_now < v_candidate + v_duration
                           and (v_ignored_before is null or v_candidate > v_ignored_before) then
                            if v_open_until is null or v_candidate + v_duration > v_open_until then
                                v_open_until := v_candidate + v_duration;
                            end if;
                        end if;
                    end if;
                end loop;
            end if;
        end if;
    end loop;

    if v_open_until is not null and v_open_until > v_now then
        return jsonb_build_object(
            'open', true,
            'open_until', v_open_until,
            'next_open_at', v_next_open
        );
    end if;

    return jsonb_build_object(
        'open', false,
        'open_until', null,
        'next_open_at', v_next_open
    );
end $$;

comment on function public.artifact_shop_status(bigint) is
    'Статус магазина артефактов канала: открыт ли сейчас, до какого времени и когда откроется снова.';

revoke all on function public.artifact_shop_status(bigint) from public, anon, authenticated;
grant execute on function public.artifact_shop_status(bigint) to service_role;

create or replace function public.artifact_shop_open(p_channel_id bigint)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
    select coalesce((artifact_shop_status(p_channel_id)->>'open')::boolean, false);
$$;

comment on function public.artifact_shop_open(bigint) is
    'Открыт ли магазин артефактов канала: ручное окно или окно расписания из artifact_shop_status.';

revoke all on function public.artifact_shop_open(bigint) from public, anon, authenticated;
grant execute on function public.artifact_shop_open(bigint) to service_role;

create or replace function public.buy_artifact(
    p_item_id    text,
    p_channel_id bigint,
    p_user_id    bigint default null,
    p_username   text default null,
    p_message_id text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_status jsonb;
begin
    if p_channel_id is null or p_item_id is null or btrim(p_item_id) = '' then
        return jsonb_build_object(
            'ok', false,
            'code', 'bad_request',
            'error', 'Нужны канал и артефакт.'
        );
    end if;

    v_status := artifact_shop_status(p_channel_id);
    if not coalesce((v_status->>'open')::boolean, false) then
        return jsonb_build_object(
            'ok', false,
            'code', 'shop_closed',
            'error', 'Магазин артефактов закрыт.',
            'nextOpenAt', v_status->'next_open_at'
        );
    end if;

    return buy_artifact_impl(p_item_id, p_channel_id, p_user_id, p_username, p_message_id);
end $$;

comment on function public.buy_artifact(text, bigint, bigint, text, text) is
    'Покупка артефакта при открытом магазине: окно из artifact_shop_status, затем buy_artifact_impl.';

revoke all on function public.buy_artifact(text, bigint, bigint, text, text) from public, anon;
grant execute on function public.buy_artifact(text, bigint, bigint, text, text) to authenticated, service_role;

-- Сохранение расписания из админ-панели: список записей заменяется целиком.
-- started_at (старт задержки интервала) сохраняется, если тайминги записи не менялись.
create or replace function public.admin_save_artifact_shop_schedule(p_entries jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_entry     jsonb;
    v_id        text;
    v_ids       text[] := '{}';
    v_enabled   boolean;
    v_mode      text;
    v_channel   bigint;
    v_time      time;
    v_days      smallint[];
    v_tz        text;
    v_hours     numeric;
    v_delay     integer;
    v_duration  integer;
    v_result    jsonb;
begin
    if coalesce(auth.role(), '') <> 'service_role' then
        raise exception 'расписание магазина меняет только service_role' using errcode = '42501';
    end if;
    if p_entries is null or jsonb_typeof(p_entries) <> 'array' then
        raise exception 'p_entries должен быть массивом' using errcode = '22023';
    end if;

    for v_entry in select value from jsonb_array_elements(p_entries) loop
        v_id := btrim(coalesce(v_entry->>'id', ''));
        if v_id = '' then
            raise exception 'у записи расписания нужен id' using errcode = '22023';
        end if;
        if v_id = any(v_ids) then
            raise exception 'id расписания повторяется: %', v_id using errcode = '23505';
        end if;
        v_ids := array_append(v_ids, v_id);
    end loop;

    delete from artifact_shop_schedule where not (id = any(v_ids));

    for v_entry in select value from jsonb_array_elements(p_entries) loop
        v_id := btrim(coalesce(v_entry->>'id', ''));
        v_enabled := coalesce((v_entry->>'enabled')::boolean, true);
        v_mode := coalesce(nullif(btrim(coalesce(v_entry->>'mode', '')), ''), 'daily');
        if v_mode not in ('daily', 'interval') then
            raise exception 'неизвестный режим расписания: %', v_mode using errcode = '22023';
        end if;

        v_channel := case
            when nullif(btrim(coalesce(v_entry->>'channel_id', '')), '') is null
              or btrim(v_entry->>'channel_id') = 'all' then null
            else btrim(v_entry->>'channel_id')::bigint
        end;
        v_duration := least(240, greatest(1, coalesce((v_entry->>'duration_minutes')::integer, 60)));

        if v_mode = 'interval' then
            v_hours := coalesce((v_entry->>'every_hours')::numeric, 6);
            if v_hours < 0.1 or v_hours > 168 then
                raise exception 'интервал расписания должен быть от 0.1 до 168 часов' using errcode = '22023';
            end if;
            v_delay := least(1440, greatest(0, coalesce((v_entry->>'start_delay_minutes')::integer, 0)));
            v_time := null;
            v_days := null;
            v_tz := null;
        else
            v_time := nullif(btrim(coalesce(v_entry->>'time', '')), '')::time;
            if v_time is null then
                raise exception 'для режима daily нужно время' using errcode = '22023';
            end if;
            if v_entry->'days' is null or jsonb_typeof(v_entry->'days') = 'null' then
                v_days := null;
            else
                v_days := array(select x::smallint from jsonb_array_elements_text(v_entry->'days') x);
                if exists (select 1 from unnest(v_days) d where d < 0 or d > 6) then
                    raise exception 'дни расписания должны быть числами 0–6' using errcode = '22023';
                end if;
            end if;
            v_tz := nullif(btrim(coalesce(v_entry->>'timezone', '')), '');
            if v_tz is not null and not exists (select 1 from pg_timezone_names where name = v_tz) then
                raise exception 'часовой пояс не найден: %', v_tz using errcode = '22023';
            end if;
            v_hours := null;
            v_delay := 0;
        end if;

        insert into artifact_shop_schedule (
            id, channel_id, enabled, mode, time_of_day, days, timezone,
            every_hours, start_delay_minutes, duration_minutes, started_at, updated_at
        )
        values (
            v_id, v_channel, v_enabled, v_mode, v_time, v_days, v_tz,
            v_hours, v_delay, v_duration, now(), now()
        )
        on conflict (id) do update set
            channel_id          = excluded.channel_id,
            enabled             = excluded.enabled,
            mode                = excluded.mode,
            time_of_day         = excluded.time_of_day,
            days                = excluded.days,
            timezone            = excluded.timezone,
            every_hours         = excluded.every_hours,
            start_delay_minutes = excluded.start_delay_minutes,
            duration_minutes    = excluded.duration_minutes,
            started_at          = case
                when artifact_shop_schedule.mode is distinct from excluded.mode
                  or artifact_shop_schedule.time_of_day is distinct from excluded.time_of_day
                  or artifact_shop_schedule.days is distinct from excluded.days
                  or artifact_shop_schedule.timezone is distinct from excluded.timezone
                  or artifact_shop_schedule.every_hours is distinct from excluded.every_hours
                  or artifact_shop_schedule.start_delay_minutes is distinct from excluded.start_delay_minutes
                  or artifact_shop_schedule.channel_id is distinct from excluded.channel_id
                  or (artifact_shop_schedule.enabled is false and excluded.enabled is true)
                then now()
                else artifact_shop_schedule.started_at
            end,
            updated_at = now();
    end loop;

    select coalesce(jsonb_agg(to_jsonb(s) order by s.id), '[]'::jsonb)
      into v_result
      from artifact_shop_schedule s;
    return v_result;
end $$;

comment on function public.admin_save_artifact_shop_schedule(jsonb) is
    'Полная замена расписания магазина артефактов из админ-панели; started_at интервала сбрасывается при смене таймингов.';

revoke all on function public.admin_save_artifact_shop_schedule(jsonb) from public, anon, authenticated;
grant execute on function public.admin_save_artifact_shop_schedule(jsonb) to service_role;
