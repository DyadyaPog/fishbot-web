# SQL-шаги базы

Все файлы можно применять вручную в **Supabase → SQL Editor**, по одному, сверху
вниз, или одной командой через runner. Каждый шаг начинается с
`assert_migration(...)` и заканчивается `register_migration(...)`:
повторный запуск применённого файла падает с сообщением, а не откатывает новые функции.

## Автоматический прогон

```bash
cd fishBot-web
node scripts/migrate.mjs --status           # что применено, что ждёт
node scripts/migrate.mjs                    # применить неприменённые шаги
node scripts/migrate.mjs --dry              # только показать список
```

`package.json` в этом проекте в `.gitignore` (сборки нет), поэтому скрипты
запускаются файлом, а не через `npm run`. Для runner нужен пакет `postgres`:
`npm install postgres`.

Скрипт `scripts/migrate.mjs` берёт `DATABASE_URL` из окружения или из `.env`
бота, сначала повторно выполняет `00_schema_migrations.sql` (он освежает
`migration_order`), затем применяет остальные шаги по `idx` и после них — все
`supabase/rpc/*.sql`. Файл, которого нет в `migration_order`, скрипт остановит:
сначала добавьте строку в `00_schema_migrations.sql`. Чеклист ниже остаётся для
ручного SQL Editor.

Локальная база сейчас — Supabase в Docker (`supabase start`): PostgreSQL 17 на
`127.0.0.1:5432`/`6543`, Studio — `http://127.0.0.1:54323`. Это и есть база сайта:
кабинет и бот работают с ней же, отдельной рабочей базы нет.
Read-only проверка без записи — `cd fishBot && npm run db:check` (миграции, ключевые RPC, RLS и Realtime-публикация; секреты не
печатает). Даже режим `--status`
перечитывает `00_schema_migrations.sql` и обновляет `migration_order`, поэтому для
проверки без записи смотрите `schema_migrations` и `migration_order` обычными
`SELECT` в Studio.

## Тела функций: `supabase/rpc/`

Номерной шаг нужен только для DDL: таблицы, колонки, индексы, гранты, RLS.
Тела SQL-функций держим в `supabase/rpc/*.sql` и применяем повторно
(`create or replace`): правка `buy_item` или `sell_all_loot` больше не требует
нового номера. Правило «применённый файл не переписываем» остаётся для шагов
`NN_*.sql`; функции же перечитываются из `rpc/` при каждом `db:migrate`.
Например, `rpc/sell_lock.sql` — замок продажи рыбы (`meta.sell_locked`,
`set_sell_locked`) и проверка замка в `sell_item`, `sell_all_loot`
и `inventory_sell_prices`. `rpc/inventory.sql` — `my_inventory`: инвентарь
кабинета одним ответом (данные предмета, цена продажи, замок, параметры
экземпляра) без `items_public` и без второго запроса за ценами.
`rpc/channel.sql` — `my_channel`: всё состояние канала для вкладок профиля,
коллекции, аквариума и инвентаря одним ответом. `rpc/shop.sql` — `shop_items`,
`my_shop` (витрина, платные расходники и окно магазина артефактов), `artifact_shop_status` (статус и ближайшее открытие по расписанию), `set_artifact_shop_window` (ручное окно), `buy_artifact` и `admin_save_artifact_shop_schedule`.
`rpc/collection.sql` — `my_collection` (пойманные виды рыбы и сокровищ, диапазон цены,
счётчики по редкостям). `rpc/aquarium_progression.sql` — прогресс, кормление,
улучшения, покупка мест, обмен жемчуга и перенос рыбы между инвентарём и аквариумом.

## Порядок

| # | Файл | Что создаёт |
|---|---|---|
| R | `00_reset_db.sql` | **только для полного пересоздания**: сносит схему `public` целиком и возвращает права |
| 0 | `00_schema_migrations.sql` | учёт шагов: `schema_migrations`, `migration_order`, `assert/register_migration` |
| 0b | `00b_backfill_migrations.sql` | отмечает уже существующие шаги (по фактическому наличию объектов) |
| 1 | `01_items.sql` | таблица `items` |
| 2 | `02_items_seed.sql` | справочник предметов (повторяемый) |
| 3 | `03_channels.sql`, `03_channels_seed.sql` | каналы и их строки |
| 4 | `04_accounts.sql` | связка Twitch ID ↔ Supabase Auth |
| 5 | `05_players.sql`, `05_check_levels.sql` | игроки по каналам, функции уровня, проверка порогов |
| 6 | `06_inventory.sql` | инвентарь |
| 7 | `07_catches.sql` | журнал уловов |
| 8 | `08_events.sql` | события |
| 9 | `09_views.sql` | `my_channels` |
| 10 | `10_rls.sql` | RLS, `claim_profile`, `equip_item`/`unequip_item` |
| 13 | `13_chances.sql` | `player_chances` |
| 14 | `14_chances_refresh.sql` | запросы на пересчёт шансов |
| 15 | `15_artifact_cleanse.sql` | каталог артефактов и очистка |
| 16 | `16_artifact_catalog_grants.sql` | права на каталог (повторяемый) |
| 18 | `18_admin_grant_artifact.sql` | админская выдача артефакта |
| 20 | `20_buy_item.sql` | покупка снаряжения, выдача предметов |
| 21 | `21_repair.sql` | ремонт снаряжения |
| 23 | `23_shop_state.sql` | окно магазина артефактов и покупка: `buy_artifact_impl` + гейт в `buy_artifact` |
| 24 | `24_hardening.sql` | лимиты, журнал админки, RLS `shop_state`, рейтинг без Twitch ID, блокировки экипировки |
| 25 | `25_items_public.sql` | вьюха `items_public`, таблица `items` закрыта |
| 27 | `27_equipment_modifiers.sql` | модификаторы снаряжения в `items` |
| 28 | `28_shop_items_modifiers.sql` | витрина отдаёт модификаторы снаряжения |
| 29 | `29_fish_collection.sql` | `image_path` в `items` и вьюхе `items_public` |
| 32 | `32_sell_bot_event.sql` | правила продажи (`sell_price_of`, `inventory_sell_prices`) и `sell_item`; из бота — одно агрегированное событие |
| 35 | `35_add_item_to_inventory.sql` | атомарная вставка или увеличение стака предмета |
| 36 | `36_update_balance_increment_stats.sql` | атомарный баланс и статистика |
| 38 | `38_extra_indexes.sql` | дополнительные индексы под горячие запросы |
| 46 | `46_bot_access_and_hardening.sql` | доступ бота: стример подключает бота, админ-панель управляет каналом и баном, значок `channel:bot`, Twitch ID из `auth.identities`; кабинет читает из `channels` только публичные колонки |
| 47 | `47_bot_badge_rpc_hardening.sql` | закрывает `request_bot_badge_access` для `authenticated`: bot_badge-поля пишет только `service_role` (Edge Function twitch-badge); кабинет теряет write-права на `channels` |
| 48 | `48_bot_joined_at_cleanup.sql` | бан канала очищает `bot_joined_at`: после разблокировки кабинет не показывает старое время входа |
| 49 | `49_bot_heartbeat.sql` | `bot_heartbeat` + RPC `bot_heartbeat()`: бот раз в минуту отмечает, что запущен, кабинет показывает, на связи ли он |
| 50 | `50_player_feedback.sql` | отзывы игроков: таблица `player_feedback`, RPC `submit_player_feedback` с проверкой автора, канала, длины и лимитов |
| 52 | `52_fix_search_path.sql` | закрепление `search_path` для функций артефактов |
| 53 | `53_bot_channel_default_blocked.sql` | новая заявка на бота по умолчанию заблокирована (включая существующие строки канала) |
| 55 | `55_abyss.sql` | эндгейм «Бездна»: сезоны и лестница, прогресс, осколки, журнал нырков, view статистики |
| 56 | `56_abyss_channel_config.sql` | настройки Бездны на канал: отличия от `abyss.json` |
| 57 | `57_zombie_write_idempotency.sql` | идемпотентность записей по `msg.id`: повтор не начисляет XP/уловы и не изнашивает снаряжение |
| 59 | `59_processed_message_actions_cleanup.sql` | очистка ключей идемпотентности старше 30 дней (`cleanup_processed_message_actions`) |
| 60 | `60_player_catch_history.sql` | история уловов (счётчики и доход), `record_catch`, `my_caught_fish_ids`, `get_dashboard_stats`, чистка `catches` старше 30 дней |
| 62 | `62_events_retention.sql` | очистка журнала `events` старше 30 дней (`cleanup_events`) |
| 63 | `63_player_buffs.sql` | временные баффы расходников: таблица `player_buffs`, RPC `use_buff_consumable` (одна активная группа), `cleanup_player_buffs` |
| 64 | `64_leviathan.sql` | событие канала «Левиафан»: `leviathan_hunts`, `leviathan_damage`, `leviathan_line_damage` |
| 65 | `65_sell_all_loot.sql` | массовая продажа: `sell_all_loot` продаёт всю обычную рыбу и сокровища одной транзакцией (кроме уникальных и тайных) |
| 66 | `66_decrease_durability_amount.sql` | `decrease_durability` получает `p_amount`: износ снаряжения порциями (удар Левиафана снимает несколько единиц прочности) |
| 67 | `67_cast_pipeline.sql` | конвейер заброса: `ensure_player`, `cast_bundle`, `resolve_cast` — одно чтение и одна запись на заброс; перечисленные выше RPC не меняются |
| 68 | `68_sell_all_loot_counters.sql` | `sell_all_loot` считает `skipped` в порядке `sell.command.js`: сначала уникальные, тайные — из остатка |
| 69 | `69_sell_all_loot_instance_unique.sql` | `sell_all_loot` признаёт уникальность и по `meta.unique` экземпляра: уникальная рыба не продаётся, даже если справочник `items` отстал |
| 70 | `70_query_bundles.sql` | парные чтения команд: `leviathan_state_json`, `fish_prepare`, `abyss_status` — `!fish`, `!бездна`, `!вниз` и `!всплыть` обходятся одним запросом вместо четырёх–семи (настройки канала приходят внутри состояния Левиафана, дважды не передаются) |
| 71 | `71_sell_items_batch.sql` | `sell_items_batch`: `!sell [название]` продаёт все подходящие строки одной транзакцией вместо вызова `sell_item` на каждую |
| 72 | `72_command_bundles.sql` | `cleanse_artifact_bundle` (ответ очистки сразу содержит обновлённую строку инвентаря), `admin_adjust_balance` (порог 0 в одной транзакции), `repair_items` (ремонт списка одной транзакцией) и `inventory_view` (инвентарь с ценами, игрок и баффы одним ответом) — `!очистить`, `!обезжирить`, `!repair` и `!инвентарь` без лишних запросов |
| 73 | `73_aquarium.sql` | аквариум канала: таблица `aquarium` (до 10 рыб, каждая рыба — своя строка без `quantity`, тип поведения лежит в `meta.fish_type`) и RPC `aquarium_add`/`aquarium_remove`/`aquarium_list` (бот) плюс `aquarium_add_item`/`aquarium_remove_item` (кабинет, по `auth.uid()`) — рыба переезжает из инвентаря и обратно одной транзакцией |
| 75 | `75_announcements.sql` | объявления на канал и общие для всех: таблица `announcements`, RLS, Realtime; активность по времени или до отметки «выполнено» админом; тип/серьёзность `type` (info/notice/warning/critical); сообщение при завершении: `completion_message`, `completion_broadcast_all`, `completion_sent_at` |
| 76 | `76_aquarium_lock.sql` | 12-часовой кулдаун на рыбу в аквариуме: колонка `added_at`, проверка в `aquarium_remove`/`aquarium_remove_item` (код `locked`) — недавно запущенную рыбу нельзя выловить и пометить |
| 77 | `77_aquarium_limit.sql` | предел рыб на игрока: колонка `players.aquarium_extra_slots` (купленные слоты, покупка — позже) и базовые 10 в функции `aquarium_limit`; `aquarium_add` больше не принимает лимит аргументом, `aquarium_add_item` берёт его из базы; кабинет тогда получал число через `aquarium_capacity`, а сейчас — из `my_channel` (`aquarium_state.limit`) |
| 78 | `78_unique_occupancy.sql` | занятость уникальных рыб канала — в том же ответе `fish_prepare` (`unique_occupied`): проверяются `inventory` и `aquarium` по списку id из конфига бота, второго запроса `hasInventoryItem` на заброс больше нет |
| 80 | `80_aquarium_progression.sql` | жизнь аквариума без престижа: таблица `aquarium_state` (планктон, жемчуг, сытость, улучшения, время расчёта), RLS на чтение своих данных; прогресс рыбы — в `aquarium.meta.aq`; RPC `aquarium_settle`/`aquarium_feed`/`aquarium_upgrade` для бота и `aquarium_cabinet_status`/`aquarium_cabinet_feed`/`aquarium_cabinet_upgrade` для кабинета |
| 81 | `81_aquarium_endgame.sql` | эндгейм-стоки жемчуга: счётчики `exchange_gold`/`exchange_day` в `aquarium_state` для обмена на золото с суточным лимитом; доп. места в аквариуме покупаются за жемчуг через `players.aquarium_extra_slots` (базовые 10 мест, докупается до 20, потолок 30 рыб); RPC `aquarium_aq_buy_slot`/`aquarium_aq_exchange` и обёртки `aquarium_cabinet_buy_slot`/`aquarium_cabinet_exchange` |
| 82 | `82_custom_twitch_provider.sql` | вход через свой Twitch-провайдер `custom:twitch` без почты: `bot_caller_twitch` и `claim_profile` принимают и `twitch`, и `custom:twitch` (старые аккаунты работают) |
| 83 | `83_twitch_relink.sql` | перенос привязки `accounts.auth_id` на новый вход, если у старого входа тот же Twitch ID от другого провайдера — убирает ошибку «Twitch ID уже привязан к другому аккаунту» после смены провайдера |
| 84 | `84_aquarium_trophy_type.sql` | тип рыбы «трофей»: уникальная тайная рыба даёт свои 30 💎/ч без тип/стадии, общие бонусы аквариума действуют; вес всегда одинаковый |
| 85 | `85_aquarium_trophy_feed.sql` | трофей нельзя кормить: `aquarium_aq_feed` возвращает `not_feedable`, планктон не тратится (бот и кабинет получают тот же отказ) |
| 86 | `86_hidden_limits.sql` | предел копий тайной рыбы на канале: `fish_prepare` получает список тайных id и возвращает `item_counts` (`{"iuy_tail": 3}`) — число по `inventory` и `aquarium` одним чтением; `unique: true` у рыбы по-прежнему даёт одну копию |
| 87 | `87_trophy_midwater.sql` | тип трофея переименован: `trophy` → `trophy_midwater` (тайная или уникальная рыба). Тела функций — `rpc/aquarium_progression.sql`: 30 💎/ч, кормление запрещено, пятый тип не считается обычным |
| 88 | `88_fish_details.sql` | вес, тип рыбы и `sprite_path` в `items` |
| 89 | `89_fish_details_private.sql` | `items_public` больше не отдаёт цену, вес и тип рыбы: их получает только владелец улова через `my_caught_fish_stats` |
| 90 | `90_fish_catalog_private.sql` | `items_public` больше не содержит рыб: имя, редкость и картинка приходят только для пойманных видов; `fish_species_total` отдаёт общее число видов, `fish_species_rarity_totals` — число по редкостям |
| 91 | `91_hidden_player_unique.sql` | одна копия вида тайной рыбы на игрока: `fish_prepare` возвращает ещё `player_item_counts` (`{"iuy_tail": 1}`) — число по `inventory` и `aquarium` самого игрока; предел канала из шага 86 не меняется |
| 92 | `92_hidden_player_guard.sql` | защита в базе: триггеры на `inventory` и `aquarium` не дают записать вторую копию тайной рыбы игроку (ошибка `23505`), даже в обход бота; перенос той же рыбы между таблицами разрешён по `origin_event_id` + `created_at`, стак тайной рыбы запрещён |
| 93 | `93_realtime_bot_status.sql` | статус бота и сигнал «бот жив» приходят в кабинет по Realtime: чтение своих каналов, поля статуса и `bot_heartbeat`, публикация `channels` и `bot_heartbeat` в Realtime |
| 94 | `94_channels_rls_viewers.sql` | исправление RLS `channels`: зритель с инвентарём снова видит свои каналы (канал виден при наличии строки в `players` или собственного канала стримера) |
| 95 | `95_treasure_collection.sql` | коллекция сокровищ: `image_path` по умолчанию для `kind = 'treasure'`, старые рыбные RPC коллекции удалены; одна RPC `my_collection` (тело — `rpc/collection.sql`) отдаёт рыбу и сокровища |
| 96 | `96_price_range.sql` | диапазон цены для карточек коллекции: колонки `min_price` и `max_price` в `items`; значения пишет синхронизация каталога бота при старте |
| 97 | `97_close_treasures_public.sql` | `items_public` больше не содержит сокровищ: данные пойманных сокровищ для коллекции и инвентаря отдаёт `my_collection`, как для рыб |
| 98 | `98_realtime_player_chances.sql` | шансы улова после `request_chances_refresh` приходят в кабинет по Realtime: `player_chances` добавлена в публикацию `supabase_realtime` вместо опроса каждые 2 секунды |
| 99 | `99_treasure_image_urls.sql` | `items.image_path` для сокровищ — полный URL картинки по id, как у рыб |
| 100 | `100_treasure_bucket.sql` | отдельный бакет сокровищ: `items.image_path` смотрит в `treasure-images` вместо `fish-images-full` |
| 101 | `101_artifact_shop_schedule.sql` | расписание магазина артефактов в базе: таблица `artifact_shop_schedule` (время суток или каждые N часов с задержкой), `shop_state.schedule_ignored_before` для ручного закрытия; статус считает `artifact_shop_status` из `rpc/shop.sql` |
| 102 | `102_consumable_shop.sql` | расходники с ценой в обычном магазине: `buy_item` и `buy_item_impl` разрешают покупку `consumable` (без автоэкипировки), стаки складываются |
| 103 | `103_consumable_buffs_web.sql` | использование расходников на сайте: таблица `consumable_buffs` с описанием баффов, RPC `use_consumable(p_inventory_id)` для `authenticated` (проверка владельца, списание предмета, продление/создание `player_buffs`); `my_inventory.usable` |
| 104 | `104_trophy_bottom.sql` | донный трофей из `loot-table.json` в справочнике `items`: тайная рыба `sleepy_cat` с `fish_type = 'trophy_bottom'` (в сцене ходит по дну, кормление запрещено); строка совпадает с сидом и синхронизацией каталога бота |
| 105 | `105_trophy_pearl_100.sql` | бонус трофеев поднят до 100 💎/ч: база жемчуга тайной и уникальной рыбы (`trophy_midwater`) в `aquarium_aq_json` и `aquarium_aq_tick` — 100 вместо 30; тела функций — `rpc/aquarium_progression.sql` |
| 106 | `106_aquarium_pearl_units.sql` | вклад одной рыбы в жемчуг вынесен в одну функцию `aquarium_aq_fish_pearl_units` (трофей 100, остальные — редкость × тип × стадия); `aquarium_aq_json` и `aquarium_aq_tick` вызывают её; схема не меняется, тело — `rpc/aquarium_progression.sql` |
| 107 | `107_aquarium_trophy_types.sql` | признак трофея отделён от типа: `aquarium_aq_is_trophy` (hidden/unique) запрещает кормление, `aquarium_aq_fish_type` сохраняет трофейный тип (`trophy_midwater`, `trophy_bottom`), `aquarium_aq_trophy_pearl_base` задаёт базу жемчуга по типу; `typeEffects` отдаёт счётчики по каждому трофейному типу (`trophy_midwater`, `trophy_bottom` и любой `trophy_*`) с нулями для типов из конфига; тело прогресса — `rpc/aquarium_progression.sql`, а `aquarium_aq_trophy_pearl_base` — в сгенерированном `rpc/aquarium_00_trophy_types.sql` из `fishBot/src/config/aquarium-trophy-types.js` (`npm run contract:export`) |

Чеклист по порядку — по строке на один запуск в SQL Editor:

Если `00_schema_migrations.sql` уже применялся, для нового шага запустите его
ещё раз: он добавит файл в `migration_order`, иначе `assert_migration` остановится.

```text
00_schema_migrations.sql
01_items.sql
02_items_seed.sql
03_channels.sql
03_channels_seed.sql
04_accounts.sql
05_players.sql
05_check_levels.sql
06_inventory.sql
07_catches.sql
08_events.sql
09_views.sql
10_rls.sql
13_chances.sql
14_chances_refresh.sql
15_artifact_cleanse.sql
16_artifact_catalog_grants.sql
18_admin_grant_artifact.sql
20_buy_item.sql
21_repair.sql
23_shop_state.sql
24_hardening.sql
25_items_public.sql
27_equipment_modifiers.sql
28_shop_items_modifiers.sql
29_fish_collection.sql
32_sell_bot_event.sql
35_add_item_to_inventory.sql
36_update_balance_increment_stats.sql
38_extra_indexes.sql
46_bot_access_and_hardening.sql
47_bot_badge_rpc_hardening.sql
48_bot_joined_at_cleanup.sql
49_bot_heartbeat.sql
50_player_feedback.sql
52_fix_search_path.sql
53_bot_channel_default_blocked.sql
55_abyss.sql
56_abyss_channel_config.sql
57_zombie_write_idempotency.sql
59_processed_message_actions_cleanup.sql
60_player_catch_history.sql
62_events_retention.sql
63_player_buffs.sql
64_leviathan.sql
65_sell_all_loot.sql
66_decrease_durability_amount.sql
67_cast_pipeline.sql
68_sell_all_loot_counters.sql
69_sell_all_loot_instance_unique.sql
70_query_bundles.sql
71_sell_items_batch.sql
72_command_bundles.sql
73_aquarium.sql
75_announcements.sql
76_aquarium_lock.sql
77_aquarium_limit.sql
78_unique_occupancy.sql
80_aquarium_progression.sql
81_aquarium_endgame.sql
82_custom_twitch_provider.sql
83_twitch_relink.sql
84_aquarium_trophy_type.sql
85_aquarium_trophy_feed.sql
86_hidden_limits.sql
87_trophy_midwater.sql
88_fish_details.sql
89_fish_details_private.sql
90_fish_catalog_private.sql
91_hidden_player_unique.sql
92_hidden_player_guard.sql
93_realtime_bot_status.sql
94_channels_rls_viewers.sql
95_treasure_collection.sql
96_price_range.sql
97_close_treasures_public.sql
98_realtime_player_chances.sql
99_treasure_image_urls.sql
100_treasure_bucket.sql
101_artifact_shop_schedule.sql
102_consumable_shop.sql
103_consumable_buffs_web.sql
104_trophy_bottom.sql
105_trophy_pearl_100.sql
106_aquarium_pearl_units.sql
107_aquarium_trophy_types.sql
```

`00_reset_db.sql` и `00b_backfill_migrations.sql` в чеклист не входят: первый нужен
только при полном пересоздании, второй — только для базы с уже выполненными шагами.

Шаг 46 — доступ бота: подключение канала стримером, админ-блокировка, значок,
`claim_profile` через `auth.identities` и колоночные гранты `channels`. После него
идут отдельные шаги 47–50: 47 закрывает `request_bot_badge_access` для
`authenticated`, 48 очищает `bot_joined_at` при бане, 49 добавляет `bot_heartbeat`
и RPC `bot_heartbeat()`, 50 — таблицу `player_feedback` и RPC
`submit_player_feedback`. Применяйте их по порядку, как в чеклисте выше.
Перед первым запуском перезапустите `00_schema_migrations.sql`: он регистрирует
применённые файлы и убирает из `migration_order` старые неприменённые записи,
чтобы их нельзя было запустить по ошибке.

Набор сокращён для чистой базы: 21 файл удалён, потому что его содержимое целиком
переписано более поздними шагами. Слияния: 11→60, 12/22/30/54→32, 17→23, 19/26→28,
34→57, 39/40→60, 44→15, 51→38, 61→60; реестр уникальных рыб (31/42/43), legacy-поля
(33), чистка индексов (41), перегрузки записи (58) и разовая починка JSON (45)
чистой базе не нужны. Номера в `migration_order` сохранили исходные значения,
поэтому в списке есть пропуски.

Шаги кабинета `63_player_catch_history_cabinet.sql` и
`64_revert_player_catch_history_cabinet.sql` удалены: первый открывал кабинету
чтение `player_catch_history`, второй сразу его отменял. Вместе они ничего не
создают, поэтому новой базе не нужны. Где они применялись, состояние уже такое
же: прямого доступа к истории уловов нет, коллекция идёт через
`my_caught_fish_ids`. Отметки об их запуске остаются в `schema_migrations`.

Это не шаг `64_leviathan.sql`: у него другой файл, другой `idx` и он живой.
Номера `65…73` в `migration_order` заняты шагами `63_player_buffs`, `64_leviathan`,
`65_sell_all_loot`, `66_decrease_durability_amount`, `67_cast_pipeline`,
`68_sell_all_loot_counters`, `69_sell_all_loot_instance_unique`,
`70_query_bundles`, `71_sell_items_batch`, `72_command_bundles` и `73_aquarium`;
дальше идут `75_announcements`, `76_aquarium_lock`, `77_aquarium_limit`,
`78_unique_occupancy`, `80…102`. Следующий новый шаг берёт `idx` 103.

## Три ситуации

**Новая (пустая) база.** `00` → `01…102` по порядку (чеклист выше), затем тела функций из `rpc/*.sql`. `00b` не нужен.

**Решили начать с нуля.** Сначала `00_reset_db.sql` — он удаляет схему `public`
со всем содержимым и возвращает ей права Supabase, потом `00` → `01…102` и тела функций из `rpc/*.sql`.
Так база гарантированно соответствует файлам, без сверки того, что уже применено.
Данные пропадут; аккаунты Supabase Auth (схема `auth`) остаются, но связка
`accounts` (Twitch ID ↔ auth) создастся заново и её нужно будет заполнить входом в кабинет.

**База уже используется** (часть шагов выполняли когда-то руками). `00` → `00b`:
скрипт смотрит на реальные объекты и отмечает только то, что есть, после чего печатает
таблицу «применён / не применён». Дальше выполняются **только неотмеченные** файлы,
по возрастанию номера. Уже применённые шаги не запускать: `assert_migration` их всё равно
остановит, но лучше не доводить до ошибки.

Не путайте `00b` с «отметить всё»: отсутствующие шаги он не трогает специально —
иначе пропущенный шаг остался бы невыполненным, но закрытым от запуска.

Если разбираться, какие шаги уже сделаны, не хочется — берите `00_reset_db.sql`
и проходите `00` → `01…102` целиком, затем тела функций из `rpc/*.sql`.

## Проверка после запуска

Итоговый запрос: `✓` — на месте, `✗` — шаг не применён или права не те. Пустых `✗`
быть не должно.

```sql
with checks(name, ok) as (values
    ('таблица items',                     to_regclass('public.items') is not null),
    ('таблица channels',                  to_regclass('public.channels') is not null),
    ('таблица accounts',                  to_regclass('public.accounts') is not null),
    ('таблица players',                   to_regclass('public.players') is not null),
    ('колонка players.aquarium_extra_slots', exists (
        select 1
        from information_schema.columns
        where table_schema = 'public'
          and table_name = 'players'
          and column_name = 'aquarium_extra_slots'
    )),
    ('таблица inventory',                 to_regclass('public.inventory') is not null),
    ('таблица aquarium',                  to_regclass('public.aquarium') is not null),
    ('таблица player_catch_history',      to_regclass('public.player_catch_history') is not null),
    ('триггер catches_history_trigger',   exists (
        select 1
        from pg_trigger t
        join pg_class c on c.oid = t.tgrelid
        where c.relname = 'catches'
          and t.tgname = 'catches_history_trigger'
          and not t.tgisinternal
    )),
    ('функция update_balance(...)',       to_regprocedure('public.update_balance(bigint,bigint,integer)') is not null),
    ('функция increment_stats(...)',      to_regprocedure('public.increment_stats(bigint,bigint,integer,integer)') is not null),
    ('функция add_item_to_inventory(...)', to_regprocedure('public.add_item_to_inventory(bigint,bigint,text,public.item_kind,integer,jsonb,text,boolean,boolean)') is not null),
    ('функция decrease_durability(...)',  to_regprocedure('public.decrease_durability(bigint,bigint,boolean,text,integer)') is not null),
    ('функция aquarium_limit(...)',       to_regprocedure('public.aquarium_limit(bigint,bigint)') is not null),
    ('функция aquarium_capacity(...)',    to_regprocedure('public.aquarium_capacity(bigint)') is not null),
    ('cleanup_catches(integer)',          to_regprocedure('public.cleanup_catches(integer)') is not null),
    ('cleanup_events(integer)',           to_regprocedure('public.cleanup_events(integer)') is not null),
    ('cleanup_processed_message_actions(integer)', to_regprocedure('public.cleanup_processed_message_actions(integer)') is not null),
    ('таблица leviathan_hunts',           to_regclass('public.leviathan_hunts') is not null),
    ('таблица leviathan_damage',          to_regclass('public.leviathan_damage') is not null),
    ('leviathan_line_damage(...)',        to_regprocedure('public.leviathan_line_damage(bigint,bigint,integer)') is not null),
    ('ensure_player(bigint,bigint,text)', to_regprocedure('public.ensure_player(bigint,bigint,text)') is not null),
    ('cast_bundle(bigint,bigint)',        to_regprocedure('public.cast_bundle(bigint,bigint)') is not null),
    ('resolve_cast(...)',                 to_regprocedure('public.resolve_cast(bigint,bigint,text,jsonb,jsonb,integer,integer,boolean)') is not null),
    ('таблица catches',                   to_regclass('public.catches') is not null),
    ('таблица events',                    to_regclass('public.events') is not null),
    ('таблица player_chances',            to_regclass('public.player_chances') is not null),
    ('таблица chance_refresh_requests',   to_regclass('public.chance_refresh_requests') is not null),
    ('таблица shop_state',                to_regclass('public.shop_state') is not null),
    ('таблица rate_limits',               to_regclass('public.rate_limits') is not null),
    ('таблица admin_audit_log',           to_regclass('public.admin_audit_log') is not null),
    ('таблица player_feedback',           to_regclass('public.player_feedback') is not null),
    ('вьюха my_channels',                 to_regclass('public.my_channels') is not null),
    ('вьюха channel_ranking',             to_regclass('public.channel_ranking') is not null),
    ('вьюха items_public',                to_regclass('public.items_public') is not null),

    ('claim_profile()',                   to_regprocedure('public.claim_profile()') is not null),
    ('equip_item(bigint,text)',           to_regprocedure('public.equip_item(bigint,text)') is not null),
    ('unequip_item(bigint,text)',         to_regprocedure('public.unequip_item(bigint,text)') is not null),
    ('get_dashboard_stats(bigint)',       to_regprocedure('public.get_dashboard_stats(bigint)') is not null),
    ('my_inventory(bigint)',              to_regprocedure('public.my_inventory(bigint)') is not null),
    ('my_channel(bigint)',                to_regprocedure('public.my_channel(bigint)') is not null),
    ('my_shop(text)',                     to_regprocedure('public.my_shop(text)') is not null),
    ('my_collection(bigint,text)',        to_regprocedure('public.my_collection(bigint,text)') is not null),
    ('sell_price_of(...)',                to_regprocedure('public.sell_price_of(text,public.item_kind,jsonb,integer,timestamptz)') is not null),
    ('inventory_sell_prices(bigint,bigint)', to_regprocedure('public.inventory_sell_prices(bigint,bigint)') is not null),
    ('sell_item(bigint,integer,text)',    to_regprocedure('public.sell_item(bigint,integer,text)') is not null),
    ('sell_all_loot(bigint,bigint,text)', to_regprocedure('public.sell_all_loot(bigint,bigint,text)') is not null),
    ('repair_item(bigint,text)',          to_regprocedure('public.repair_item(bigint,text)') is not null),
    ('repair_cost_of(numeric,numeric,numeric)', to_regprocedure('public.repair_cost_of(numeric,numeric,numeric)') is not null),
    ('cleanse_artifact(bigint,text,text)', to_regprocedure('public.cleanse_artifact(bigint,text,text)') is not null),
    ('shop_items(text)',                  to_regprocedure('public.shop_items(text)') is not null),
    ('buy_item(...7 аргументов)',         to_regprocedure('public.buy_item(text,bigint,bigint,integer,text,text,integer)') is not null),
    ('buy_item_impl(...)',                to_regprocedure('public.buy_item_impl(text,bigint,bigint,integer,text,text,integer)') is not null),
    ('buy_artifact(text,bigint,bigint,text,text)', to_regprocedure('public.buy_artifact(text,bigint,bigint,text,text)') is not null),
    ('buy_artifact_impl(...)',            to_regprocedure('public.buy_artifact_impl(text,bigint,bigint,text,text)') is not null),
    ('admin_grant_artifact(...)',         to_regprocedure('public.admin_grant_artifact(text,bigint,bigint,text,text)') is not null),
    ('admin_grant_item(...)',             to_regprocedure('public.admin_grant_item(text,bigint,bigint,integer,text,text)') is not null),
    ('artifact_shop_open(bigint)',        to_regprocedure('public.artifact_shop_open(bigint)') is not null),
    ('set_artifact_shop_window(bigint,integer)', to_regprocedure('public.set_artifact_shop_window(bigint,integer)') is not null),
    ('log_admin_action(...)',             to_regprocedure('public.log_admin_action(text,bigint,bigint,text,text,jsonb)') is not null),
    ('take_rate_limit(...)',              to_regprocedure('public.take_rate_limit(bigint,text,integer,interval)') is not null),
    ('request_chances_refresh(bigint)',   to_regprocedure('public.request_chances_refresh(bigint)') is not null),
    ('my_bot_channel()',                  to_regprocedure('public.my_bot_channel()') is not null),
    ('request_bot_channel()',             to_regprocedure('public.request_bot_channel()') is not null),
    ('disable_bot_channel()',             to_regprocedure('public.disable_bot_channel()') is not null),
    ('submit_player_feedback(bigint,text)', to_regprocedure('public.submit_player_feedback(bigint,text)') is not null),
    ('channels.bot_status',               exists (select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'channels' and column_name = 'bot_status')),
    ('channels.bot_banned',               exists (select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'channels' and column_name = 'bot_banned')),
    ('admin_set_bot_channel(...)',        to_regprocedure('public.admin_set_bot_channel(bigint,text,boolean)') is not null),
    ('request_bot_badge_access закрыт для authenticated',
        not has_function_privilege('authenticated', 'public.request_bot_badge_access()', 'execute')),
    ('channels закрыт для записи authenticated',
        not has_table_privilege('authenticated', 'public.channels', 'insert')
        and not has_table_privilege('authenticated', 'public.channels', 'update')
        and not has_table_privilege('authenticated', 'public.channels', 'delete')),
    ('channels.bot_badge_at',             exists (select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'channels' and column_name = 'bot_badge_at')),
    ('request_bot_badge_access()',        to_regprocedure('public.request_bot_badge_access()') is not null),
    ('submit_player_feedback закрыт для anon',
        not has_function_privilege('anon', 'public.submit_player_feedback(bigint,text)', 'execute')),

    -- нет дублей перегрузок: иначе PostgREST не сможет выбрать функцию
    ('sell_item без перегрузок', (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'sell_item') = 1),
    ('buy_item без перегрузок', (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'buy_item') = 1),
    ('buy_artifact без перегрузок', (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'buy_artifact') = 1),
    ('inventory_sell_prices без перегрузок', (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'inventory_sell_prices') = 1),
    ('sell_all_loot без перегрузок', (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'sell_all_loot') = 1),

    ('sell_all_loot доступен authenticated и service_role', case when to_regprocedure('public.sell_all_loot(bigint,bigint,text)') is null then false
        else has_function_privilege('authenticated', 'public.sell_all_loot(bigint,bigint,text)', 'execute')
         and has_function_privilege('service_role', 'public.sell_all_loot(bigint,bigint,text)', 'execute') end),
    ('sell_all_loot закрыт для anon', case when to_regprocedure('public.sell_all_loot(bigint,bigint,text)') is null then false
        else not has_function_privilege('anon', 'public.sell_all_loot(bigint,bigint,text)', 'execute') end),
    -- доступы
    ('items закрыт для authenticated', case when to_regclass('public.items') is null then false
        else not has_table_privilege('authenticated', 'public.items', 'select') end),
    ('items_public открыт authenticated', case when to_regclass('public.items_public') is null then false
        else has_table_privilege('authenticated', 'public.items_public', 'select') end),
    ('buy_item_impl закрыт для authenticated', case when to_regprocedure('public.buy_item_impl(text,bigint,bigint,integer,text,text,integer)') is null then false
        else not has_function_privilege('authenticated', 'public.buy_item_impl(text,bigint,bigint,integer,text,text,integer)', 'execute') end),
    ('buy_artifact_impl закрыт для authenticated', case when to_regprocedure('public.buy_artifact_impl(text,bigint,bigint,text,text)') is null then false
        else not has_function_privilege('authenticated', 'public.buy_artifact_impl(text,bigint,bigint,text,text)', 'execute') end),
    ('get_dashboard_stats закрыт для authenticated', case when to_regprocedure('public.get_dashboard_stats(bigint)') is null then false
        else not has_function_privilege('authenticated', 'public.get_dashboard_stats(bigint)', 'execute') end),
    ('chance_refresh_requests закрыт для authenticated', case when to_regclass('public.chance_refresh_requests') is null then false
        else not has_table_privilege('authenticated', 'public.chance_refresh_requests', 'select') end),

    -- структура и политики
    ('channel_ranking без user_id', (select count(*) from information_schema.columns
        where table_schema = 'public' and table_name = 'channel_ranking' and column_name = 'user_id') = 0),
    ('политика shop_state по своим каналам', exists (select 1 from pg_policies
        where schemaname = 'public' and tablename = 'shop_state' and policyname = 'shop_state: чтение')),
    ('триггеры лимитов', (select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
        where not t.tgisinternal and t.tgname in ('players_web_rate_limit', 'inventory_web_rate_limit')) = 2),
    ('shop_state в Realtime', exists (select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'shop_state')),
    ('player_chances в Realtime', exists (select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'player_chances'))
)
select case when ok then '✓' else '✗' end as result, name
from checks
order by ok, name;
```

Отдельно — что считается применённым:

```sql
select o.idx, o.filename, m.applied_at
from migration_order o
left join schema_migrations m on m.filename = o.filename
order by o.idx;
```

## Если шаг упал

- `Миграция … уже применена` — файл уже выполняли; ничего делать не нужно.
- `Миграция … это шаг N, а в базе уже применён шаг M` — вы запускаете старый файл поверх
  новых. Применяйте только файлы с бо́льшим номером.
- `function assert_migration(...) does not exist` — сначала `00_schema_migrations.sql`.
- `relation ... does not exist` внутри шага — пропущен предыдущий по номеру шаг: сверьтесь
  с таблицей выше и выполните недостающие.
