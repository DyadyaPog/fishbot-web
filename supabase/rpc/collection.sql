-- Коллекция кабинета: только пойманные виды.
--
-- items_public больше не содержит рыб (шаг 90), поэтому имя, редкость,
-- картинка и описание приходят отсюда. Источник — player_catch_history:
-- она хранит счётчики, а сырой журнал catches чистится по сроку хранения.
--
-- Функция работает под правами владельца (security definer), проверяет
-- auth.uid() и канал и возвращает строки только для видов из истории уловов
-- игрока. Закрытая карточка не раскрывается: её данных нет в ответе.

-- Возвращаемый набор расширился, поэтому старую версию удаляем.
drop function if exists public.my_caught_fish_stats(bigint);

create function public.my_caught_fish_stats(p_channel_id bigint)
returns table(
    item_id     text,
    catches     bigint,
    name        text,
    rarity      text,
    price       integer,
    min_weight  integer,
    max_weight  integer,
    fish_type   text,
    image_path  text,
    sprite_path text,
    description text
)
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

    -- Канал должен принадлежать этому игроку.
    if not exists (
        select 1 from players p
         where p.channel_id = p_channel_id
           and p.user_id = v_user
    ) then
        raise exception 'канал не принадлежит игроку' using errcode = '42501';
    end if;

    return query
        select h.item_id,
               sum(h.catches)::bigint,
               i.name,
               i.rarity,
               i.price,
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
           and i.kind = 'fish'
         group by i.id, h.item_id;
end $$;

comment on function public.my_caught_fish_stats(bigint) is
    'Пойманные виды игрока на канале: число уловов и данные рыбы для коллекции.';

revoke all on function public.my_caught_fish_stats(bigint) from public, anon;
grant execute on function public.my_caught_fish_stats(bigint) to authenticated;

-- Общее число видов рыб: нужно для закрытых карточек. Без имён, редкости и
-- картинок — раскрыть по нему нечего.
create or replace function public.fish_species_total()
returns integer
language sql
security definer
stable
set search_path = public
as $$
    select count(*)::integer from public.items where kind = 'fish';
$$;

comment on function public.fish_species_total() is
    'Число видов рыб для прогресса коллекции; данные закрытых видов не отдаёт.';

revoke all on function public.fish_species_total() from public, anon;
grant execute on function public.fish_species_total() to authenticated;

-- Число видов по редкостям: нужно, чтобы сгруппировать непойманных рыб.
-- Отдаёт только счётчики, без имён, id и картинок.
create or replace function public.fish_species_rarity_totals()
returns table(rarity text, species_count integer)
language sql
security definer
stable
set search_path = public
as $$
    select i.rarity::text, count(*)::integer
      from public.items i
     where i.kind = 'fish'
     group by i.rarity;
$$;

comment on function public.fish_species_rarity_totals() is
    'Число видов рыб по редкостям; данные закрытых видов не отдаёт.';

revoke all on function public.fish_species_rarity_totals() from public, anon;
grant execute on function public.fish_species_rarity_totals() to authenticated;

-- Старая функция отдавала только id, без счётчиков. Кабинет её больше не
-- вызывает: удаляем, чтобы не осталось второго пути.
drop function if exists public.my_caught_fish_ids(bigint);
