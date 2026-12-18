-- Магазин кабинета: витрина и окно магазина артефактов.
--
-- shop_items(p_rarity) — каталог снаряжения и артефактов по редкости
-- (перенесено из шага 28 сюда, чтобы тело функции можно было править без
-- нового номера миграции).
--
-- my_shop(p_rarity) — один ответ для вкладки «Магазин»:
--   shop_state — окно магазина по всем каналам игрока:
--                [{ channel_id, artifact_open_until }];
--   items      — витрина с готовыми полями карточки: весь каталог при
--                p_rarity = null или только выбранная редкость.

create or replace function public.shop_items(p_rarity text default null)
returns table (
    item_id          text,
    name             text,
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
    where i.kind in ('rod', 'line', 'hook', 'bait', 'artifact')
      and (p_rarity is null or i.rarity = lower(p_rarity))
    order by
        case i.kind
            when 'rod' then 1
            when 'line' then 2
            when 'hook' then 3
            when 'bait' then 4
            when 'artifact' then 5
            else 6
        end,
        i.price,
        i.id;
$$;

comment on function public.shop_items(text) is
    'Витрина магазина по редкости: снаряжение и артефакты с ценой, уровнем, типом артефакта, возможными статами и модификаторами снаряжения.';

revoke all on function public.shop_items(text) from public;
grant execute on function public.shop_items(text) to anon, authenticated, service_role;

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
          item_id, name, rarity, price, level_required, kind,
          artifact_type, effects, curse_effects, curse_chance,
          type_modifiers, rarity_modifiers, ord
      );

    return jsonb_build_object(
        'shop_state', coalesce((
            select jsonb_agg(
                       jsonb_build_object(
                           'channel_id',          s.channel_id,
                           'artifact_open_until', s.artifact_open_until
                       )
                       order by s.channel_id
                   )
              from shop_state s
              join players p on p.channel_id = s.channel_id
                            and p.user_id = v_user
        ), '[]'::jsonb),
        'items', v_items
    );
end $$;

comment on function public.my_shop(text) is
    'Магазин кабинета одним ответом: окно магазина артефактов по каналам игрока и витрина (весь каталог при p_rarity = null или выбранная редкость).';

revoke all on function public.my_shop(text) from public, anon;
grant execute on function public.my_shop(text) to authenticated;
