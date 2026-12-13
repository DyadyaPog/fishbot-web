-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('86_hidden_limits.sql');

-- ============================================================================
-- Шаг 86: сколько копий тайной рыбы уже на канале.
--
-- Тайная рыба больше не одна: у каждого вида свой предел на канале
-- (channel_limit в loot-table.json, по умолчанию 5). Бот не может держать
-- этот предел без числа копий, а cast_bundle отдаёт только инвентарь одного
-- игрока.
--
-- Здесь fish_prepare получает список тайных id из конфига бота (getHiddenFishIds)
-- и возвращает item_counts — объект { "iuy_tail": 3 }, где число считается по
-- inventory (quantity) и aquarium канала. Одним чтением, как и раньше.
--
-- Проверить вручную (три копии на канале):
--   select fish_prepare(1, 42, 60, '{}', array['iuy_tail']);
--   -- item_counts: {"iuy_tail": 3}
-- ============================================================================

-- Меняется набор аргументов: добавляется список для подсчёта.
drop function if exists public.fish_prepare(bigint, bigint, integer, text[]);

create or replace function public.fish_prepare(
    p_channel_id     bigint,
    p_user_id        bigint,
    p_active_minutes integer default 60,
    p_unique_ids     text[]  default '{}',
    p_count_ids      text[]  default '{}'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_leviathan jsonb;
    v_occupied  jsonb := '[]'::jsonb;
    v_counts    jsonb := '{}'::jsonb;
begin
    -- Без шага 64 (таблиц Левиафана нет) заброс работает без события,
    -- как и раньше: бот получает null и просто не показывает охоту.
    begin
        v_leviathan := leviathan_state_json(p_channel_id, p_user_id, p_active_minutes);
    exception when undefined_table then
        v_leviathan := null;
    end;

    -- Шаг 78: какие уникальные рыбы уже на канале.
    if p_channel_id is not null
       and p_unique_ids is not null
       and array_length(p_unique_ids, 1) > 0 then
        begin
            select coalesce(jsonb_agg(distinct uid), '[]'::jsonb)
              into v_occupied
              from unnest(p_unique_ids) as uid
             where exists (
                       select 1
                         from inventory i
                        where i.channel_id = p_channel_id
                          and i.item_id = uid
                   )
                or exists (
                       select 1
                         from aquarium a
                        where a.channel_id = p_channel_id
                          and a.item_id = uid
                   );
        exception when undefined_table then
            -- Шага 73 в базе нет: аквариума ещё нет, смотрим только инвентарь.
            select coalesce(jsonb_agg(distinct uid), '[]'::jsonb)
              into v_occupied
              from unnest(p_unique_ids) as uid
             where exists (
                       select 1
                         from inventory i
                        where i.channel_id = p_channel_id
                          and i.item_id = uid
                   );
        end;
    end if;

    -- Шаг 86: сколько копий каждой тайной рыбы уже на канале.
    if p_channel_id is not null
       and p_count_ids is not null
       and array_length(p_count_ids, 1) > 0 then
        begin
            select coalesce(jsonb_object_agg(c.uid, c.n), '{}'::jsonb)
              into v_counts
              from (
                  select uid,
                         (select coalesce(sum(coalesce(i.quantity, 1)), 0)
                            from inventory i
                           where i.channel_id = p_channel_id
                             and i.item_id = uid)
                       + (select count(*)
                            from aquarium a
                           where a.channel_id = p_channel_id
                             and a.item_id = uid) as n
                    from unnest(p_count_ids) as uid
              ) c
             where c.n > 0;
        exception when undefined_table then
            select coalesce(jsonb_object_agg(c.uid, c.n), '{}'::jsonb)
              into v_counts
              from (
                  select uid,
                         (select coalesce(sum(coalesce(i.quantity, 1)), 0)
                            from inventory i
                           where i.channel_id = p_channel_id
                             and i.item_id = uid) as n
                    from unnest(p_count_ids) as uid
              ) c
             where c.n > 0;
        end;
    end if;

    -- Настройки канала отдельно не кладём: они уже внутри состояния
    -- Левиафана (channel_config), а больше `!fish` их нигде не читает.
    return cast_bundle(p_channel_id, p_user_id) || jsonb_build_object(
        'leviathan', v_leviathan,
        'unique_occupied', v_occupied,
        'item_counts', v_counts
    );
end $$;

comment on function public.fish_prepare(bigint, bigint, integer, text[], text[]) is
    'Игрок, инвентарь, баффы, состояние Левиафана, занятые уникальные рыбы и число копий тайных рыб канала (inventory + aquarium) одним чтением на заброс.';

revoke all on function public.fish_prepare(bigint, bigint, integer, text[], text[]) from public, anon, authenticated;
grant execute on function public.fish_prepare(bigint, bigint, integer, text[], text[]) to service_role;

-- Отметка в учёте миграций: повторный запуск этого файла будет остановлен.
select register_migration('86_hidden_limits.sql');
