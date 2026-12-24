-- Всё состояние канала для кабинета: один вызов my_channel(p_channel_id).
--
-- Заменяет отдельные запросы вкладок профиля, коллекции, аквариума и инвентаря.
-- Возвращает JSON:
--   inventory       — то же, что my_inventory(p_channel_id)
--   collection      — то же, что my_collection(p_channel_id): секции fish и treasure
--   catches         — последние 10 уловов: name, rarity, description, price, caught_at
--   chances         — снимок шансов бота или null: types, rarities_if_fish, updated_at
--   buffs           — активные баффы: buff_name, effects, ends_at
--   aquarium        — рыбы аквариума с готовыми полями для карточки и сцены
--   aquarium_state  — состояние аквариума с начислением производства и пределом (limit)
--
-- Права: только владелец канала (auth.uid()). Функция не stable: обновление
-- аквариума (aquarium_cabinet_status) начисляет производство.

-- ---------------------------------------------------------------------------
-- Строки рейтинга для вьюхи channel_ranking (security_invoker). Сама вьюха
-- прав не имеет, поэтому проверка доступа здесь: только каналы, где у
-- auth.uid() есть игрок. security definer нужен, чтобы RLS на players не
-- скрывал соперников.
-- ---------------------------------------------------------------------------
create or replace function public.channel_ranking_rows()
returns table (
    channel_id  bigint,
    username    text,
    balance     integer,
    xp          integer,
    level       integer,
    fish_caught integer,
    place       bigint
)
language sql
stable
security definer
set search_path = public
as $$
    select
        p.channel_id,
        p.username,
        p.balance,
        p.xp,
        level_from_xp(p.xp) as level,
        p.fish_caught,
        rank() over (partition by p.channel_id order by p.balance desc) as place
    from public.players p
    where exists (
        select 1
        from public.players me
        join public.accounts a on a.user_id = me.user_id
        where me.channel_id = p.channel_id
          and a.auth_id = (select auth.uid())
    );
$$;

comment on function public.channel_ranking_rows() is
    'Рейтинг каналов по балансу без Twitch ID; строки только по каналам, где у auth.uid() есть игрок.';

revoke all on function public.channel_ranking_rows() from public, anon, authenticated;
grant execute on function public.channel_ranking_rows() to authenticated;

-- ---------------------------------------------------------------------------
-- Строки аквариума для карточки и сцены. Внутренняя функция: её вызывают
-- my_channel и RPC действий аквариума, которые сами проверяют владельца.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_cabinet_rows(
    p_channel_id bigint,
    p_user_id    bigint
)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
    select coalesce(
        jsonb_agg(
            jsonb_build_object(
                'id',         a.id::text,
                'itemId',     a.item_id,
                'name',       coalesce(nullif(a.meta->>'name', ''), it.name),
                'rarity',     coalesce(nullif(a.meta->>'rarity', ''), it.rarity),
                'weight',     coalesce((a.meta->>'weight')::numeric, 0),
                'minWeight',  coalesce((a.meta->>'minWeight')::numeric, it.min_weight, 0),
                'maxWeight',  coalesce((a.meta->>'maxWeight')::numeric, it.max_weight, 0),
                'price',      coalesce((a.meta->>'price')::numeric, 0),
                'unique',     coalesce((a.meta->>'unique')::boolean, false) or coalesce(it.is_unique, false),
                'fishType',   coalesce(nullif(a.meta->>'fish_type', ''), nullif(a.meta->>'fishType', ''), it.fish_type),
                'spritePath', it.sprite_path,
                'aq',         jsonb_build_object(
                                  'meals', coalesce((a.meta->'aq'->>'meals')::integer, 0)
                              ),
                'caughtAt',   a.created_at,
                'addedAt',    a.added_at,
                'locked',     a.added_at is not null
                                  and a.added_at + (coalesce(public.aquarium_aq_lock_hours(ast.upgrades), 12) * interval '1 hour') > now()
            )
            order by a.id
        ), '[]'::jsonb
    )
    from aquarium a
    join items it on it.id = a.item_id
    left join aquarium_state ast on ast.channel_id = a.channel_id and ast.user_id = a.user_id
    where a.channel_id = p_channel_id
      and a.user_id = p_user_id;
$$;

comment on function public.aquarium_cabinet_rows(bigint, bigint) is
    'Строки аквариума игрока с готовыми полями для кабинета; внутренняя функция.';

revoke all on function public.aquarium_cabinet_rows(bigint, bigint) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Готовое состояние аквариума для ответа RPC действий: строки и состояние
-- без повторного начисления (действие уже вызвало aquarium_aq_tick).
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_cabinet_bundle(
    p_channel_id bigint,
    p_user_id    bigint
)
returns jsonb
language sql
security definer
set search_path = public
as $$
    select jsonb_build_object(
        'aquarium',       public.aquarium_cabinet_rows(p_channel_id, p_user_id),
        'aquarium_state', public.aquarium_aq_json(p_channel_id, p_user_id)
    );
$$;

comment on function public.aquarium_cabinet_bundle(bigint, bigint) is
    'Готовое состояние аквариума (строки и aquarium_state) для ответа RPC действий; внутренняя функция.';

revoke all on function public.aquarium_cabinet_bundle(bigint, bigint) from public, anon, authenticated;

-- ---------------------------------------------------------------------------

create or replace function public.my_channel(p_channel_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user bigint;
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

    if not exists (
        select 1 from players p
         where p.channel_id = p_channel_id
           and p.user_id = v_user
    ) then
        raise exception 'канал не принадлежит игроку' using errcode = '42501';
    end if;

    return jsonb_build_object(
        'inventory', public.my_inventory(p_channel_id),
        'collection', public.my_collection(p_channel_id),

        'catches', coalesce((
            select jsonb_agg(
                       jsonb_build_object(
                           'name',        it.name,
                           'rarity',      it.rarity,
                           'description', it.description,
                           'price',       c.price,
                           'caught_at',   c.caught_at
                       )
                       order by c.caught_at desc
                   )
              from (
                  select item_id, price, caught_at
                    from catches
                   where channel_id = p_channel_id
                     and user_id = v_user
                   order by caught_at desc
                   limit 10
              ) c
              join items it on it.id = c.item_id
        ), '[]'::jsonb),

        'chances', (
            select jsonb_build_object(
                       'types',           pc.types,
                       'rarities_if_fish', pc.rarities_if_fish,
                       'updated_at',      pc.updated_at
                   )
              from player_chances pc
             where pc.channel_id = p_channel_id
               and pc.user_id = v_user
        ),

        'buffs', coalesce((
            select jsonb_agg(
                       jsonb_build_object(
                           'buff_name',   b.buff_name,
                           'effects',     b.effects,
                           'ends_at',     b.ends_at
                       )
                       order by b.stack_group
                   )
              from player_buffs b
             where b.channel_id = p_channel_id
               and b.user_id = v_user
               and b.ends_at > now()
        ), '[]'::jsonb),

        'aquarium', public.aquarium_cabinet_rows(p_channel_id, v_user),
        'aquarium_state', public.aquarium_cabinet_status(p_channel_id)
    );
end $$;

comment on function public.my_channel(bigint) is
    'Состояние канала для кабинета одним ответом: инвентарь, коллекция, уловы, шансы, баффы и аквариум; только владельцу канала.';

revoke all on function public.my_channel(bigint) from public, anon;
grant execute on function public.my_channel(bigint) to authenticated;
