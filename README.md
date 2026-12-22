# FishBot — кабинет игрока

Сайт для зрителей Twitch-канала с рыбалкой в чате. Одна страница с входом через
Twitch: зритель видит свой баланс, уровень и уловы, разбирает инвентарь и надевает
снаряжение. Сама игра идёт в чате через бота, сайт — личный кабинет к ней.

Проект — вторая половина системы: игра и админ-панель живут в `fishBot/` (см. его
`design.md` и `AGENT_INSTRUCTIONS.md`), обе части работают с одной базой Supabase.
Эта база — локальный Supabase в Docker (`supabase start`), и она рабочая: сайт и
бот ходят в неё же, тестовой копии нет.

## Разделы

| Раздел | Что показывает | Откуда данные |
|---|---|---|
| Профиль | Баланс, уровень, полоса опыта до следующего уровня, последние уловы, активные баффы расходников | `my_channels` (игрок), RPC `my_channel` (уловы, баффы, шансы, инвентарь, коллекция и аквариум одним ответом) |
| Инвентарь | Все предметы игрока: тип, редкость, количество, прочность; фильтры по типу и редкости, поиск по названию; продажа по одному и массовая продажа рыбы и сокровищ; замок продажи на рыбе | RPC `my_channel` (раздел `inventory`) / `my_inventory` при обновлении после продажи / `sell_item` / `sell_all_loot` / `set_sell_locked` |
| Экипировка | Слоты удочки, лески, крючка и наживки — надеть и снять можно прямо на сайте | RPC `equip_item` / `unequip_item` |
| Магазин | Витрина снаряжения и расходников по шести страницам редкости и окно магазина артефактов | RPC `my_shop` (окно магазина и весь каталог витрины одним ответом) |
| Артефакты | Отдельный магазин артефактов: страницы по редкости, диапазоны статов, метка занятого типа; покупка, пока магазин открыт; закрытый магазин показывает время до открытия | RPC `my_shop`, `buy_artifact` |
| Коллекция рыб | Пойманные когда-либо рыбы канала: прогресс по видам, число уловов, звёзды, вес, цена (минимум–максимум) и тип рыбы | RPC `my_channel` (раздел `collection.fish`, внутри — `my_collection`): пойманные виды, число видов для закрытых карточек и разбивка по редкостям |
| Коллекция сокровищ | Пойманные когда-либо сокровища канала: прогресс по видам, число уловов, звёзды, цена (минимум–максимум) и описание | RPC `my_channel` (раздел `collection.treasure`, внутри — `my_collection`): пойманные виды, число видов и разбивка по редкостям |
| Аквариум | Рыбы на сцене и в списке, кормление, размеры, типы рыб (включая трофей — уникальную тайную рыбу), планктон, жемчуг и улучшения | RPC `my_channel` (`aquarium`, `aquarium_state`), действия — `aquarium_cabinet_feed` / `aquarium_cabinet_upgrade` / `aquarium_cabinet_buy_slot` / `aquarium_cabinet_exchange` (возвращают готовое состояние аквариума), перенос рыбы — `aquarium_add_item` / `aquarium_remove_item` (ещё и обновлённый инвентарь) |
| Отзыв | Форма отзыва о канале только для вошедших игроков | RPC `submit_player_feedback` |
| Бот на канале | Стример подключает бота к своему каналу и отключает его — без правки `.env` и без перезапуска бота; статус значка чат-бота | `my_bot_channel`, `request_bot_channel` / `disable_bot_channel`, RPC `bot_heartbeat` |

Сверху — выбор канала: у каждого канала своя статистика, свой инвентарь и свои шансы.
Выбор запоминается в `localStorage`.

## Как устроен

- Статика без обязательной сборки: `index.html`, `help.html`, `config.js`,
  `assets/app.js` (точка входа модулей), `assets/modules/` (ядро и вкладки),
  `assets/style.css`, `assets/version.js`, `assets/help.js`.
- ES-модули браузер не загружает через `file://`, поэтому локально страницу
  открывайте через любой статический сервер: `python -m http.server 8000`
  (на хостинге это обычные файлы, никакой сборки не нужно).
- Версия модулей берётся из `?v=` у `assets/app.js` в `index.html` и переходит
  во все импорты. После правки любого файла в `assets/modules/` поднимите это
  число: браузер скачает весь граф заново и не смешает старые и новые файлы.
  Если смешение всё же случится, `app.js` один раз повторит загрузку с новым ключом.
- `@supabase/supabase-js` версии 2.119.0 подключён с CDN с зафиксированным
  `integrity`; при обновлении версии пересчитайте хеш.
- `Phaser 3.90` лежит своим файлом: `assets/vendor/phaser.min.js`. Сцена не
  зависит от внешнего CDN; при обновлении меняйте `?v=` у скрипта в `index.html`.
- Канал не задаётся в `config.js`: после входа страница получает список каналов
  (`my_channels`), где у игрока есть данные, и показывает выбранный.
- Данные — из Supabase (Postgres) той же базы, что использует бот: страница ничего
  не хранит у себя и не дублирует игровую логику. Данные разделены по каналам.
- Игровые числа (цены продажи, шансы, окно магазина, прочность) приходят из базы:
  кабинет их только показывает, поэтому подделать цену в браузере нельзя.
- Экипировка меняет флаг `is_equipped` предмета через RPC с проверкой владельца, и
  бот учитывает её в следующей рыбалке.
- Отзыв отправляется через RPC `submit_player_feedback`: база сама берёт автора из
  Twitch-сессии, проверяет, что у него есть профиль на выбранном канале, и применяет
  лимиты (20–500 символов, минимум 3 слова, не чаще раза в минуту и не больше 5 в день).
- Магазин артефактов открывается по расписанию из базы (`artifact_shop_schedule`):
  статус и ближайшее открытие считает `artifact_shop_status`, кабинет получает их в
  `my_shop`, а ручные изменения окна (`shop_state`) — через **Realtime**
  (`postgres_changes` на `shop_state`). Кабинет подсвечивает пункт «Артефакты»,
  показывает плашку для другого канала и пишет, через сколько откроется закрытый
  магазин. Покупка идёт через `buy_item` / `buy_artifact`, поэтому уровень, деньги,
  окно и занятый тип артефакта проверяет база.
- Активные баффы (`player_buffs`) кабинет только читает: включает их бот командой
  `!использовать`, а остаток считается в браузере по `ends_at`.
- Подключение бота — вкладка «Бот на канале». Стример входит через Twitch и нажимает
  «Подключить бота»: RPC `request_bot_channel` создаёт заявку только для канала, чей
  Twitch ID совпадает с ID вошедшего (свой канал есть у каждого пользователя Twitch,
  поэтому подставить чужой нельзя). Бот раз в минуту читает `channels` и сам входит
  в чат нового канала, после чего переводит заявку в `active`. «Отключить бота»
  ставит `disabled` — бот выходит из чата, а баланс, инвентарь и уловы остаются.
  Владелец бота может поменять статус канала и забанить стримера в админ-панели
  (шаг 46): забаненный канал бот покидает и больше не подключает, а снять
  блокировку из кабинета нельзя.
- Авторизация бота — отдельный вход через Twitch для значка чат-бота. Кнопка
  «Авторизовать бота» уводит на страницу Twitch, где стример разрешает
  приложению бота `channel:bot`. Кабинет не хранит токен: он только сообщает
  боту, что можно перепроверить авторизацию (шаг 46). `bot_badge_at` ставит сам бот
  после успешной отправки через Send Chat Message с app-токеном — это и есть
  реальное подтверждение, что значок работает. Альтернатива без авторизации —
  выдать боту модератора канала: значок показывается модераторам.
- Вход в кабинет — Supabase Auth с провайдером Twitch и **PKCE**: токены не попадают
  в адрес страницы, обмен идёт по коду. `claim_profile()` связывает Twitch ID с
  `auth.users.id` один раз.
- Без входа открывается гостевой экран; кнопка «Демо-режим» показывает кабинет с
  примером данных (два канала, инвентарь, баффы) — удобно проверять вёрстку без базы.
  В демо-аквариуме работают кормление и улучшения: формулы те же, что в SQL, но
  считаются локально.
- `help.html` + `assets/help.js` — отдельная страница справки по командам и предметам,
  ссылка на неё приходит из `!help` в чате. `help.js` отвечает только за кнопку
  «↑ В начало» и сворачивание оглавления на узких экранах.
- Дизайн повторяет стилистику админки бота: тёмная тема, сайдбар, карточки, тосты.

## Структура файлов

```text
fishBot-web/
├── index.html          кабинет (10 вкладок, CSP, подключение supabase-js)
├── help.html           страница справки по командам и предметам
├── config.js           публичная конфигурация страницы
├── assets/
│   ├── app.js          точка входа: <script type="module">, импортирует core
│   ├── modules/core.js ядро: конфиг, состояние, авторизация, данные, навигация
│   ├── modules/tabs/   вкладки: profile, inventory, shop, aquarium, bot, …
│   ├── style.css       тёмная тема, карточки, адаптив
│   ├── version.js      подпись версии из config.js
│   ├── help.js         поведение страницы справки
│   ├── aquarium/       аквариум: main.js (Phaser-сцена, спрайты через IndexedDB)
│   ├── fish-images-full/ полные webp-картинки рыб (источник для Supabase Storage)
│   └── fish-sprites/   спрайты аквариума (источник для Supabase Storage)
├── scripts/optimize-images.mjs   пересборка картинок (нужен sharp)
├── supabase/           SQL-шаги схемы, RPC и Edge Function twitch-badge
└── .github/workflows/pages.yml   публикация на GitHub Pages
```

## Данные в Supabase

- Таблицы `channels`, `accounts`, `players`, `inventory`, `aquarium`, `aquarium_state`,
  `catches`, `player_catch_history`, `events`, `shop_state`, `player_chances`,
  `player_buffs` (активные баффы) и `player_feedback` (отзывы);
  справочник `items` закрыт для клиентов; вьюха `items_public` (без рыб и сокровищ)
  остаётся публичной витриной каталога, а данные кабинета приходят из RPC
  `my_channel`, `my_inventory` и `my_shop`; `artifact_catalog` доступен только функциям; views
  `my_channels` (каналы игрока). Строки
  привязаны к каналу, поэтому один игрок может иметь разные балансы, уровни и инвентари
  на разных каналах.
- RPC, которые вызывает кабинет: `claim_profile`, `buy_item`,
  `buy_artifact`, `my_channel`, `my_inventory`, `my_shop`, `sell_item`, `sell_all_loot`,
  `set_sell_locked`, `cleanse_artifact`, `equip_item`, `unequip_item`,
  `request_chances_refresh`, `aquarium_cabinet_feed`, `aquarium_cabinet_upgrade`,
  `aquarium_cabinet_buy_slot`, `aquarium_cabinet_exchange`, `aquarium_add_item`,
  `aquarium_remove_item`, `my_bot_channel`, `request_bot_channel`, `disable_bot_channel`,
  `submit_player_feedback`, `bot_heartbeat`. Коллекцию и данные пойманных сокровищ
  кабинет получает через `my_channel`, а `my_collection` вызывает сама эта RPC.
- Схема и наполнение — SQL-скрипты в `supabase/`, порядок и описание шагов —
  `supabase/README.md`. Скрипта переноса из SQLite больше нет: база создаётся
  миграциями, `npm run db:migrate` в боте отсутствует.
- Подключение бота, админ-управление каналом и баном, значок `channel:bot`,
  Twitch ID из `auth.identities` и колоночные гранты `channels` — шаг
  `46_bot_access_and_hardening.sql`. Следом идут отдельные шаги, их тоже нужно
  применять: 47 закрывает `request_bot_badge_access` для `authenticated`,
  48 очищает `bot_joined_at` при бане, 49 добавляет `bot_heartbeat` и RPC,
  50 — `player_feedback` и `submit_player_feedback`. Колонки `channels.owner_auth_id`, `bot_status`, `bot_requested_at`,
  `bot_joined_at`, `bot_banned`, `bot_badge_requested_at`, `bot_badge_at` и RPC
  `my_bot_channel`, `request_bot_channel`, `disable_bot_channel`,
  `admin_set_bot_channel` создаются этим же шагом. `request_bot_badge_access`
  остаётся в базе, но с шага 47 доступна только `service_role`: кабинет
  авторизует бота через Edge Function twitch-badge, а bot_badge-поля пишет
  только функция под service-role.
  Статус `active` ставит бот после реального входа в чат (вручную — только
  админ-панель владельца); кабинет не может «нарисовать» работающего бота.
  `claim_profile` берёт Twitch ID из `auth.identities`, поэтому его нельзя
  подделать через редактируемую `raw_user_meta_data`. Шаг
  `82_custom_twitch_provider.sql` разрешает вход через свой провайдер
  `custom:twitch` без почты: обе функции принимают `twitch` и `custom:twitch`. Кабинет читает из
  `channels` только `id`, `login`, `display_name`; `owner_auth_id` и служебные
  статусы бота закрыты.
- Шаги применяются строго по порядку номеров. Первым — `00_schema_migrations.sql`:
  он ведёт учёт применённых файлов, и каждый следующий шаг начинается с
  `assert_migration(...)`. Повторный запуск старого файла падает, а не откатывает
  свежие правки. На базе, где шаги 01–23 уже есть, после `00` выполните
  `00b_backfill_migrations.sql`, затем `24_hardening.sql`. Полный список шагов
  (включая `63_player_buffs`, `64_leviathan`, `69_sell_all_loot_instance_unique`) —
  в `supabase/README.md`.
- Провайдер Twitch в **Authentication → Providers**.
- В **Authentication → URL Configuration**:
  - **Site URL** — куда Supabase вернёт вход, если адрес не разрешён. Дефолтный
    `http://localhost:3000` — причина, по которой после Twitch открывается он.
  - **Redirect URLs** — точные адреса страницы: `http://localhost:4173/` и
    `https://<user>.github.io/<repo>/` (можно `https://<user>.github.io/<repo>/**`).
    Страница передаёт свой текущий адрес в `redirectTo`; не попавший в этот список
    адрес подменяется на Site URL.
- При первом входе `claim_profile()` связывает Twitch ID с `auth.users.id`; дальше
  страница читает `my_channels`; состояние канала (инвентарь, коллекция, уловы,
  шансы, баффы, аквариум) — через `my_channel`, магазин — через `my_shop`.
- RLS: игрок читает только свои строки; операции записи идут через RPC с проверкой
  владельца (`equip_item`, `sell_item`, `buy_item`, `cleanse_artifact`).
- `shop_state` виден только по своим каналам: чужое окно магазина не отдаётся.
- Realtime: окно магазина (`shop_state`) и шансы улова (`player_chances`) приходят в
  кабинет подпиской Supabase Realtime. `player_chances` добавлена в публикацию шагом 98,
  поэтому опрос шансов каждые 2 секунды убран; запрос пересчёта по-прежнему идёт через
  `request_chances_refresh` и очередь `chance_refresh_requests`.

## Картинки рыб

Картинки хранятся в **Supabase Storage**, а не в репозитории: бакеты
`fish-images-full` (полные карточки рыб), `treasure-images` (картинки сокровищ),
`fish-sprites` (спрайты аквариума) и `aquarium` (фон `aquarium_bg.webp`). Локальная папка `assets/fish-images/` удалена
и больше не используется — не восстанавливайте её.

- Имя файла совпадает с id предмета; путь по умолчанию строится из id,
  спрайт аквариума приходит из `my_channel` (`items.sprite_path`).
  Относительный путь вида `assets/fish-images/…` трансформируется
  в storage-URL **в коде** (`storageUrl` в `assets/modules/core.js`, `toStorageUrl` в
  `assets/aquarium/main.js`), база данных при этом не меняется.
- Браузер кэширует **все** картинки (рыбы коллекции, миниатюры аквариума, спрайты,
  фон аквариума) в IndexedDB: база `FishImageCache`, store `images`, ключ — полный
  URL с `?v=`. При повторной загрузке страницы fetch к Storage не выполняется.
- `imagesVersion` в `config.js` — версия набора: при обновлении изображений поднимите
  это число, и старый кэш перестанет использоваться (ключ изменится, старые записи
  просто останутся неиспользованными).
- Пересборка локальных файлов: `node scripts/optimize-images.mjs [--help]` (зависимость
  `sharp`, `npm install` внутри `fishBot-web`).

### Как обновлять картинки

1. Обновите исходные изображения в `assets/fish-images-full/` и/или
   `assets/fish-sprites/` (и `assets/aquarium/aquarium_bg.webp` для фона).
   При необходимости пересоберите webp: `node scripts/optimize-images.mjs`.
2. Загрузите изменённые файлы в Supabase Storage в соответствующие бакеты
   (`fish-images-full`, `treasure-images`, `fish-sprites`, `aquarium`). Имена файлов должны совпадать
   с тем, что лежит в `items_public.image_path` / `sprite_path`.
3. Поднимите `imagesVersion` в `config.js` (и в workflow/deploy — значение
   инжектится из репозитория). Это сбросит кэш всех браузеров.
4. Проверьте, что пути в базе не трогали: они всё ещё относительные
   (`assets/fish-images/…` или `assets/fish-sprites/…`), трансформация происходит
   только в коде.
5. При необходимости обновите CSP в `index.html`, если появятся новые домены
   Storage; текущий `connect-src` разрешает домен проекта (`early-river-7421.a.tuna.free`,
   `https` и `wss`) и `blob:`.

## Запуск

```bash
python -m http.server 4173
```

Открыть `http://localhost:4173/`. Открывать `index.html` файлом нельзя: браузер не
подгрузит ES-модули и `config.js` через `file://`, а Supabase не примет `file://` в
качестве адреса возврата.

## Скрипты

Все команды запускаются из `fishBot-web/`:

| Команда | Что делает | Пишет |
| :--- | :--- | :--- |
| `node scripts/check-versions.mjs [--base <ref>]` | Проверяет версии `?v=` в `index.html`: если изменился файл за ключом (`assets/app.js` и все `assets/modules/**` за `app.js?v=`, `assets/style.css`, `assets/aquarium/main.js` и другие адреса с `?v=` — сам файл), версия должна вырасти. Сравнивает базу (`--base`, `CHECK_BASE`, `GITHUB_BASE_REF`, `origin/main`, `HEAD~1`) с рабочей копией. В CI шаг `checks.yml`. Код 1 при расхождении. | Ничего |
| `node scripts/check-docs.mjs [--help]` | Проверяет, что раздел «Скрипты» перечисляет все `scripts/*.mjs`, а таблица миграций — все SQL-файлы в правильном порядке. Код 1 при расхождении. | Ничего |
| `node scripts/check-contract.mjs [--help]` | Проверяет контракт без браузера и базы: каждый `rpc('x')`/`.from('y')` из `assets/app.js` и `assets/modules/**` есть в `supabase/*.sql`, все SQL-файлы перечислены в `supabase/README.md`, в `config.js` числовой `schemaVersion`, `assets/contract.js` на месте и (по заголовку) не правился руками. Код 1 при ошибке. | Ничего |
| `node scripts/migrate.mjs --status` | Показывает, сколько шагов применено и сколько ждёт (без списка имён; предупреждает о файлах из `migration_order`, которых нет на диске). Берёт `DATABASE_URL` из окружения или `.env` (бота либо кабинета). | Выполняет `00_schema_migrations.sql`: создаёт/обновляет таблицы учёта и функции, отмечает шаг 00 |
| `node scripts/migrate.mjs --dry` | Печатает имена ожидающих шагов и `rpc/*.sql`, которые будут применены. | Выполняет `00_schema_migrations.sql` (как `--status`); сами шаги и RPC не применяет |
| `node scripts/migrate.mjs [--help]` | Применяет неприменённые шаги `NN_*.sql` по порядку и всегда перечитывает `supabase/rpc/*.sql`, даже если новых шагов нет. | **Пишет в БД** |
| `node scripts/optimize-images.mjs` | Пересобирает `.webp` из `assets/fish-images-full/` в `assets/fish-images/` (нужен `sharp`: `npm install sharp`); другие расширения пропускает. | Создаёт/перезаписывает файлы картинок |
| `node scripts/minify.mjs` | Минифицирует статику (JS/CSS/HTML) в `_site/` для публикации; имена файлов и `?v=` не меняются. Нужны dev-зависимости `terser`, `clean-css`, `html-minifier-terser` (`npm install`). | Создаёт/перезаписывает `_site/` |

Если таблицы схемы принадлежат `supabase_admin` (локальный Supabase), `migrate.mjs`
сам пробует войти под этой ролью с тем же паролем пулера. Ручной `SET ROLE` не нужен.

Если в рабочей копии есть `package.json` (он в `.gitignore`), доступны короткие
алиасы: `npm run check` (синтаксис `app.js`/`help.js`/`version.js`/`config.js` +
`check-contract` и `check-docs`), `npm run db:status`, `npm run db:migrate`,
`npm run db:migrate -- --dry`, `npm run images:optimize`, `npm run build`. В свежем клоне надёжнее
вызывать скрипты напрямую через `node`.

Полностью без записи в базу проверяет только `npm run db:check` в `fishBot/`.
`--status` и `--dry` в `migrate.mjs` не read-only: перед проверкой скрипт
перечитывает `00_schema_migrations.sql`.

## Настройка

`config.js`:

```js
window.FISHBOT_CONFIG = {
    appVersion: '0.7.0',    // показывается в подписи страницы
    supabaseUrl: '',        // Project URL из Supabase
    supabaseAnonKey: '',    // anon key (публичный, при настроенном RLS)
    twitchAuthProvider: 'custom:twitch', // провайдер входа: 'custom:twitch' — свой OAuth без почты, 'twitch' — встроенный
    twitchBadgeUrl: '',     // адрес Edge Function авторизации бота (публичный)
    botLogin: '',           // ник бота, который показывается в кабинете
    schemaVersion: 27,      // 27 — расходники с ценой в обычном магазине (шаг 102)
    imagesVersion: 9        // поднимайте при обновлении картинок рыб
};
```

Пока URL и ключ пустые, работает только демо-режим. При публикации значения можно
задать repository variables — workflow подставит их в `config.js` при деплое:

| Переменная | Куда попадает |
|---|---|
| `SUPABASE_URL` | `supabaseUrl` |
| `SUPABASE_ANON_KEY` | `supabaseAnonKey` |
| `TWITCH_BADGE_URL` | `twitchBadgeUrl` |
| `TWITCH_BOT_LOGIN` | `botLogin` |

Переменная канала не нужна: канал выбирается на странице.

### Авторизация бота (значок чат-бота)

1. Авторизацию ведёт Edge Function `supabase/functions/twitch-badge`: она сама
   уводит на Twitch, принимает обратно одноразовый `code`, меняет его на токен
   своим `client_secret`, проверяет `channel:bot`, отзывает токен и пишет
   `channels.bot_badge_requested_at`. Секрет и сервисный ключ есть только у
   функции: в статике их нет, в браузере нет ни токена, ни `code`.
2. Разверните функцию и задайте секреты (значения — только в Supabase):
   `supabase functions deploy twitch-badge --no-verify-jwt` и
   `supabase secrets set TWITCH_CLIENT_ID=... TWITCH_CLIENT_SECRET=... CABINET_URL=https://<user>.github.io/<repo>/ BADGE_STATE_SECRET=<случайные 32+ байта>`.
   `SUPABASE_URL` и `SUPABASE_SERVICE_ROLE_KEY` функция получает от платформы.
   `BADGE_REVOKE_TOKEN=0` отключает отзыв токена — только если Twitch начнёт
   снимать разрешение после отзыва (по умолчанию токен отзывается сразу).
3. В **OAuth Redirect URLs** приложения бота добавьте точный адрес функции:
   `https://<project-ref>.supabase.co/functions/v1/twitch-badge`. Twitch требует
   полного совпадения. Кабинет в этом списке не нужен: возврат идёт на функцию, а
   она перекидывает стримера на `CABINET_URL` с `?badge=ok|denied|nochannel|...`.
4. В repository variable `TWITCH_BADGE_URL` укажите тот же адрес функции — workflow
   подставит его в `config.js` как `twitchBadgeUrl`.
5. Токен аккаунта бота должен быть выдан с `user:bot` и `user:write:chat`
   (в `.env` это `TWITCH_ACCESS_TOKEN` / `TWITCH_REFRESH_TOKEN`). Без `user:bot`
   Send Chat Message не даст значок, даже если стример выдал `channel:bot`.
6. Стример нажимает «Авторизовать бота» на вкладке «Бот на канале».
   Альтернатива без авторизации — сделать бота модератором канала: значок
   показывается и модераторам.

## Безопасность

- В `index.html` стоит CSP без `'unsafe-inline'` для скриптов: обработчики висят на
  `data-*`-атрибутах, а не в `onclick`. `connect-src` разрешает свой домен, домен
  проекта Supabase (`early-river-7421.a.tuna.free`, `https` и `wss` для Realtime) и
  `blob:` (для спрайтов аквариума, которые Phaser читает из IndexedDB через
  `URL.createObjectURL`). При смене проекта Supabase домен нужно заменить в CSP,
  иначе запросы заблокирует браузер.
- Изменения из кабинета лимитированы в базе (`24_hardening.sql`): 30 операций с
  балансом и 60 операций с инвентарём в минуту, пересчёт шансов — 3 раза в 5 минут.
  Бот работает `service_role` и под лимиты не попадает.
- При авторизации бота Twitch возвращает access token во фрагменте URL.
  Кабинет сразу убирает его из адреса и никуда не сохраняет — боту уходит
  только отметка «перепроверь авторизацию», а реальный результат подтверждает
  успешная app-отправка. Токен бота и client secret в браузер не попадают.
- `anon key` в статике — это нормально при включённом RLS: он даёт права ровно
  настолько, насколько разрешают политики. `service_role` в статику не попадает.
- Действия админ-панели бота пишутся в `admin_audit_log`.

## Публикация

Push в `main` → workflow `.github/workflows/pages.yml` → **Settings → Pages → Source:
GitHub Actions**. Сайт появляется на `https://<user>.github.io/<repo>/`.

Workflow запускается только при изменениях `index.html`, `help.html`, `config.js`,
`assets/**` и самого workflow; в артефакт попадают только файлы сайта, поэтому
README, `scratchpad/` и `supabase/` на Pages не публикуются.

## Ограничения и что проверять руками

- Сборки, тестов и линтера в проекте нет: это статическая страница. Проверка —
  открыть кабинет в браузере под своей учётной записью.
- При изменении схемы сначала применяйте SQL-шаги, потом публикуйте страницу:
  новая вкладка не должна запрашивать колонки, которых ещё нет.
- Страница не выполняет игровых правил: если число не совпадает с чатом, смотрите
  RPC и `fishBot/src/config/*.json`, а не в коде кабинета.

## Лицензия

[PolyForm Noncommercial 1.0.0](LICENSE): код можно использовать только
некоммерчески, продажа и встраивание в платные сервисы запрещены.

Required Notice: Copyright 2026 Roman
