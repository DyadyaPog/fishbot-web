-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('73_aquarium.sql');

-- ============================================================================
-- Шаг 73: аквариум канала.
--
-- Рыба из аквариума не лежит в инвентаре: строка переезжает из inventory в
-- aquarium и обратно. Это одна транзакция в RPC: иначе рыбу можно было бы
-- продать (!sell) между чтением и записью и получить дубль.
--
-- Аквариум отдельный на канал и игрока (channel_id, user_id), как и инвентарь.
-- Предел — 10 рыб на аквариум; рыбы могут повторяться, любые по редкости.
-- Каждая рыба — своя строка со своими параметрами (вес, цена, дата улова),
-- поэтому quantity нет: одна строка — всегда одна рыба.
-- `id` — порядок добавления (последняя добавленная — max(id)), `created_at`
-- — время улова: при возврате в инвентарь рыба сохраняет свою дату.
-- Тип поведения рыбы (fish_type) хранится внутри meta и переносится вместе
-- со строкой; отдельной колонки для него больше нет.
--
-- Запускать в Supabase → SQL Editor после 72_command_bundles.sql.
-- Перед запуском один раз выполните 00_schema_migrations.sql: он добавит файл
-- в migration_order. Скрипт идемпотентен.
-- ============================================================================

create table if not exists public.aquarium (
    -- Порядок добавления: «последняя добавленная» — строка с max(id).
    id              bigint          generated always as identity primary key,
    channel_id      bigint          not null,
    user_id         bigint          not null,
    item_id         text            not null references public.items (id),
    -- В аквариум попадает только рыба; сокровища, снаряжение и артефакты
    -- остаются в инвентаре (отбор по item_type в aquarium_add).
    item_type       public.item_kind not null,
    -- Всё, что было в инвентаре: вес, цена, редкость, название, прочность,
    -- а также fish_type — тип поведения рыбы в аквариуме.
    meta            jsonb           not null default '{}'::jsonb,
    -- id сообщения Twitch, которым поймана рыба: по нему рыбы различаются.
    origin_event_id text,
    -- Время улова: при возврате в инвентарь дата сохраняется.
    created_at      timestamptz     not null default now(),
    constraint aquarium_player_fk
        foreign key (channel_id, user_id)
        references public.players (channel_id, user_id)
        on delete cascade
);

comment on table public.aquarium is
    'Рыбы в аквариуме канала: строка переезжает сюда из inventory и обратно; предел — 10 рыб.';
comment on column public.aquarium.created_at is
    'Время улова: при возврате в инвентарь сохраняется, порядок добавления задаёт id.';

-- Аквариум игрока: список и подсчёт предела идут по этому индексу.
create index if not exists idx_aquarium_player
    on public.aquarium (channel_id, user_id, id);

-- ---------------------------------------------------------------------------
-- RLS: кабинет пока только читает свой аквариум, пишет только бот.
-- ---------------------------------------------------------------------------

alter table public.aquarium enable row level security;

drop policy if exists "aquarium: свой" on public.aquarium;
create policy "aquarium: свой" on public.aquarium
    for select to authenticated
    using (exists (
        select 1 from public.accounts a
        where a.auth_id = (select auth.uid()) and a.user_id = aquarium.user_id
    ));

revoke all on public.aquarium from anon, authenticated;
grant select on public.aquarium to authenticated;
grant all on public.aquarium to service_role;

-- ---------------------------------------------------------------------------
-- aquarium_add(): рыба из инвентаря в аквариум.
-- ---------------------------------------------------------------------------

create or replace function public.aquarium_add(
    p_channel_id bigint,
    p_user_id    bigint,
    p_name       text    default null,
    p_limit      integer default 10
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_limit   integer := least(100, greatest(1, coalesce(p_limit, 10)));
    v_name    text := nullif(btrim(coalesce(p_name, '')), '');
    v_row     inventory%rowtype;
    v_display text;
    v_count   integer;
    v_id      bigint;
begin
    if coalesce(auth.role(), '') <> 'service_role' then
        raise exception 'aquarium_add доступна только боту' using errcode = '42501';
    end if;

    if p_channel_id is null or p_user_id is null then
        return jsonb_build_object('ok', false, 'code', 'bad_request');
    end if;

    /* Сначала начисляем производство по старому составу. */
    perform public.aquarium_aq_tick(p_channel_id, p_user_id);

    -- «Последняя пойманная» — свежая по времени улова. По названию — имя
    -- из meta, иначе из справочника items, иначе item_id; сравнение без
    -- учёта регистра, поэтому «Окунь» и «окунь» — одна рыба.
    select i.* into v_row
      from inventory i
      left join items it on it.id = i.item_id
     where i.channel_id = p_channel_id
       and i.user_id = p_user_id
       and i.item_type = 'fish'
       and (v_name is null
            or lower(coalesce(i.meta->>'name', it.name, i.item_id)) = lower(v_name)
            or i.item_id = v_name)
     order by i.created_at desc, i.id desc
     limit 1
     for update of i;

    -- Пусто: рыбы нет (сокровища и снаряжение отсекает item_type = 'fish'
    -- в выборке выше — в аквариум они не попадают).
    if not found then
        return jsonb_build_object('ok', false, 'code', 'not_found', 'name', v_name);
    end if;

    -- Блокировка игрока: два одновременных «добавить» иначе оба увидели бы
    -- 9 рыб и положили одиннадцатую.
    perform 1 from players
     where channel_id = p_channel_id and user_id = p_user_id
     for update;

    select count(*) into v_count
      from aquarium
     where channel_id = p_channel_id
       and user_id = p_user_id;

    if v_count >= v_limit then
        return jsonb_build_object(
            'ok', false, 'code', 'limit', 'limit', v_limit, 'count', v_count
        );
    end if;

    select it.name into v_display
      from items it
     where it.id = v_row.item_id;
    v_display := coalesce(
        nullif(v_row.meta->>'name', ''), v_display, v_row.item_id
    );

    -- Одна рыба — одна строка: quantity в аквариуме нет, параметры рыбы
    -- (вес, цена, дата улова) и так у каждой строки свои.
    insert into aquarium (
        channel_id, user_id, item_id, item_type,
        meta, origin_event_id, created_at
    )
    values (
        p_channel_id, p_user_id, v_row.item_id, v_row.item_type,
        v_row.meta, v_row.origin_event_id, v_row.created_at
    )
    returning id into v_id;

    delete from inventory where id = v_row.id;

    return jsonb_build_object(
        'ok',          true,
        'aquarium_id', v_id,
        'name',        v_display,
        'item_id',     v_row.item_id,
        'count',       v_count + 1,
        'limit',       v_limit
    );
end $$;

comment on function public.aquarium_add(bigint, bigint, text, integer) is
    'Переносит рыбу из инвентаря в аквариум одной транзакцией (последнюю пойманную или по названию), предел — p_limit.';

revoke all on function public.aquarium_add(bigint, bigint, text, integer) from public, anon, authenticated;
grant execute on function public.aquarium_add(bigint, bigint, text, integer) to service_role;

-- ---------------------------------------------------------------------------
-- aquarium_remove(): рыба из аквариума обратно в инвентарь.
-- ---------------------------------------------------------------------------

create or replace function public.aquarium_remove(
    p_channel_id bigint,
    p_user_id    bigint,
    p_name       text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_name    text := nullif(btrim(coalesce(p_name, '')), '');
    v_row     aquarium%rowtype;
    v_display text;
    v_id      bigint;
    v_count   integer;
begin
    if coalesce(auth.role(), '') <> 'service_role' then
        raise exception 'aquarium_remove доступна только боту' using errcode = '42501';
    end if;

    if p_channel_id is null or p_user_id is null then
        return jsonb_build_object('ok', false, 'code', 'bad_request');
    end if;

    /* Сначала начисляем производство по старому составу. */
    perform public.aquarium_aq_tick(p_channel_id, p_user_id);

    -- Без названия — последняя добавленная (max(id)); с названием — свежая
    -- среди рыб с этим именем.
    select a.* into v_row
      from aquarium a
      left join items it on it.id = a.item_id
     where a.channel_id = p_channel_id
       and a.user_id = p_user_id
       and (v_name is null
            or lower(coalesce(a.meta->>'name', it.name, a.item_id)) = lower(v_name)
            or a.item_id = v_name)
     order by a.id desc
     limit 1
     for update of a;

    if not found then
        return jsonb_build_object('ok', false, 'code', 'not_found', 'name', v_name);
    end if;

    select it.name into v_display
      from items it
     where it.id = v_row.item_id;
    v_display := coalesce(
        nullif(v_row.meta->>'name', ''), v_display, v_row.item_id
    );

    -- Лимит инвентаря — мягкое правило бота, поэтому возврат своей рыбы здесь
    -- не блокируется: иначе рыба застряла бы в аквариуме при полной инвентаре.
    -- В инвентаре та же рыба — одна строка, поэтому quantity = 1.
    insert into inventory (
        channel_id, user_id, item_id, item_type, quantity,
        meta, origin_event_id, is_equipped, created_at
    )
    values (
        p_channel_id, p_user_id, v_row.item_id, v_row.item_type, 1,
        v_row.meta, v_row.origin_event_id, false,
        v_row.created_at
    )
    returning id into v_id;

    delete from aquarium where id = v_row.id;

    select count(*) into v_count
      from aquarium
     where channel_id = p_channel_id
       and user_id = p_user_id;

    return jsonb_build_object(
        'ok',           true,
        'name',         v_display,
        'item_id',      v_row.item_id,
        'inventory_id', v_id,
        'count',        v_count
    );
end $$;

comment on function public.aquarium_remove(bigint, bigint, text) is
    'Возвращает рыбу из аквариума в инвентарь одной транзакцией (последнюю добавленную или по названию), дата улова сохраняется.';

revoke all on function public.aquarium_remove(bigint, bigint, text) from public, anon, authenticated;
grant execute on function public.aquarium_remove(bigint, bigint, text) to service_role;

-- ---------------------------------------------------------------------------
-- aquarium_list(): аквариум игрока по порядку добавления.
-- ---------------------------------------------------------------------------

create or replace function public.aquarium_list(
    p_channel_id bigint,
    p_user_id    bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_rows jsonb;
begin
    if coalesce(auth.role(), '') <> 'service_role' then
        raise exception 'aquarium_list доступна только боту' using errcode = '42501';
    end if;

    if p_channel_id is null or p_user_id is null then
        return '[]'::jsonb;
    end if;

    select coalesce(jsonb_agg(jsonb_build_object(
               'id',              a.id,
               'item_id',         a.item_id,
               'item_type',       a.item_type,
               'meta',            a.meta,
               'origin_event_id', a.origin_event_id,
               'created_at',      a.created_at,
               'name',            coalesce(
                                      nullif(a.meta->>'name', ''),
                                      it.name,
                                      a.item_id
                                  )
           ) order by a.id), '[]'::jsonb)
      into v_rows
      from aquarium a
      left join items it on it.id = a.item_id
     where a.channel_id = p_channel_id
       and a.user_id = p_user_id;

    return v_rows;
end $$;

comment on function public.aquarium_list(bigint, bigint) is
    'Рыбы в аквариуме канала по порядку добавления: id, предмет, мета, дата улова и название.';

revoke all on function public.aquarium_list(bigint, bigint) from public, anon, authenticated;
grant execute on function public.aquarium_list(bigint, bigint) to service_role;

-- ============================================================================
-- Шаг 74 (объединён): аквариум из кабинета.
-- RPC aquarium_add_item / aquarium_remove_item для вошедшего игрока.
-- ============================================================================
--
-- Шаг 73 разрешил кабинету только читать aquarium: перенос делал бот под
-- service_role. Теперь рыбу можно перетащить в аквариум прямо в кабинете,
-- поэтому нужны две RPC, доступные вошедшему игроку. Владельца берём из
-- accounts по auth.uid(), а не из аргументов: чужую инвентарь или аквариум
-- подставить нельзя.
--
-- Обе функции двигают одну рыбу за вызов (в инвентаре quantity может быть > 1),
-- сохраняют meta/origin_event_id/created_at и работают в одной транзакции.
-- ============================================================================

create or replace function public.aquarium_add_item(
    p_channel_id   bigint,
    p_inventory_id bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user      bigint;
    v_row       inventory%rowtype;
    v_limit     integer := 10;
    v_count     integer;
    v_aquarium  bigint;
    v_display   text;
begin
    if auth.uid() is null then
        raise exception 'нужен вход через Twitch' using errcode = '42501';
    end if;

    select a.user_id into v_user
      from accounts a
     where a.auth_id = auth.uid();

    if v_user is null then
        raise exception 'профиль не найден' using errcode = '42501';
    end if;

    /* Сначала начисляем производство по старому составу. */
    perform public.aquarium_aq_tick(p_channel_id, v_user);

    select i.* into v_row
      from inventory i
     where i.id = p_inventory_id
       and i.channel_id = p_channel_id
       and i.user_id = v_user
       and i.item_type = 'fish'
     for update of i;

    if not found then
        return jsonb_build_object('ok', false, 'code', 'not_found');
    end if;

    perform 1 from players
     where channel_id = p_channel_id and user_id = v_user
     for update;

    select count(*) into v_count
      from aquarium
     where channel_id = p_channel_id
       and user_id = v_user;

    if v_count >= v_limit then
        return jsonb_build_object(
            'ok', false, 'code', 'limit', 'limit', v_limit, 'count', v_count
        );
    end if;

    insert into aquarium (
        channel_id, user_id, item_id, item_type,
        meta, origin_event_id, created_at
    )
    values (
        p_channel_id, v_user, v_row.item_id, v_row.item_type,
        v_row.meta, v_row.origin_event_id, v_row.created_at
    )
    returning id into v_aquarium;

    /* Одна строка инвентаря может хранить несколько одинаковых рыб: забираем одну. */
    if v_row.quantity > 1 then
        update inventory
           set quantity = quantity - 1,
               updated_at = now()
         where id = v_row.id;
    else
        delete from inventory where id = v_row.id;
    end if;

    select coalesce(nullif(v_row.meta->>'name', ''), it.name, v_row.item_id)
      into v_display
      from items it
     where it.id = v_row.item_id;

    return jsonb_build_object(
        'ok',          true,
        'aquarium_id', v_aquarium,
        'name',        coalesce(v_display, v_row.item_id),
        'item_id',     v_row.item_id,
        'count',       v_count + 1,
        'limit',       v_limit
    );
end $$;

comment on function public.aquarium_add_item(bigint, bigint) is
    'Кабинет: переносит одну рыбу из своей инвентаря в аквариум (предел 10).';

revoke all on function public.aquarium_add_item(bigint, bigint) from public, anon;
grant execute on function public.aquarium_add_item(bigint, bigint) to authenticated;

-- ---------------------------------------------------------------------------

create or replace function public.aquarium_remove_item(
    p_channel_id  bigint,
    p_aquarium_id bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user      bigint;
    v_row       aquarium%rowtype;
    v_player    players%rowtype;
    v_inventory bigint;
    v_count     integer;
    v_level     integer;
    v_limit     integer;
    v_slots     integer;
    v_display   text;
begin
    if auth.uid() is null then
        raise exception 'нужен вход через Twitch' using errcode = '42501';
    end if;

    select a.user_id into v_user
      from accounts a
     where a.auth_id = auth.uid();

    if v_user is null then
        raise exception 'профиль не найден' using errcode = '42501';
    end if;

    /* Сначала начисляем производство по старому составу. */
    perform public.aquarium_aq_tick(p_channel_id, v_user);

    select a.* into v_row
      from aquarium a
     where a.id = p_aquarium_id
       and a.channel_id = p_channel_id
       and a.user_id = v_user
     for update of a;

    if not found then
        return jsonb_build_object('ok', false, 'code', 'not_found');
    end if;

    /* Лимит инвентаря зависит от уровня игрока, как в магазине. */
    select p.* into v_player
      from players p
     where p.channel_id = p_channel_id
       and p.user_id = v_user;

    if not found then
        v_level := 1;
    else
        v_level := level_from_xp(v_player.xp);
    end if;

    v_limit := 10 + least(10, greatest(0, v_level / 5));

    select count(*) into v_slots
      from inventory i
     where i.channel_id = p_channel_id
       and i.user_id = v_user
       and i.item_type <> 'artifact';

    if v_slots + 1 > v_limit then
        return jsonb_build_object(
            'ok', false, 'code', 'no_space',
            'limit', v_limit, 'count', v_slots
        );
    end if;

    insert into inventory (
        channel_id, user_id, item_id, item_type, quantity,
        meta, origin_event_id, is_equipped, created_at
    )
    values (
        p_channel_id, v_user, v_row.item_id, v_row.item_type, 1,
        v_row.meta, v_row.origin_event_id, false, v_row.created_at
    )
    returning id into v_inventory;

    delete from aquarium where id = v_row.id;

    select count(*) into v_count
      from aquarium
     where channel_id = p_channel_id
       and user_id = v_user;

    select coalesce(nullif(v_row.meta->>'name', ''), it.name, v_row.item_id)
      into v_display
      from items it
     where it.id = v_row.item_id;

    return jsonb_build_object(
        'ok',           true,
        'name',         coalesce(v_display, v_row.item_id),
        'item_id',      v_row.item_id,
        'inventory_id', v_inventory,
        'count',        v_count
    );
end $$;

comment on function public.aquarium_remove_item(bigint, bigint) is
    'Кабинет: возвращает одну свою рыбу из аквариума в инвентарь.';

revoke all on function public.aquarium_remove_item(bigint, bigint) from public, anon;
grant execute on function public.aquarium_remove_item(bigint, bigint) to authenticated;

-- Отметка в учёте миграций: повторный запуск этого файла будет остановлен.
select register_migration('73_aquarium.sql');
