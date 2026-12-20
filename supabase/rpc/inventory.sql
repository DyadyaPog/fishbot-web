-- Инвентарь кабинета: один вызов my_inventory(p_channel_id).
--
-- Возвращает JSON-массив строк инвентаря игрока с готовыми данными карточки:
--   id, item_id, kind (сырой item_kind), name, rarity, description,
--   quantity, is_equipped, created_at, expires_at,
--   uses, max_uses (из meta),
--   sell_price (как sell_item; у тайной рыбы null), sell_locked,
--   is_unique, unique, artifact_type, effects, cursed,
--   weight, min_weight, max_weight, fish_type, meals,
--   type_modifiers, rarity_modifiers.
--
-- Права: только владелец канала (auth.uid()). items читается под правами
-- владельца функции, поэтому кабинету не нужны items_public и
-- inventory_sell_prices для инвентаря.
-- Порядок строк: item_type, id.

create or replace function public.my_inventory(p_channel_id bigint)
returns jsonb
language plpgsql
security definer
stable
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

    return coalesce((
        select jsonb_agg(
                   jsonb_build_object(
                       'id',                 i.id,
                       'item_id',            i.item_id,
                       'kind',               i.item_type,
                       'name',               it.name,
                       'rarity',             it.rarity,
                       'description',        coalesce(it.description, ''),
                       'quantity',           i.quantity,
                       'is_equipped',        i.is_equipped,
                       'created_at',         i.created_at,
                       'expires_at',         i.expires_at,
                       'uses',               i.meta->'uses',
                       'max_uses',           i.meta->'max_uses',
                       'sell_price',         case
                                                 when it.rarity = 'hidden' then null
                                                 else sell_price_of(i.item_id, i.item_type, i.meta, i.quantity, i.created_at)
                                             end,
                       'sell_locked',        coalesce((i.meta->>'sell_locked')::boolean, false),
                       'is_unique',          it.is_unique,
                       'unique',             coalesce((i.meta->>'unique')::boolean, false),
                       'artifact_type',      i.meta->>'type',
                       'effects',            case
                                                 when jsonb_typeof(i.meta->'effects') = 'array' then i.meta->'effects'
                                                 else '[]'::jsonb
                                             end,
                       'cursed',             coalesce((i.meta->>'cursed')::boolean, false),
                       'weight',             i.meta->'weight',
                       'min_weight',         coalesce((i.meta->>'minWeight')::numeric, it.min_weight, 0),
                       'max_weight',         coalesce((i.meta->>'maxWeight')::numeric, it.max_weight, 0),
                       'fish_type',          coalesce(nullif(i.meta->>'fish_type', ''), nullif(i.meta->>'fishType', ''), it.fish_type),
                       'meals',              coalesce((i.meta->'aq'->>'meals')::integer, 0),
                       'type_modifiers',     it.type_modifiers,
                       'rarity_modifiers',   it.rarity_modifiers,
                       'usable',             coalesce((select jsonb_array_length(cb.buffs) > 0 from consumable_buffs cb where cb.item_id = i.item_id and jsonb_typeof(cb.buffs) = 'array'), false)
                   )
                   order by i.item_type, i.id
               )
          from inventory i
          join items it on it.id = i.item_id
         where i.channel_id = p_channel_id
           and i.user_id = v_user
    ), '[]'::jsonb);
end $$;

comment on function public.my_inventory(bigint) is
    'Инвентарь игрока на канале одним ответом: данные предмета, цена продажи, замок и параметры экземпляра; только владельцу канала.';

revoke all on function public.my_inventory(bigint) from public, anon;
grant execute on function public.my_inventory(bigint) to authenticated;
