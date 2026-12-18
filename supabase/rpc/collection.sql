-- Коллекция кабинета: рыба и сокровища одним вызовом.
--
-- my_collection(p_channel_id, p_kind) возвращает JSON:
--   { "fish":     { "caught": [...], "total": N, "rarity_totals": {...} },
--     "treasure": { "caught": [...], "total": N, "rarity_totals": {...} } }
-- p_kind = 'fish' | 'treasure' возвращает только одну секцию, null — обе.
--
-- Источник — player_catch_history: она хранит счётчики, а сырой журнал
-- catches чистится по сроку хранения. items_public больше не содержит рыб
-- (шаг 90), поэтому имя, редкость, картинка и описание приходят отсюда.
-- В caught попадают только пойманные виды игрока; закрытые виды видны
-- только числами в total и rarity_totals. Функция работает под правами
-- владельца (security definer), проверяет auth.uid() и что канал
-- принадлежит игроку.

-- Старые рыбные RPC коллекции заменены одной my_collection (шаг 95).
drop function if exists public.my_caught_fish_stats(bigint);
drop function if exists public.fish_species_total();
drop function if exists public.fish_species_rarity_totals();
drop function if exists public.my_caught_fish_ids(bigint);

create or replace function public.my_collection(p_channel_id bigint, p_kind text default null)
returns jsonb
language plpgsql
security definer
stable
set search_path = public
as $$
declare
    v_user    bigint;
    v_kind    text := lower(nullif(btrim(coalesce(p_kind, '')), ''));
    v_kinds   text[] := array['fish', 'treasure'];
    v_one     text;
    v_result  jsonb := '{}'::jsonb;
    v_section jsonb;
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

    if v_kind is not null and v_kind <> all (v_kinds) then
        raise exception 'неизвестный вид коллекции: %', p_kind using errcode = '22023';
    end if;

    -- Канал должен принадлежать этому игроку.
    if not exists (
        select 1 from players p
         where p.channel_id = p_channel_id
           and p.user_id = v_user
    ) then
        raise exception 'канал не принадлежит игроку' using errcode = '42501';
    end if;

    foreach v_one in array v_kinds loop
        continue when v_kind is not null and v_one <> v_kind;

        select jsonb_build_object(
            'caught', coalesce((
                select jsonb_agg(
                           jsonb_build_object(
                               'item_id',     c.item_id,
                               'catches',     c.catches,
                               'name',        c.name,
                               'rarity',      c.rarity,
                               'min_price',   c.min_price,
                               'max_price',   c.max_price,
                               'min_weight',  c.min_weight,
                               'max_weight',  c.max_weight,
                               'fish_type',   c.fish_type,
                               'image_path',  c.image_path,
                               'sprite_path', c.sprite_path,
                               'description', c.description
                           )
                           order by c.catches desc, c.name
                       )
                  from (
                      select h.item_id,
                             sum(h.catches)::bigint as catches,
                             i.name,
                             i.rarity,
                             i.price,
                             coalesce(i.min_price, i.price) as min_price,
                             coalesce(i.max_price, i.price) as max_price,
                             i.min_weight,
                             i.max_weight,
                             i.fish_type,
                             i.image_path,
                             i.sprite_path,
                             i.description
                        from player_catch_history h
                        join items i on i.id = h.item_id
                       where h.channel_id = p_channel_id
                         and h.user_id = v_user
                         and h.kind = v_one
                         and i.kind::text = v_one
                       group by i.id, h.item_id, i.name, i.rarity, i.price,
                                i.min_price, i.max_price,
                                i.min_weight, i.max_weight, i.fish_type,
                                i.image_path, i.sprite_path, i.description
                  ) c
            ), '[]'::jsonb),
            -- Общее число видов: нужно для закрытых карточек. Без имён,
            -- редкости и картинок — раскрыть по нему нечего.
            'total', (
                select count(*)::integer from items where kind::text = v_one
            ),
            -- Число видов по редкостям: только счётчики для группировки.
            'rarity_totals', coalesce((
                select jsonb_object_agg(r.rarity, r.species_count)
                  from (
                      select rarity::text as rarity, count(*)::integer as species_count
                        from items
                       where kind::text = v_one
                       group by rarity
                  ) r
            ), '{}'::jsonb)
        ) into v_section;

        v_result := v_result || jsonb_build_object(v_one, v_section);
    end loop;

    return v_result;
end $$;

comment on function public.my_collection(bigint, text) is
    'Коллекция игрока на канале: пойманные виды, число видов и разбивка по редкостям для рыбы и сокровищ; p_kind — необязательный фильтр fish/treasure.';

revoke all on function public.my_collection(bigint, text) from public, anon;
grant execute on function public.my_collection(bigint, text) to authenticated;
