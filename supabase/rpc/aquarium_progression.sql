-- ============================================================================
-- Аквариум: прогресс без престижа (шаг 80).
--
-- Модель простая и предсказуемая:
--   * аквариум производит планктон; чем больше рыб, тем быстрее;
--   * взрослые рыбы (stage >= 2) дают жемчуг; база жемчуга растёт с редкостью
--     (обычная 1, необычная 1.5, редкая 2, эпическая 3, легендарная 5,
--     мифическая 8, тайная 12 💎/ч), тип — множитель к этой базе;
--   * кормление стоит 100 планктона плюс надбавка за редкость (на 10%
--     дешевле, если в аквариуме есть труженик), добавляет рыбе одно
--     «кормление» и +25 сытости; размер зависит от веса внутри вида
--     и от 5/10/40 кормлений; трофей даёт базу жемчуга своего типа;
--   * жемчуг и золото покупают постоянные улучшения: кормушка, фильтр, свет, насос.
--
-- Сытость падает со временем: при высокой сытости производство идёт быстрее,
-- при нуле остаётся четверть. Поэтому выгодно заходить и кормить рыб, но
-- аквариум не «умирает» от долгого отсутствия.
--
-- Всё время считает база: клиент не присылает ни суммы, ни прошедшее время.
-- Оффлайн ограничен: 4 часа + 1 час за уровень насоса + донные и глубинные
-- рыбы, не больше 24 часов.
--
-- Тела внутренних функций закрыты от всех ролей: их вызывают только
-- security definer-обёртки ниже, которые сами проверяют владельца.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Размер рыбы по числу кормлений: 0 — малёк, 1 — подросток, 2 — взрослая,
-- 3 — трофей. Порог — единственное место, где он задан.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_stage(p_meals integer)
returns integer
language sql
immutable
set search_path = public
as $$
    select case
        when coalesce(p_meals, 0) >= 40 then 3
        when coalesce(p_meals, 0) >= 10 then 2
        when coalesce(p_meals, 0) >= 5  then 1
        else 0
    end;
$$;

comment on function public.aquarium_aq_stage(integer) is
    'Размер рыбы по числу кормлений: 0 малёк, 1 подросток, 2 взрослая, 3 трофей.';

-- ---------------------------------------------------------------------------
-- Цена кормления: 100 планктона плюс надбавка за редкость. Одно место, где
-- задана цена; бот и кабинет получают готовое число из ответа функции.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_feed_cost(p_rarity text)
returns integer
language sql
immutable
set search_path = public
as $$
    select 100 + case lower(coalesce(p_rarity, 'common'))
        when 'uncommon'  then 20
        when 'rare'      then 50
        when 'epic'      then 100
        when 'legendary' then 200
        when 'mythic'    then 400
        when 'hidden'    then 400
        else 0
    end;
$$;

comment on function public.aquarium_aq_feed_cost(text) is
    'Цена кормления рыбы: 100 планктона плюс надбавка за редкость (uncommon +20, rare +50, epic +100, legendary/mythic +200/+400).';

-- ---------------------------------------------------------------------------
-- Планктон в час от одной рыбы: 5 плюс 1 за каждую ступень редкости.
-- Одно место, где задан вклад рыбы: бот и кабинет получают готовый темп.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_plankton(p_rarity text)
returns numeric
language sql
immutable
set search_path = public
as $$
    select 5 + case lower(coalesce(p_rarity, 'common'))
        when 'uncommon'  then 1
        when 'rare'      then 2
        when 'epic'      then 3
        when 'legendary' then 4
        when 'mythic'    then 5
        when 'hidden'    then 6
        else 0
    end;
$$;

comment on function public.aquarium_aq_plankton(text) is
    'Планктон в час от одной рыбы: 5 плюс 1 за ступень редкости (uncommon +1, rare +2, epic +3, legendary +4, mythic +5, hidden +6).';

-- ---------------------------------------------------------------------------
-- База жемчуга от редкости: столько 💎/ч даёт взрослая рыба до поправки на
-- тип, трофей, свет и сытость. Одно место, где задана база.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_pearl_rarity(p_rarity text)
returns numeric
language sql
immutable
set search_path = public
as $$
    select case lower(coalesce(p_rarity, 'common'))
        when 'uncommon'  then 1.5
        when 'rare'      then 2
        when 'epic'      then 3
        when 'legendary' then 5
        when 'mythic'    then 8
        when 'hidden'    then 12
        else 1
    end;
$$;

comment on function public.aquarium_aq_pearl_rarity(text) is
    'Жемчуг в час со взрослой рыбы по редкости: common 1, uncommon 1.5, rare 2, epic 3, legendary 5, mythic 8, hidden 12.';

-- ---------------------------------------------------------------------------
-- Признак трофея: тайная (rarity = 'hidden') или уникальная (meta.unique).
-- Отделён от типа рыбы: тип задаёт поведение и бонус, признак — запрет
-- кормления и выбор трофейной базы.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_is_trophy(p_meta jsonb)
returns boolean
language sql
immutable
set search_path = public
as $$
    select lower(coalesce(p_meta ->> 'rarity', '')) = 'hidden'
        or coalesce(p_meta ->> 'unique', 'false') = 'true';
$$;

comment on function public.aquarium_aq_is_trophy(jsonb) is
    'Трофей ли рыба: rarity = hidden или meta.unique = true.';

-- ---------------------------------------------------------------------------
-- Тип рыбы из meta (fish_type или fishType). Пустая строка — тип не задан.
-- У трофея сохраняется любой трофейный тип (с префиксом trophy): он же
-- задаёт профиль сцены и базу жемчуга. Если трофейный тип пустой или не
-- начинается с trophy, берётся общий trophy_midwater.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_fish_type(p_meta jsonb)
returns text
language sql
immutable
set search_path = public
as $$
    select case
        when public.aquarium_aq_is_trophy(p_meta) then
            case
                when lower(btrim(coalesce(p_meta ->> 'fish_type', p_meta ->> 'fishType', ''))) like 'trophy%'
                    then lower(btrim(coalesce(p_meta ->> 'fish_type', p_meta ->> 'fishType', '')))
                else 'trophy_midwater'
            end
        else lower(btrim(coalesce(p_meta ->> 'fish_type', p_meta ->> 'fishType', '')))
    end;
$$;

comment on function public.aquarium_aq_fish_type(jsonb) is
    'Тип рыбы из aquarium.meta: у трофея сохраняется любой тип с префиксом trophy (иначе trophy_midwater), у остальных — fish_type или fishType в нижнем регистре.';

-- ---------------------------------------------------------------------------
-- База жемчуга трофея по типу (aquarium_aq_trophy_pearl_base) живёт в
-- сгенерированном rpc/aquarium_00_trophy_types.sql: источник правды —
-- fishBot/src/config/aquarium-trophy-types.js, сборка — npm run contract:export.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- Вклад типа в жемчуг: surface ×0.8, bottom ×1.2, predator ×0.9, ambush ×0.5,
-- drift ×1.1, jelly ×1.2, midwater и eel ×1.0.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_pearl_coef(p_type text)
returns numeric
language sql
immutable
set search_path = public
as $$
    select case lower(coalesce(p_type, ''))
        when 'surface'  then 0.8
        when 'bottom'   then 1.2
        when 'predator' then 0.9
        when 'ambush'   then 0.5
        when 'drift'    then 1.1
        when 'jelly'    then 1.2
        else 1.0
    end;
$$;

comment on function public.aquarium_aq_pearl_coef(text) is
    'Множитель жемчуга от типа рыбы: surface 0.8, bottom 1.2, predator 0.9, ambush 0.5, drift 1.1, jelly 1.2, остальные 1.0.';

-- ---------------------------------------------------------------------------
-- Все остальные вклады типов — в одном месте: планктон от surface, множители
-- eel/jelly/ambush, часы оффлайна от bottom и drift. Те же числа в
-- assets/modules/aquarium-types.js и в docs/systems/aquarium.md.
-- Возврат — таблица, поэтому смена типов колонок требует drop.
-- ---------------------------------------------------------------------------
drop function if exists public.aquarium_aq_type_mods(
    integer, integer, integer, integer, integer, integer, integer);
drop function if exists public.aquarium_aq_type_mods(
    integer, integer, integer, integer, integer, integer, integer, integer);

create or replace function public.aquarium_aq_type_mods(
    p_surface        integer,
    p_eel            integer,
    p_jelly          integer,
    p_ambush         integer,
    p_ambush_trophy  integer,
    p_species        integer,
    p_bottom         integer,
    p_drift          integer
)
returns table (
    plankton_flat integer,
    eel_mult      numeric,
    jelly_mult    numeric,
    ambush_mult   numeric,
    offline_bonus integer
)
language sql
immutable
set search_path = public
as $$
    select 5 * coalesce(p_surface, 0),
           1 + least(0.05 * coalesce(p_eel, 0), 0.25),
           1 + 0.10 * coalesce(p_jelly, 0),
           case when coalesce(p_ambush_trophy, 0) > 0
                then 1 + 0.005 * least(20, coalesce(p_species, 0))
                     * (1 - power(0.75::numeric, coalesce(p_ambush_trophy, 0))) / 0.25
                else 1 end,
           coalesce(p_bottom, 0) / 3 + coalesce(p_drift, 0) / 2;
$$;

comment on function public.aquarium_aq_type_mods(integer, integer, integer, integer, integer, integer, integer, integer) is
    'Вклады типов: планктон от собирателей, множители eel/jelly/ambush, часы оффлайна от дна и глубины.';

-- ---------------------------------------------------------------------------
-- Стадия по весу: доля веса внутри диапазона вида.
-- До 25% — малёк, 25–49% — подросток, 50–74% — взрослая, 75%+ — трофей.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_weight_stage(
    p_weight numeric,
    p_min    numeric,
    p_max    numeric
)
returns integer
language sql
immutable
set search_path = public
as $$
    select case
        when s.ratio >= 0.75 then 3
        when s.ratio >= 0.50 then 2
        when s.ratio >= 0.25 then 1
        else 0
    end
      from (
          select case
              when coalesce(p_max, 0) > coalesce(p_min, 0)
              then least(1, greatest(0,
                  (coalesce(p_weight, 0) - coalesce(p_min, 0))
                  / (p_max - coalesce(p_min, 0))
              ))
              else 0
          end as ratio
      ) s;
$$;

comment on function public.aquarium_aq_weight_stage(numeric, numeric, numeric) is
    'Стадия по весу внутри диапазона вида: 0 малёк, 1 подросток, 2 взрослая, 3 трофей.';

-- ---------------------------------------------------------------------------
-- Сколько кормлений осталось до следующего размера. 0 — рыба уже трофей.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_next(p_meals integer)
returns integer
language sql
immutable
set search_path = public
as $$
    select greatest(0, case
        when coalesce(p_meals, 0) >= 40 then 0
        when coalesce(p_meals, 0) >= 10 then 40 - coalesce(p_meals, 0)
        when coalesce(p_meals, 0) >= 5  then 10 - coalesce(p_meals, 0)
        else 5 - coalesce(p_meals, 0)
    end);
$$;

comment on function public.aquarium_aq_next(integer) is
    'Сколько кормлений осталось до следующего размера рыбы.';

-- ---------------------------------------------------------------------------
-- Итоговая стадия: не ниже стадии по весу. Кормление может поднять выше.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_total_stage(
    p_meals        integer,
    p_weight_stage integer
)
returns integer
language sql
immutable
set search_path = public
as $$
    /* Вес даёт фору: к кормлениям прибавляется нижний порог весовой стадии.
       Подросток по весу стартует с 5, поэтому 5 кормлений дают 10 — взрослую. */
    select public.aquarium_aq_stage(
        coalesce(p_meals, 0)
        + case least(3, greatest(0, coalesce(p_weight_stage, 0)))
              when 3 then 40
              when 2 then 10
              when 1 then 5
              else 0
          end
    );
$$;

comment on function public.aquarium_aq_total_stage(integer, integer) is
    'Итоговая стадия рыбы: кормления плюс фора за вес (нижний порог весовой стадии).';

-- ---------------------------------------------------------------------------
-- Стадия рыбы по meta: число кормлений и вес внутри диапазона вида.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_fish_stage(p_meta jsonb)
returns integer
language sql
immutable
set search_path = public
as $$
    select public.aquarium_aq_total_stage(
        coalesce((p_meta -> 'aq' ->> 'meals')::integer, 0),
        public.aquarium_aq_weight_stage(
            coalesce((p_meta ->> 'weight')::numeric, 0),
            coalesce((p_meta ->> 'minWeight')::numeric, 0),
            coalesce((p_meta ->> 'maxWeight')::numeric, 0)
        )
    );
$$;

comment on function public.aquarium_aq_fish_stage(jsonb) is
    'Стадия рыбы из aquarium.meta: кормления плюс фора за вес.';

-- ---------------------------------------------------------------------------
-- Вклад одной рыбы в жемчуг: база до общих бонусов (свет, хранители, сытость).
-- Одно место, где задан бонус трофея и формула для остальных рыб.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_fish_pearl_units(
    p_meta   jsonb,
    p_rarity text
)
returns numeric
language sql
immutable
set search_path = public
as $$
    select case
        /* Трофей даёт базу своего типа и не получает тип/стадию;     */
        /* общие бонусы (свет, хранители, сытость) применяются снаружи. */
        when public.aquarium_aq_is_trophy(p_meta)
        then public.aquarium_aq_trophy_pearl_base(public.aquarium_aq_fish_type(p_meta))
        when public.aquarium_aq_fish_stage(p_meta) >= 2
        then public.aquarium_aq_pearl_rarity(p_rarity)
             * public.aquarium_aq_pearl_coef(public.aquarium_aq_fish_type(p_meta))
             * case when public.aquarium_aq_fish_stage(p_meta) >= 3 then 1.5 else 1 end
        else 0
    end;
$$;

comment on function public.aquarium_aq_fish_pearl_units(jsonb, text) is
    'Жемчуг в час от одной рыбы до общих бонусов: трофей — база его типа, взрослая — редкость × тип × стадия, малёк — 0.';

-- ---------------------------------------------------------------------------
-- Сколько кормлений осталось до следующей стадии с учётом веса.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_total_next(
    p_meals        integer,
    p_weight_stage integer
)
returns integer
language sql
immutable
set search_path = public
as $$
    select greatest(0, case
        when t.total >= 40 then 0
        when t.total >= 10 then 40 - t.total
        when t.total >= 5  then 10 - t.total
        else 5 - t.total
    end)
      from (
          select coalesce(p_meals, 0)
               + case least(3, greatest(0, coalesce(p_weight_stage, 0)))
                     when 3 then 40
                     when 2 then 10
                     when 1 then 5
                     else 0
                 end as total
      ) t;
$$;

comment on function public.aquarium_aq_total_next(integer, integer) is
    'Сколько кормлений осталось до следующей стадии: от прогресса с форой за вес.';

-- ---------------------------------------------------------------------------
-- Уровень одного улучшения из jsonb. Нет ключа — 0.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_level(p_upgrades jsonb, p_key text)
returns integer
language sql
immutable
set search_path = public
as $$
    select greatest(0, coalesce((p_upgrades ->> p_key)::integer, 0));
$$;

comment on function public.aquarium_aq_level(jsonb, text) is
    'Уровень улучшения из aquarium_state.upgrades; отсутствует — 0.';

create or replace function public.aquarium_aq_lock_hours(p_upgrades jsonb)
returns integer
language sql
immutable
set search_path = public
as $$
    select greatest(0, 12 - public.aquarium_aq_level(p_upgrades, 'lock'));
$$;

comment on function public.aquarium_aq_lock_hours(jsonb) is
    'Часы блокировки рыбы после добавления в аквариум с учётом улучшения lock.';

-- ---------------------------------------------------------------------------
-- Все улучшения с ценой следующего уровня. Одно место с балансом:
-- цена в жемчуге и золоте = base * growth^level, максимум уровня и описание.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_upgrades(p_levels jsonb)
returns jsonb
language plpgsql
immutable
set search_path = public
as $$
declare
    v_feeder   integer := public.aquarium_aq_level(p_levels, 'feeder');
    v_filter   integer := public.aquarium_aq_level(p_levels, 'filter');
    v_light    integer := public.aquarium_aq_level(p_levels, 'light');
    v_pump     integer := public.aquarium_aq_level(p_levels, 'pump');
    v_exchange integer := public.aquarium_aq_level(p_levels, 'exchange');
    v_lock     integer := public.aquarium_aq_level(p_levels, 'lock');
begin
    return jsonb_build_object(
        'feeder', jsonb_build_object(
            'level',  v_feeder,
            'max',    10,
            'cost',   round(50 * power(1.35::numeric, v_feeder))::bigint,
            'gold',   round(500 * power(1.35::numeric, v_feeder))::bigint,
            'title',  'Кормушка',
            'effect', '+25% планктона за уровень'
        ),
        'filter', jsonb_build_object(
            'level',  v_filter,
            'max',    10,
            'cost',   round(75 * power(1.35::numeric, v_filter))::bigint,
            'gold',   round(750 * power(1.35::numeric, v_filter))::bigint,
            'title',  'Фильтр',
            'effect', 'Сытость падает на 8% медленнее за уровень'
        ),
        'light', jsonb_build_object(
            'level',  v_light,
            'max',    10,
            'cost',   round(100 * power(1.35::numeric, v_light))::bigint,
            'gold',   round(1000 * power(1.35::numeric, v_light))::bigint,
            'title',  'Свет',
            'effect', '+20% жемчуга за уровень'
        ),
        'pump', jsonb_build_object(
            'level',  v_pump,
            'max',    10,
            'cost',   round(150 * power(1.35::numeric, v_pump))::bigint,
            'gold',   round(1500 * power(1.35::numeric, v_pump))::bigint,
            'title',  'Насос',
            'effect', '+1 час оффлайна за уровень'
        ),
        'exchange', jsonb_build_object(
            'level',    v_exchange,
            'max',      20,
            'cost',     round(50 * power(1.25::numeric, v_exchange))::bigint,
            'gold',     round(2500 * power(1.25::numeric, v_exchange))::bigint,
            'plankton', round(1500 * power(1.25::numeric, v_exchange))::bigint,
            'title',    'Увеличение лимита обмена',
            'effect',   '+5 000 💰/день к лимиту обмена'
        ),
        'lock', jsonb_build_object(
            'level', v_lock,
            'max',   12,
            'cost',  round(150 * power(1.5::numeric, v_lock))::bigint,
            'gold',  round(1500 * power(1.5::numeric, v_lock))::bigint,
            'title', 'Снятие блокировки',
            'effect', '-1 час блокировки за уровень'
        )
    );
end $$;

comment on function public.aquarium_aq_upgrades(jsonb) is
    'Улучшения аквариума: уровень, максимум, цена следующего уровня в жемчуге, золоте и планктоне и описание. Ключ exchange увеличивает суточный лимит обмена жемчуга на золото.';

-- ---------------------------------------------------------------------------
-- Состояние аквариума для ответа боту и кабинету: ресурсы, темп и улучшения.
-- Ничего не меняет — вызывать после aquarium_aq_tick.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_json(p_channel_id bigint, p_user_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_state       aquarium_state%rowtype;
    v_fish_count  integer := 0;
    v_adults      integer := 0;
    v_plankton    integer := 0;
    v_pearl_units numeric := 0;
    v_slots       integer := 0;
    v_exchange    integer := 0;
    v_trophy_counts jsonb := '{}'::jsonb;
    v_surface     integer := 0;
    v_midwater    integer := 0;
    v_bottom      integer := 0;
    v_predator    integer := 0;
    v_ambush      integer := 0;
    v_ambush_trophy integer := 0;
    v_eel         integer := 0;
    v_drift       integer := 0;
    v_jelly       integer := 0;
    v_species     integer := 0;
    v_flat_plankton integer := 0;
    v_eel_mult    numeric := 1;
    v_jelly_mult  numeric := 1;
    v_ambush_mult numeric := 1;
    v_offline_bonus integer := 0;
    v_cap_hours   numeric := 24;
    v_feeder      integer;
    v_filter      integer;
    v_light       integer;
    v_pump        integer;
    v_exchange_level integer;
    v_factor      numeric;
    v_plankton_h  numeric;
    v_pearls_h    numeric;
begin
    select * into v_state
      from aquarium_state
     where channel_id = p_channel_id
       and user_id = p_user_id;

    if not found then
        return jsonb_build_object('ok', false, 'code', 'no_state');
    end if;

    select coalesce(p.aquarium_extra_slots, 0)
      into v_slots
      from players p
     where p.channel_id = p_channel_id
       and p.user_id = p_user_id;

    v_slots := coalesce(v_slots, 0);

    if v_state.exchange_day = current_date then
        v_exchange := v_state.exchange_gold;
    end if;

    select count(*),
           count(*) filter (where public.aquarium_aq_fish_stage(a.meta) >= 2),
           coalesce(sum(public.aquarium_aq_plankton(
               lower(coalesce(nullif(a.meta ->> 'rarity', ''), it.rarity, 'common'))
           )), 0),
           coalesce(sum(public.aquarium_aq_fish_pearl_units(
               a.meta,
               lower(coalesce(nullif(a.meta ->> 'rarity', ''), it.rarity, 'common'))
           )), 0),
           count(*) filter (where public.aquarium_aq_fish_type(a.meta) = 'surface'),
           count(*) filter (where public.aquarium_aq_fish_type(a.meta) = 'midwater'),
           count(*) filter (where public.aquarium_aq_fish_type(a.meta) = 'bottom'),
           count(*) filter (where public.aquarium_aq_fish_type(a.meta) = 'predator'),
           count(*) filter (where public.aquarium_aq_fish_type(a.meta) = 'ambush'),
           count(*) filter (where public.aquarium_aq_fish_type(a.meta) = 'ambush' and public.aquarium_aq_fish_stage(a.meta) >= 3),
           count(*) filter (where public.aquarium_aq_fish_type(a.meta) = 'eel'),
           count(*) filter (where public.aquarium_aq_fish_type(a.meta) = 'drift'),
           count(*) filter (where public.aquarium_aq_fish_type(a.meta) = 'jelly'),
           count(distinct a.item_id)::integer
      into v_fish_count, v_adults, v_plankton, v_pearl_units,
           v_surface, v_midwater, v_bottom, v_predator,
           v_ambush, v_ambush_trophy, v_eel, v_drift, v_jelly, v_species
      from aquarium a
      left join items it on it.id = a.item_id
     where a.channel_id = p_channel_id
       and a.user_id = p_user_id;

    /* Счётчики по трофейным типам: известные из конфига с нулями, плюс
       любые trophy_* из старых данных. */
    select coalesce(jsonb_object_agg(k.type, 0), '{}'::jsonb)
      into v_trophy_counts
      from unnest(public.aquarium_aq_trophy_types()) as k(type);

    select v_trophy_counts || coalesce(jsonb_object_agg(t.type, t.cnt), '{}'::jsonb)
      into v_trophy_counts
      from (
          select public.aquarium_aq_fish_type(a.meta) as type,
                 count(*)::integer as cnt
            from aquarium a
           where a.channel_id = p_channel_id
             and a.user_id = p_user_id
             and public.aquarium_aq_is_trophy(a.meta)
           group by 1
      ) t;

    v_feeder := public.aquarium_aq_level(v_state.upgrades, 'feeder');
    v_filter := public.aquarium_aq_level(v_state.upgrades, 'filter');
    v_light  := public.aquarium_aq_level(v_state.upgrades, 'light');
    v_pump   := public.aquarium_aq_level(v_state.upgrades, 'pump');
    v_exchange_level := public.aquarium_aq_level(v_state.upgrades, 'exchange');

    /* Вклады типов рыб — те же числа, что в демо и документации. */
    v_pearl_units   := coalesce(v_pearl_units, 0);
    select m.plankton_flat, m.eel_mult, m.jelly_mult, m.ambush_mult, m.offline_bonus
      into v_flat_plankton, v_eel_mult, v_jelly_mult, v_ambush_mult, v_offline_bonus
      from public.aquarium_aq_type_mods(
               v_surface, v_eel, v_jelly, v_ambush, v_ambush_trophy, v_species, v_bottom, v_drift) m;

    v_cap_hours     := least(24, 4 + v_pump + v_offline_bonus);

    v_factor    := 0.25 + 0.75 * (v_state.satiety / 100.0);
    v_plankton_h := greatest(0,
        (v_plankton * (1 + 0.25 * v_feeder) + v_flat_plankton) * v_eel_mult
    ) * v_jelly_mult;
    v_pearls_h   := v_pearl_units * (1 + 0.20 * v_light) * v_ambush_mult;

    return jsonb_build_object(
        'ok',              true,
        'plankton',        round(v_state.plankton, 2),
        'pearls',          round(v_state.pearls, 2),
        'satiety',         round(v_state.satiety, 2),
        'fishCount',       v_fish_count,
        'adults',          v_adults,
                'limit',          least(30, 10 + v_slots),
        'slots', jsonb_build_object(
            'owned', v_slots,
            'max',   public.aquarium_aq_slot_max(),
            'cost',  public.aquarium_aq_slot_cost(v_slots)
        ),
        'exchange', jsonb_build_object(
            'rate', public.aquarium_aq_exchange_rate(),
            'cap',  50000 + 5000 * v_exchange_level,
            'gold', v_exchange,
            'left', greatest(0, 50000 + 5000 * v_exchange_level - v_exchange)
        ),
        'typeEffects', jsonb_build_object(
            'surface',  v_surface,
            'midwater', v_midwater,
            'bottom',   v_bottom,
            'predator', v_predator,
            'ambush',   v_ambush,
            'eel',      v_eel,
            'drift',    v_drift,
            'jelly',    v_jelly
        ) || v_trophy_counts || jsonb_build_object(
            'species',  v_species,
            'pearlUnits',  round(v_pearl_units, 2),
            'planktonFlat', v_flat_plankton,
            'jellyMult',   round(v_jelly_mult, 3),
            'productionMult', round(v_eel_mult, 3),
            'pearlMult',   round(v_ambush_mult, 3),
            'offlineBonusHours', v_offline_bonus,
            'offlineHours',      v_cap_hours
        ),
        'rates', jsonb_build_object(
            'planktonPerHour', round(v_plankton_h * v_factor, 2),
            'pearlsPerHour',   round(v_pearls_h * v_factor, 2)
        ),
        'upgrades', public.aquarium_aq_upgrades(v_state.upgrades)
    );
end $$;

comment on function public.aquarium_aq_json(bigint, bigint) is
    'Состояние аквариума: ресурсы, темп производства и улучшения.';

-- ---------------------------------------------------------------------------
-- Расчёт производства за прошедшее время. Строка создаётся при первом
-- обращении: новый игрок сразу получает 60 планктона, чтобы было чем
-- покормить первую рыбу.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_tick(p_channel_id bigint, p_user_id bigint)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
    v_state       aquarium_state%rowtype;
    v_fish_count  integer := 0;
    v_adults      integer := 0;
    v_feeder      integer;
    v_filter      integer;
    v_light       integer;
    v_pump        integer;
    v_plankton    integer := 0;
    v_pearl_units numeric := 0;
    v_surface     integer := 0;
    v_midwater    integer := 0;
    v_bottom      integer := 0;
    v_predator    integer := 0;
    v_ambush      integer := 0;
    v_ambush_trophy integer := 0;
    v_eel         integer := 0;
    v_drift       integer := 0;
    v_jelly       integer := 0;
    v_trophy      integer := 0;
    v_species     integer := 0;
    v_flat_plankton integer := 0;
    v_eel_mult    numeric := 1;
    v_jelly_mult  numeric := 1;
    v_ambush_mult numeric := 1;
    v_offline_bonus integer := 0;
    v_cap_hours   numeric;
    v_elapsed     numeric;
    v_factor      numeric;
begin
    if p_channel_id is null or p_user_id is null then
        return;
    end if;

    insert into aquarium_state (channel_id, user_id)
    values (p_channel_id, p_user_id)
    on conflict (channel_id, user_id) do nothing;

    select * into v_state
      from aquarium_state
     where channel_id = p_channel_id
       and user_id = p_user_id
       for update;

    select count(*),
           count(*) filter (where public.aquarium_aq_fish_stage(a.meta) >= 2),
           coalesce(sum(public.aquarium_aq_plankton(
               lower(coalesce(nullif(a.meta ->> 'rarity', ''), it.rarity, 'common'))
           )), 0),
           coalesce(sum(public.aquarium_aq_fish_pearl_units(
               a.meta,
               lower(coalesce(nullif(a.meta ->> 'rarity', ''), it.rarity, 'common'))
           )), 0),
           count(*) filter (where public.aquarium_aq_fish_type(a.meta) = 'surface'),
           count(*) filter (where public.aquarium_aq_fish_type(a.meta) = 'midwater'),
           count(*) filter (where public.aquarium_aq_fish_type(a.meta) = 'bottom'),
           count(*) filter (where public.aquarium_aq_fish_type(a.meta) = 'predator'),
           count(*) filter (where public.aquarium_aq_fish_type(a.meta) = 'ambush'),
           count(*) filter (where public.aquarium_aq_fish_type(a.meta) = 'ambush' and public.aquarium_aq_fish_stage(a.meta) >= 3),
           count(*) filter (where public.aquarium_aq_fish_type(a.meta) = 'eel'),
           count(*) filter (where public.aquarium_aq_fish_type(a.meta) = 'drift'),
           count(*) filter (where public.aquarium_aq_fish_type(a.meta) = 'jelly'),
           count(*) filter (where public.aquarium_aq_is_trophy(a.meta)),
           count(distinct a.item_id)::integer
      into v_fish_count, v_adults, v_plankton, v_pearl_units,
           v_surface, v_midwater, v_bottom, v_predator,
           v_ambush, v_ambush_trophy, v_eel, v_drift, v_jelly, v_trophy, v_species
      from aquarium a
      left join items it on it.id = a.item_id
     where a.channel_id = p_channel_id
       and a.user_id = p_user_id;

    v_pump := public.aquarium_aq_level(v_state.upgrades, 'pump');
    v_feeder := public.aquarium_aq_level(v_state.upgrades, 'feeder');
    v_filter := public.aquarium_aq_level(v_state.upgrades, 'filter');
    v_light  := public.aquarium_aq_level(v_state.upgrades, 'light');

    /* Вклады типов рыб: планктон, жемчуг, оффлайн — те же числа, что в демо. */
    v_pearl_units   := coalesce(v_pearl_units, 0);
    select m.plankton_flat, m.eel_mult, m.jelly_mult, m.ambush_mult, m.offline_bonus
      into v_flat_plankton, v_eel_mult, v_jelly_mult, v_ambush_mult, v_offline_bonus
      from public.aquarium_aq_type_mods(
               v_surface, v_eel, v_jelly, v_ambush, v_ambush_trophy, v_species, v_bottom, v_drift) m;

    v_cap_hours := least(24, 4 + v_pump + v_offline_bonus);
    v_elapsed := least(
        v_cap_hours,
        greatest(0, extract(epoch from (now() - v_state.last_tick_at)) / 3600.0)
    );

    v_factor := 0.25 + 0.75 * (v_state.satiety / 100.0);

    update aquarium_state
       set plankton = plankton
                      + greatest(0,
                            (v_plankton * (1 + 0.25 * v_feeder) + v_flat_plankton)
                            * v_eel_mult
                        ) * v_jelly_mult * v_factor * v_elapsed,
           pearls = pearls
                    + v_pearl_units * (1 + 0.20 * v_light)
                      * v_ambush_mult * v_factor * v_elapsed,
           /* Охотник ест на 15% меньше: его доля расхода — 0.3 * 0.85. */
           satiety = greatest(
               0,
               satiety - (1.5 + 0.3 * (v_fish_count - v_predator) + 0.255 * v_predator)
                         * (1 - 0.08 * v_filter) * v_elapsed
           ),
           last_tick_at = now()
     where channel_id = p_channel_id
       and user_id = p_user_id;
end $$;

comment on function public.aquarium_aq_tick(bigint, bigint) is
    'Начисляет планктон и жемчуг за прошедшее время и снижает сытость; оффлайн ограничен насосом.';

-- ---------------------------------------------------------------------------
-- Кормление одной рыбы: 100 планктона плюс надбавка за редкость, +1 кормление,
-- +20 сытости. Без id кормим самую младшую рыбу; по названию — самую младшую из таких.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_feed(
    p_channel_id bigint,
    p_user_id    bigint,
    p_name       text    default null,
    p_aquarium_id bigint default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_state   aquarium_state%rowtype;
    v_fish    aquarium%rowtype;
    v_name    text := nullif(btrim(coalesce(p_name, '')), '');
    v_display text;
    v_meals        integer;
    v_weight_stage integer;
    v_stage        integer;
    v_new          integer;
    v_rarity       text;
    v_cost         integer;
    v_midwater     integer := 0;
begin
    if p_channel_id is null or p_user_id is null then
        return jsonb_build_object('ok', false, 'code', 'bad_request');
    end if;

    perform public.aquarium_aq_tick(p_channel_id, p_user_id);

    select * into v_state
      from aquarium_state
     where channel_id = p_channel_id
       and user_id = p_user_id
       for update;

    select a.* into v_fish
      from aquarium a
      left join items it on it.id = a.item_id
     where a.channel_id = p_channel_id
       and a.user_id = p_user_id
       and (
           (p_aquarium_id is not null and a.id = p_aquarium_id)
           or (
               p_aquarium_id is null
               and (
                   v_name is null
                   or lower(coalesce(nullif(a.meta ->> 'name', ''), it.name, a.item_id)) = lower(v_name)
                   or lower(a.item_id) = lower(v_name)
               )
           )
       )
     order by public.aquarium_aq_total_stage(
                  coalesce((a.meta -> 'aq' ->> 'meals')::integer, 0),
                  public.aquarium_aq_weight_stage(
                      coalesce((a.meta ->> 'weight')::numeric, 0),
                      coalesce((a.meta ->> 'minWeight')::numeric, 0),
                      coalesce((a.meta ->> 'maxWeight')::numeric, 0)
                  )
              ) asc,
              coalesce((a.meta -> 'aq' ->> 'meals')::integer, 0) asc,
              a.id asc
     limit 1
     for update of a;

    if not found then
        return jsonb_build_object('ok', false, 'code', 'not_found');
    end if;

    /* Трофей не растёт: кормление только тратило бы планктон. */
    if public.aquarium_aq_is_trophy(v_fish.meta) then
        return jsonb_build_object('ok', false, 'code', 'not_feedable', 'reason', 'trophy');
    end if;

    v_rarity := lower(coalesce(
        nullif(v_fish.meta ->> 'rarity', ''),
        (select it.rarity from items it where it.id = v_fish.item_id),
        'common'
    ));
    v_cost := public.aquarium_aq_feed_cost(v_rarity);

    /* Труженик в аквариуме удешевляет любое кормление на 10%. */
    select count(*) into v_midwater
      from aquarium a
     where a.channel_id = p_channel_id
       and a.user_id = p_user_id
       and public.aquarium_aq_fish_type(a.meta) = 'midwater';

    if v_midwater > 0 then
        v_cost := (round(v_cost * 0.9))::integer;
    end if;
    v_cost := greatest(1, v_cost);

    if v_state.plankton < v_cost then
        return jsonb_build_object(
            'ok', false, 'code', 'no_food',
            'plankton', round(v_state.plankton, 2),
            'cost', v_cost,
            'rarity', v_rarity
        );
    end if;

    v_display := coalesce(
        nullif(v_fish.meta ->> 'name', ''),
        (select it.name from items it where it.id = v_fish.item_id),
        v_fish.item_id
    );
    v_meals := coalesce((v_fish.meta -> 'aq' ->> 'meals')::integer, 0);
    v_weight_stage := public.aquarium_aq_weight_stage(
        coalesce((v_fish.meta ->> 'weight')::numeric, 0),
        coalesce((v_fish.meta ->> 'minWeight')::numeric, 0),
        coalesce((v_fish.meta ->> 'maxWeight')::numeric, 0)
    );
    v_stage := public.aquarium_aq_total_stage(v_meals, v_weight_stage);
    v_new   := public.aquarium_aq_total_stage(v_meals + 1, v_weight_stage);

    update aquarium
       set meta = jsonb_set(
               coalesce(meta, '{}'::jsonb),
               '{aq}',
               jsonb_build_object('meals', v_meals + 1)
           )
     where id = v_fish.id;

    update aquarium_state
       set plankton = plankton - v_cost,
           satiety  = least(100, satiety + 25)
     where channel_id = p_channel_id
       and user_id = p_user_id;

    return jsonb_build_object(
        'ok', true,
        'plankton', round(v_state.plankton - v_cost, 2),
        'cost', v_cost,
        'rarity', v_rarity,
        'fed', jsonb_build_object(
            'name',        v_display,
            'mealsToNext', public.aquarium_aq_total_next(v_meals + 1, v_weight_stage),
            'stageName',   (array['малёк', 'подросток', 'взрослая', 'трофей'])[v_new + 1],
            'levelUp',     v_new > v_stage
        )
    );
end $$;

comment on function public.aquarium_aq_feed(bigint, bigint, text, bigint) is
    'Кормит одну рыбу за 100 планктона плюс надбавка за редкость (на 10% дешевле при труженике): +1 кормление, +25 сытости; размер зависит от веса и растёт на 5/10/40 кормлениях. Трофей не кормится: ответ not_feedable, планктон не тратится.';

-- ---------------------------------------------------------------------------
-- Покупка улучшения за жемчуг и золото. Цены и максимум — из aquarium_aq_upgrades,
-- поэтому бот и кабинет не считают их сами.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_upgrade(
    p_channel_id bigint,
    p_user_id    bigint,
    p_upgrade    text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_state    aquarium_state%rowtype;
    v_key      text := lower(btrim(coalesce(p_upgrade, '')));
    v_info     jsonb;
    v_level    integer;
    v_cost     bigint;
    v_gold     bigint;
    v_plankton bigint;
    v_balance  integer;
    v_upgrades jsonb;
begin
    if p_channel_id is null or p_user_id is null then
        return jsonb_build_object('ok', false, 'code', 'bad_request');
    end if;

    perform public.aquarium_aq_tick(p_channel_id, p_user_id);

    select * into v_state
      from aquarium_state
     where channel_id = p_channel_id
       and user_id = p_user_id
       for update;

    v_info := public.aquarium_aq_upgrades(v_state.upgrades) -> v_key;

    if v_info is null then
        return jsonb_build_object('ok', false, 'code', 'bad_upgrade');
    end if;

    v_level := (v_info ->> 'level')::integer;

    if v_level >= (v_info ->> 'max')::integer then
        return jsonb_build_object('ok', false, 'code', 'max_level');
    end if;

    v_cost := (v_info ->> 'cost')::bigint;
    v_gold := coalesce((v_info ->> 'gold')::bigint, 0);
    v_plankton := coalesce((v_info ->> 'plankton')::bigint, 0);

    select p.balance into v_balance
      from players p
     where p.channel_id = p_channel_id
       and p.user_id = p_user_id
       for update;

    if not found then
        return jsonb_build_object('ok', false, 'code', 'no_player');
    end if;

    if v_state.pearls < v_cost then
        return jsonb_build_object(
            'ok', false, 'code', 'no_pearls',
            'cost', v_cost,
            'pearls', round(v_state.pearls, 2),
            'gold', v_gold,
            'balance', v_balance
        );
    end if;

    if v_balance < v_gold then
        return jsonb_build_object(
            'ok', false, 'code', 'no_gold',
            'gold', v_gold,
            'balance', v_balance,
            'cost', v_cost,
            'pearls', round(v_state.pearls, 2)
        );
    end if;

    if v_state.plankton < v_plankton then
        return jsonb_build_object(
            'ok', false, 'code', 'no_plankton',
            'plankton', round(v_state.plankton, 2),
            'cost', v_plankton,
            'pearls', round(v_state.pearls, 2),
            'gold', v_gold,
            'balance', v_balance
        );
    end if;

    v_upgrades := jsonb_set(
        v_state.upgrades, array[v_key], to_jsonb(v_level + 1), true
    );

    update players
       set balance = balance - v_gold
     where channel_id = p_channel_id
       and user_id = p_user_id;

    update aquarium_state
       set pearls = pearls - v_cost,
           plankton = plankton - v_plankton,
           upgrades = v_upgrades
     where channel_id = p_channel_id
       and user_id = p_user_id;

    return jsonb_build_object(
        'ok', true,
        'pearls', round(v_state.pearls - v_cost, 2),
        'plankton', round(v_state.plankton - v_plankton, 2),
        'balance', v_balance - v_gold,
        'upgrades', public.aquarium_aq_upgrades(v_upgrades)
    );
end $$;

comment on function public.aquarium_aq_upgrade(bigint, bigint, text) is
    'Покупает уровень улучшения за жемчуг и золото; цены и максимум берутся из aquarium_aq_upgrades.';

-- ---------------------------------------------------------------------------
-- Места в аквариуме: базовые 10 и до 20 докупленных (потолок 30 рыб).
-- Цена растёт с каждым местом — место остаётся долгой целью, но достижимой.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_slot_max()
returns integer
language sql
immutable
set search_path = public
as $$
    select 20;
$$;

comment on function public.aquarium_aq_slot_max() is
    'Сколько дополнительных мест можно купить сверх базовых 10 (потолок 30 рыб).';

create or replace function public.aquarium_aq_slot_cost(p_slots integer)
returns bigint
language sql
immutable
set search_path = public
as $$
    select round(
        500 * power(1.15::numeric, greatest(0, coalesce(p_slots, 0)))
    )::bigint;
$$;

comment on function public.aquarium_aq_slot_cost(integer) is
    'Цена следующего места в жемчуге: 500 × 1.15^куплено, округлённо до целого.';

-- ---------------------------------------------------------------------------
-- Обмен жемчуга на золото: 10 золота за 1 жемчуг, не больше 50000 золота
-- в сутки на игрока. Счётчик — exchange_gold/exchange_day в aquarium_state.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_exchange_rate()
returns integer
language sql
immutable
set search_path = public
as $$
    select 10;
$$;

comment on function public.aquarium_aq_exchange_rate() is
    'Сколько золота даёт 1 жемчуг при обмене.';

create or replace function public.aquarium_aq_exchange_cap()
returns integer
language sql
immutable
set search_path = public
as $$
    select 50000;
$$;

comment on function public.aquarium_aq_exchange_cap() is
    'Суточный потолок обмена жемчуга на золото на игрока.';

-- ---------------------------------------------------------------------------
-- Покупка одного дополнительного места за жемчуг.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_buy_slot(
    p_channel_id bigint,
    p_user_id    bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_state aquarium_state%rowtype;
    v_slots integer;
    v_max   integer := public.aquarium_aq_slot_max();
    v_cost  bigint;
begin
    if p_channel_id is null or p_user_id is null then
        return jsonb_build_object('ok', false, 'code', 'bad_request');
    end if;

    perform public.aquarium_aq_tick(p_channel_id, p_user_id);

    select * into v_state
      from aquarium_state
     where channel_id = p_channel_id
       and user_id = p_user_id
       for update;

    select p.aquarium_extra_slots
      into v_slots
      from players p
     where p.channel_id = p_channel_id
       and p.user_id = p_user_id
       for update;

    if not found then
        return jsonb_build_object('ok', false, 'code', 'no_player');
    end if;

    v_slots := coalesce(v_slots, 0);

    if v_slots >= v_max then
        return jsonb_build_object(
            'ok', false, 'code', 'max_slots',
            'slots', v_slots,
            'max', v_max,
            'pearls', round(v_state.pearls, 2)
        );
    end if;

    v_cost := public.aquarium_aq_slot_cost(v_slots);

    if v_state.pearls < v_cost then
        return jsonb_build_object(
            'ok', false, 'code', 'no_pearls',
            'cost', v_cost,
            'pearls', round(v_state.pearls, 2),
            'slots', v_slots,
            'max', v_max
        );
    end if;

    update players
       set aquarium_extra_slots = aquarium_extra_slots + 1
     where channel_id = p_channel_id
       and user_id = p_user_id;

    update aquarium_state
       set pearls = pearls - v_cost
     where channel_id = p_channel_id
       and user_id = p_user_id;

    return jsonb_build_object(
        'ok', true,
        'pearls', round(v_state.pearls - v_cost, 2),
        'slots', v_slots + 1,
        'limit', least(30, 10 + v_slots + 1),
        'nextCost', public.aquarium_aq_slot_cost(v_slots + 1),
        'max', v_max
    );
end $$;

comment on function public.aquarium_aq_buy_slot(bigint, bigint) is
    'Покупает одно дополнительное место в аквариуме за жемчуг; цена растёт с каждым местом.';

-- ---------------------------------------------------------------------------
-- Обмен жемчуга на золото с суточным лимитом. p_pearls — сколько жемчуга
-- обмениваем; золото начисляется на players.balance.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_exchange(
    p_channel_id bigint,
    p_user_id    bigint,
    p_pearls     integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_state   aquarium_state%rowtype;
    v_rate    integer := public.aquarium_aq_exchange_rate();
    v_cap     integer := public.aquarium_aq_exchange_cap();
    v_day     date := current_date;
    v_spent   integer;
    v_gold    bigint;
    v_balance integer;
begin
    if p_channel_id is null or p_user_id is null then
        return jsonb_build_object('ok', false, 'code', 'bad_request');
    end if;

    if p_pearls is null or p_pearls <= 0 then
        return jsonb_build_object('ok', false, 'code', 'bad_amount', 'rate', v_rate, 'cap', v_cap);
    end if;

    perform public.aquarium_aq_tick(p_channel_id, p_user_id);

    select * into v_state
      from aquarium_state
     where channel_id = p_channel_id
       and user_id = p_user_id
       for update;

    v_cap := 50000 + 5000 * public.aquarium_aq_level(v_state.upgrades, 'exchange');

    select p.balance into v_balance
      from players p
     where p.channel_id = p_channel_id
       and p.user_id = p_user_id
       for update;

    if not found then
        return jsonb_build_object('ok', false, 'code', 'no_player');
    end if;

    v_spent := case when v_state.exchange_day = v_day then v_state.exchange_gold else 0 end;
    v_gold  := p_pearls::bigint * v_rate;

    if v_gold > v_cap - v_spent then
        return jsonb_build_object(
            'ok', false, 'code', 'limit',
            'rate', v_rate, 'cap', v_cap,
            'spent', v_spent,
            'left', greatest(0, v_cap - v_spent),
            'pearls', round(v_state.pearls, 2),
            'balance', v_balance
        );
    end if;

    if v_state.pearls < p_pearls then
        return jsonb_build_object(
            'ok', false, 'code', 'no_pearls',
            'cost', p_pearls,
            'pearls', round(v_state.pearls, 2),
            'rate', v_rate, 'cap', v_cap
        );
    end if;

    update players
       set balance = balance + v_gold
     where channel_id = p_channel_id
       and user_id = p_user_id;

    update aquarium_state
       set pearls = pearls - p_pearls,
           exchange_day = v_day,
           exchange_gold = (v_spent + v_gold)::integer
     where channel_id = p_channel_id
       and user_id = p_user_id;

    return jsonb_build_object(
        'ok', true,
        'pearls', round(v_state.pearls - p_pearls, 2),
        'balance', v_balance + v_gold,
        'gold', v_gold,
        'spent', v_spent + v_gold,
        'left', greatest(0, v_cap - v_spent - v_gold),
        'rate', v_rate,
        'cap', v_cap
    );
end $$;

comment on function public.aquarium_aq_exchange(bigint, bigint, integer) is
    'Обменивает жемчуг на золото по курсу 10:1 с суточным лимитом 50000 золота.';

-- ============================================================================
-- Публичные обёртки для бота (service_role).
-- ============================================================================

create or replace function public.aquarium_settle(
    p_channel_id bigint,
    p_user_id    bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
    if coalesce(auth.role(), '') <> 'service_role' then
        raise exception 'aquarium_settle доступна только боту' using errcode = '42501';
    end if;

    if p_channel_id is null or p_user_id is null then
        return jsonb_build_object('ok', false, 'code', 'bad_request');
    end if;

    perform public.aquarium_aq_tick(p_channel_id, p_user_id);
    return public.aquarium_aq_json(p_channel_id, p_user_id);
end $$;

comment on function public.aquarium_settle(bigint, bigint) is
    'Бот: начисляет производство и отдаёт состояние аквариума.';

revoke all on function public.aquarium_settle(bigint, bigint) from public, anon, authenticated;
grant execute on function public.aquarium_settle(bigint, bigint) to service_role;

-- ---------------------------------------------------------------------------

create or replace function public.aquarium_feed(
    p_channel_id bigint,
    p_user_id    bigint,
    p_name       text default null
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
    if coalesce(auth.role(), '') <> 'service_role' then
        raise exception 'aquarium_feed доступна только боту' using errcode = '42501';
    end if;

    return public.aquarium_aq_feed(p_channel_id, p_user_id, p_name);
end $$;

comment on function public.aquarium_feed(bigint, bigint, text) is
    'Бот: кормит рыбу в аквариуме за планктон; возвращает остаток планктона и результат.';

revoke all on function public.aquarium_feed(bigint, bigint, text) from public, anon, authenticated;
grant execute on function public.aquarium_feed(bigint, bigint, text) to service_role;

-- ---------------------------------------------------------------------------

create or replace function public.aquarium_upgrade(
    p_channel_id bigint,
    p_user_id    bigint,
    p_upgrade    text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
begin
    if coalesce(auth.role(), '') <> 'service_role' then
        raise exception 'aquarium_upgrade доступна только боту' using errcode = '42501';
    end if;

    return public.aquarium_aq_upgrade(p_channel_id, p_user_id, p_upgrade);
end $$;

comment on function public.aquarium_upgrade(bigint, bigint, text) is
    'Бот: покупает улучшение аквариума за жемчуг и золото.';

revoke all on function public.aquarium_upgrade(bigint, bigint, text) from public, anon, authenticated;
grant execute on function public.aquarium_upgrade(bigint, bigint, text) to service_role;

-- ============================================================================
-- Публичные обёртки для кабинета (authenticated): владелец — из auth.uid(),
-- клиент не присылает user_id.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- Владелец из Supabase Auth: один разбор для всех функций кабинета.
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_aq_user()
returns bigint
language plpgsql
stable
security definer
set search_path = public
as $$
declare
    v_user bigint;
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

    return v_user;
end $$;

comment on function public.aquarium_aq_user() is
    'ID игрока для кабинета по auth.uid(); используется обёртками aquarium_cabinet_*.';

-- ---------------------------------------------------------------------------

create or replace function public.aquarium_cabinet_status(p_channel_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user bigint;
begin
    v_user := public.aquarium_aq_user();

    perform public.aquarium_aq_tick(p_channel_id, v_user);
    return public.aquarium_aq_json(p_channel_id, v_user);
end $$;

comment on function public.aquarium_cabinet_status(bigint) is
    'Кабинет: состояние своего аквариума с начислением производства.';

revoke all on function public.aquarium_cabinet_status(bigint) from public, anon;
grant execute on function public.aquarium_cabinet_status(bigint) to authenticated;

-- ---------------------------------------------------------------------------

create or replace function public.aquarium_cabinet_feed(
    p_channel_id  bigint,
    p_aquarium_id bigint
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user   bigint;
    v_result jsonb;
begin
    v_user := public.aquarium_aq_user();
    v_result := public.aquarium_aq_feed(p_channel_id, v_user, null, p_aquarium_id);
    if coalesce((v_result ->> 'ok')::boolean, false) then
        v_result := v_result || public.aquarium_cabinet_bundle(p_channel_id, v_user);
    end if;
    return v_result;
end $$;

comment on function public.aquarium_cabinet_feed(bigint, bigint) is
    'Кабинет: кормит свою рыбу по aquarium.id.';

revoke all on function public.aquarium_cabinet_feed(bigint, bigint) from public, anon;
grant execute on function public.aquarium_cabinet_feed(bigint, bigint) to authenticated;

-- ---------------------------------------------------------------------------

create or replace function public.aquarium_cabinet_upgrade(
    p_channel_id bigint,
    p_upgrade    text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user   bigint;
    v_result jsonb;
begin
    v_user := public.aquarium_aq_user();
    v_result := public.aquarium_aq_upgrade(p_channel_id, v_user, p_upgrade);
    if coalesce((v_result ->> 'ok')::boolean, false) then
        v_result := v_result || public.aquarium_cabinet_bundle(p_channel_id, v_user);
    end if;
    return v_result;
end $$;

comment on function public.aquarium_cabinet_upgrade(bigint, text) is
    'Кабинет: покупает улучшение своего аквариума за жемчуг и золото.';

revoke all on function public.aquarium_cabinet_upgrade(bigint, text) from public, anon;
grant execute on function public.aquarium_cabinet_upgrade(bigint, text) to authenticated;

-- ---------------------------------------------------------------------------

create or replace function public.aquarium_cabinet_buy_slot(p_channel_id bigint)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user   bigint;
    v_result jsonb;
begin
    v_user := public.aquarium_aq_user();
    v_result := public.aquarium_aq_buy_slot(p_channel_id, v_user);
    if coalesce((v_result ->> 'ok')::boolean, false) then
        v_result := v_result || public.aquarium_cabinet_bundle(p_channel_id, v_user);
    end if;
    return v_result;
end $$;

comment on function public.aquarium_cabinet_buy_slot(bigint) is
    'Кабинет: покупает дополнительное место в своём аквариуме за жемчуг.';

revoke all on function public.aquarium_cabinet_buy_slot(bigint) from public, anon;
grant execute on function public.aquarium_cabinet_buy_slot(bigint) to authenticated;

-- ---------------------------------------------------------------------------

create or replace function public.aquarium_cabinet_exchange(
    p_channel_id bigint,
    p_pearls    integer
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
    v_user   bigint;
    v_result jsonb;
begin
    v_user := public.aquarium_aq_user();
    v_result := public.aquarium_aq_exchange(p_channel_id, v_user, p_pearls);
    if coalesce((v_result ->> 'ok')::boolean, false) then
        v_result := v_result || public.aquarium_cabinet_bundle(p_channel_id, v_user);
    end if;
    return v_result;
end $$;

comment on function public.aquarium_cabinet_exchange(bigint, integer) is
    'Кабинет: обменивает жемчуг своего аквариума на золото с суточным лимитом.';

revoke all on function public.aquarium_cabinet_exchange(bigint, integer) from public, anon;
grant execute on function public.aquarium_cabinet_exchange(bigint, integer) to authenticated;

-- ---------------------------------------------------------------------------
-- Перенос рыбы из инвентаря в аквариум из кабинета (тело из шагов 73/77).
-- Возвращает готовое состояние аквариума и обновлённый инвентарь.
-- ---------------------------------------------------------------------------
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
    v_limit     integer;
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

    perform public.aquarium_aq_tick(p_channel_id, v_user);

    v_limit := public.aquarium_limit(p_channel_id, v_user);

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
           )
           || public.aquarium_cabinet_bundle(p_channel_id, v_user)
           || jsonb_build_object('inventory', public.my_inventory(p_channel_id));
end $$;

comment on function public.aquarium_add_item(bigint, bigint) is
    'Кабинет: переносит одну рыбу из инвентаря в аквариум; предел из aquarium_limit; возвращает состояние аквариума и инвентарь.';

revoke all on function public.aquarium_add_item(bigint, bigint) from public, anon;
grant execute on function public.aquarium_add_item(bigint, bigint) to authenticated;

-- ---------------------------------------------------------------------------
-- Возврат рыбы из аквариума в инвентарь (тело из шагов 73/76).
-- Возвращает готовое состояние аквариума и обновлённый инвентарь.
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
    v_upgrades  jsonb;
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

    select coalesce(nullif(v_row.meta->>'name', ''), it.name, v_row.item_id)
      into v_display
      from items it
     where it.id = v_row.item_id;

    select upgrades into v_upgrades
      from aquarium_state
     where channel_id = p_channel_id
       and user_id = v_user;

    if v_row.added_at + (public.aquarium_aq_lock_hours(v_upgrades) * interval '1 hour') > now() then
        return jsonb_build_object(
            'ok',      false,
            'code',    'locked',
            'name',    coalesce(v_display, v_row.item_id),
            'item_id', v_row.item_id
        );
    end if;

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

    return jsonb_build_object(
               'ok',           true,
               'name',         coalesce(v_display, v_row.item_id),
               'item_id',      v_row.item_id,
               'inventory_id', v_inventory,
               'count',        v_count
           )
           || public.aquarium_cabinet_bundle(p_channel_id, v_user)
           || jsonb_build_object('inventory', public.my_inventory(p_channel_id));
end $$;

comment on function public.aquarium_remove_item(bigint, bigint) is
    'Кабинет: возвращает одну свою рыбу из аквариума в инвентарь; рыба заблокирована 12 часов после добавления; возвращает состояние аквариума и инвентарь.';

revoke all on function public.aquarium_remove_item(bigint, bigint) from public, anon;
grant execute on function public.aquarium_remove_item(bigint, bigint) to authenticated;

-- ---------------------------------------------------------------------------
-- Предел рыб для бота и кабинета: 10 базовых + купленные места, не больше 30.
-- Перекрывает версию из шага 77 (тела функций держим в rpc/ и применяем заново).
-- ---------------------------------------------------------------------------
create or replace function public.aquarium_limit(
    p_channel_id bigint,
    p_user_id    bigint default null
)
returns integer
language sql
stable
security definer
set search_path = public
as $$
    select least(
        30,
        10 + coalesce((
            select p.aquarium_extra_slots
              from players p
             where p.channel_id = p_channel_id
               and p.user_id = p_user_id
        ), 0)
    );
$$;

comment on function public.aquarium_limit(bigint, bigint) is
    'Предел рыб игрока: 10 базовых + купленные players.aquarium_extra_slots, не больше 30.';

-- ---------------------------------------------------------------------------
-- Внутренние функции не вызываются снаружи: только из security definer-обёрток.
-- ---------------------------------------------------------------------------
revoke all on function public.aquarium_aq_stage(integer) from public, anon, authenticated;
revoke all on function public.aquarium_aq_feed_cost(text) from public, anon, authenticated;
revoke all on function public.aquarium_aq_plankton(text) from public, anon, authenticated;
revoke all on function public.aquarium_aq_is_trophy(jsonb) from public, anon, authenticated;
revoke all on function public.aquarium_aq_fish_type(jsonb) from public, anon, authenticated;
revoke all on function public.aquarium_aq_fish_stage(jsonb) from public, anon, authenticated;
revoke all on function public.aquarium_aq_fish_pearl_units(jsonb, text) from public, anon, authenticated;
revoke all on function public.aquarium_aq_pearl_coef(text) from public, anon, authenticated;
revoke all on function public.aquarium_aq_next(integer) from public, anon, authenticated;
revoke all on function public.aquarium_aq_weight_stage(numeric, numeric, numeric) from public, anon, authenticated;
revoke all on function public.aquarium_aq_total_stage(integer, integer) from public, anon, authenticated;
revoke all on function public.aquarium_aq_total_next(integer, integer) from public, anon, authenticated;
revoke all on function public.aquarium_aq_level(jsonb, text) from public, anon, authenticated;
revoke all on function public.aquarium_aq_upgrades(jsonb) from public, anon, authenticated;
revoke all on function public.aquarium_aq_json(bigint, bigint) from public, anon, authenticated;
revoke all on function public.aquarium_aq_tick(bigint, bigint) from public, anon, authenticated;
revoke all on function public.aquarium_aq_feed(bigint, bigint, text, bigint) from public, anon, authenticated;
revoke all on function public.aquarium_aq_upgrade(bigint, bigint, text) from public, anon, authenticated;
revoke all on function public.aquarium_aq_slot_max() from public, anon, authenticated;
revoke all on function public.aquarium_aq_slot_cost(integer) from public, anon, authenticated;
revoke all on function public.aquarium_aq_exchange_rate() from public, anon, authenticated;
revoke all on function public.aquarium_aq_exchange_cap() from public, anon, authenticated;
revoke all on function public.aquarium_aq_buy_slot(bigint, bigint) from public, anon, authenticated;
revoke all on function public.aquarium_aq_exchange(bigint, bigint, integer) from public, anon, authenticated;
revoke all on function public.aquarium_aq_user() from public, anon, authenticated;
