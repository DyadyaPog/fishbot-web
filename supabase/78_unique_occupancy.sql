-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('78_unique_occupancy.sql');

-- ============================================================================
-- Шаг 78: занятость уникальных рыб — в том же чтении, что и заброс.
--
-- Уникальность — факт канала, а cast_bundle отдаёт только инвентарь самого
-- игрока. Поэтому бот после ролла спрашивал hasInventoryItem отдельным
-- запросом, а с шагом 73 — ещё и по aquarium: два запроса на заброс там, где
-- нужен один.
--
-- Здесь fish_prepare получает список уникальных id из конфига бота
-- (getUniqueFishIds) и возвращает те, что уже лежат на канале — в инвентаре или
-- в аквариуме. Поиск идёт по индексам (channel_id, item_id), по одному на
-- каждый уникальный id: уникальных рыб единицы, поэтому это дешевле
-- отдельного запроса. Второго обращения к базе на заброс больше нет.
--
-- Проверить вручную (одна уникальная рыба на канале):
--   select fish_prepare(1, 42, 60, array['iuy']);
--   -- unique_occupied: [] — свободна; ['iuy'] — уже поймана.
-- ============================================================================

-- Меняется набор аргументов: трёхаргументную версию убираем, чтобы не
-- осталось двух форм вызова и неоднозначности.
drop function if exists public.fish_prepare(bigint, bigint, integer);

create or replace function public.fish_prepare(
    p_channel_id     bigint,
    p_user_id        bigint,
    p_active_minutes integer default 60,
    p_unique_ids     text[]  default '{}'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_leviathan jsonb;
    v_occupied  jsonb := '[]'::jsonb;
begin
    -- Без шага 64 (таблиц Левиафана нет) заброс работает без события,
    -- как и раньше: бот получает null и просто не показывает охоту.
    begin
        v_leviathan := leviathan_state_json(p_channel_id, p_user_id, p_active_minutes);
    exception when undefined_table then
        v_leviathan := null;
    end;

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

    -- Настройки канала отдельно не кладём: они уже внутри состояния
    -- Левиафана (channel_config), а больше `!fish` их нигде не читает.
    return cast_bundle(p_channel_id, p_user_id) || jsonb_build_object(
        'leviathan', v_leviathan,
        'unique_occupied', v_occupied
    );
end $$;

comment on function public.fish_prepare(bigint, bigint, integer, text[]) is
    'Игрок, инвентарь, баффы, состояние Левиафана и занятые уникальные рыбы канала (инвентарь + аквариум) одним чтением на заброс.';

revoke all on function public.fish_prepare(bigint, bigint, integer, text[]) from public, anon, authenticated;
grant execute on function public.fish_prepare(bigint, bigint, integer, text[]) to service_role;

-- Отметка в учёте миграций: повторный запуск этого файла будет остановлен.
select register_migration('78_unique_occupancy.sql');
