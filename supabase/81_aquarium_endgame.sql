-- Проверка порядка: файл применяется один раз и только после предыдущих шагов.
select assert_migration('81_aquarium_endgame.sql');

-- ============================================================================
-- Шаг 81: эндгейм-стоки жемчуга — места в аквариуме и обмен на золото.
--
-- После прокачки всех улучшений жемчуг копился без применения. Теперь у него
-- два стока:
--   * дополнительные места в аквариуме — покупаются за жемчуг, цена растёт
--     с каждым купленным местом (игрок + канал, колонка
--     players.aquarium_extra_slots из шага 77, потолок 100 рыб);
--   * обмен жемчуга на золото с суточным лимитом — счётчики живут здесь,
--     чтобы лимит нельзя было обойти повторными вызовами.
--
-- Тела функций — supabase/rpc/aquarium_progression.sql:
--   бот:     aquarium_aq_slot_cost, aquarium_aq_buy_slot, aquarium_aq_exchange;
--   кабинет: aquarium_cabinet_buy_slot, aquarium_cabinet_exchange.
-- ============================================================================

alter table public.aquarium_state
    -- Сколько золота уже получено обменом за текущие сутки.
    add column if not exists exchange_gold integer not null default 0
        check (exchange_gold >= 0),
    -- Дата, к которой относится exchange_gold; новый день начинает счёт заново.
    add column if not exists exchange_day date;

comment on column public.aquarium_state.exchange_gold is
    'Сколько золота получено обменом жемчуга за exchange_day; лимит — 50000 в сутки.';
comment on column public.aquarium_state.exchange_day is
    'Сутки, к которым относится exchange_gold; при новом дне счётчик обнуляется.';

-- Отметка в учёте миграций: повторный запуск этого файла будет остановлен.
select register_migration('81_aquarium_endgame.sql');
