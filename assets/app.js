/* Кабинет игрока — статическая страница поверх Supabase.
 * Вход через Twitch (Supabase Auth), данные — строки игрока из Postgres.
 * Канал не задаётся в конфиге: после входа список приходит из view my_channels.
 * Без Supabase-конфига и сети остаётся демо-режим.
 */
(function () {
    const CONFIG = window.FISHBOT_CONFIG || {};
    const SUPABASE_URL = String(CONFIG.supabaseUrl || '').replace(/\/+$/, '');
    const SUPABASE_ANON_KEY = String(CONFIG.supabaseAnonKey || '');
    const HAS_SDK = Boolean(window.supabase && typeof window.supabase.createClient === 'function');
    const SUPABASE_READY = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY && HAS_SDK);
    /* Авторизацию бота ведёт Edge Function: она начинает OAuth, сама меняет
       одноразовый code на токен своим client_secret и отзывает его. В статике
       нет секрета, в браузере — токена; кабинет получает только ?badge=код. */
    const TWITCH_BADGE_URL = String(CONFIG.twitchBadgeUrl || '').trim();
    /* Ник бота в Twitch, который показывается в кабинете рядом со статусом бота. */
    const BOT_LOGIN = String(CONFIG.botLogin || '').trim();

    /* PKCE: токены не приходят в URL-фрагменте, обмен идёт по коду.
       Redirect URL в Supabase остаётся тем же, что и для implicit. */
    const client = SUPABASE_READY
        ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
            auth: { flowType: 'pkce', detectSessionInUrl: true }
        })
        : null;
    const STORAGE_KEY = 'fishbot.channel';
    const ITEMS_CACHE_KEY = 'fishbot.items.catalog';
    const ITEMS_CACHE_AT_KEY = 'fishbot.items.catalog.at';
    const ITEMS_CACHE_TTL = 60 * 60 * 1000;
    const MAX_CATCHES = 10;
    /* Запасной предел: демо-режим и база без шага 77. В бою значение
       приходит из aquarium_capacity (10 + купленные слоты). */
    const AQUARIUM_LIMIT_DEFAULT = 10;
    const FEEDBACK_MIN_CHARS = 20;
    const FEEDBACK_MAX_CHARS = 500;
    const FEEDBACK_MIN_WORDS = 3;
    /* Общая версия набора картинок рыб (из config.js). Меняется при обновлении изображений. */
    const IMAGES_VERSION = Number(CONFIG.imagesVersion) || 1;

    /* Типы предметов в базе строчные (enum item_kind), в интерфейсе — заглавные. */
    const ITEM_KIND_TO_TYPE = {
        rod: 'ROD', line: 'LINE', hook: 'HOOK', bait: 'BAIT',
        fish: 'FISH', trash: 'FISH', treasure: 'FISH',
        artifact: 'ARTIFACT', consumable: 'CONSUMABLE'
    };

    const uiType = (raw) => ITEM_KIND_TO_TYPE[String(raw || '').toLowerCase()]
        || String(raw || '').toUpperCase();

    function redirectUrl() {
        if (location.protocol === 'http:' || location.protocol === 'https:') {
            return `${location.origin}${location.pathname}`;
        }
        return location.href.split('#')[0];
    }


    function shortError(error) {
        return String((error && error.message) || error || 'неизвестная ошибка').slice(0, 160);
    }

    function inventoryLimitForLevel(level) {
        const safeLevel = Math.max(0, Number(level) || 0);
        const bonus = Math.floor(safeLevel / 5);
        return 10 + Math.min(10, bonus);
    }

    /* Эмодзи редкости синхронизированы с RARITY_DETAILS бота
       (src/config/constants.js). */
    const RARITY = {
        common: { icon: '⚪️', color: 'var(--rarity-common)' },
        uncommon: { icon: '🟢', color: 'var(--rarity-uncommon)' },
        rare: { icon: '🔵', color: 'var(--rarity-rare)' },
        epic: { icon: '🟣', color: 'var(--rarity-epic)' },
        legendary: { icon: '🟡', color: 'var(--rarity-legendary)' },
        mythic: { icon: '🔴', color: 'var(--rarity-mythic)' },
        hidden: { icon: '🌑', color: 'var(--rarity-hidden)', hidden: true },
        trash: { icon: '🗑️', color: 'var(--rarity-trash)' },
        treasure: { icon: '💰', color: 'var(--rarity-treasure)' },
        empty: { icon: '💨', color: 'var(--rarity-empty)' }
    };

    /* Эмодзи редкости в свойствах артефактов совпадают с RARITY_DETAILS бота. */
    const RARITY_EFFECT_ICONS = {
        common: '⚪️',
        uncommon: '🟢',
        rare: '🔵',
        epic: '🟣',
        legendary: '🟡',
        mythic: '🔴'
    };

    /* Типы артефактов совпадают с ARTIFACT_TYPE_DETAILS бота. */
    const ARTIFACT_TYPES = {
        catch: { label: 'Улов', emoji: '🎣' },
        treasure: { label: 'Клад', emoji: '🪎' },
        luck: { label: 'Удача', emoji: '🍀' },
        gold: { label: 'Доход', emoji: '💰' },
        comfort: { label: 'Удобство', emoji: '🧰' },
        mystic: { label: 'Мистика', emoji: '🌀' }
    };

    /* Подписи шансов совпадают с LOOT_DETAILS / RARITY_DETAILS бота: проценты
       считает бот и складывает в player_chances, кабинет их только рисует. */
    const LOOT_LABELS = {
        fish: { label: 'Рыба', icon: '🐟', color: '#38bdf8' },
        trash: { label: 'Мусор', icon: '🟤', color: '#94a3b8' },
        treasure: { label: 'Сокровище', icon: '🪎', color: '#fbbf24' },
        empty: { label: 'Пустота', icon: '💨', color: '#64748b' }
    };

    const RARITY_LABELS = {
        common: 'Обычная',
        uncommon: 'Необычная',
        rare: 'Редкая',
        epic: 'Эпическая',
        legendary: 'Легендарная',
        mythic: 'Мифическая',
        hidden: 'Тайная'
    };

    /* Демо-коллекция: небольшой набор рыб для показа без сети. */
    const DEMO_FISH = [
        { id: 'perch', name: 'Окунь', rarity: 'common', description: 'Обычная речная рыба.' },
        { id: 'roach', name: 'Плотва', rarity: 'common', description: 'Мелкая, но частая.' },
        { id: 'crucian', name: 'Карась', rarity: 'uncommon', description: 'Любит тихую воду.' },
        { id: 'pike', name: 'Щука', rarity: 'rare', description: 'Хищник.' },
        { id: 'catfish', name: 'Сом', rarity: 'epic', description: 'Крупный улов.' },
        { id: 'sturgeon', name: 'Осётр', rarity: 'legendary', description: 'Редкий гость.' },
        { id: 'golden_carp', name: 'Золотой карп', rarity: 'mythic', description: 'Мифическая рыба.' }
    ];

    const ITEM_TYPES = {
        ROD: { label: 'Удочка', icon: '🎣', equippable: true },
        LINE: { label: 'Леска', icon: '🧵', equippable: true },
        HOOK: { label: 'Крючок', icon: '🪝', equippable: true },
        BAIT: { label: 'Наживка', icon: '🪱', equippable: true },
        FISH: { label: 'Рыба', icon: '🐟', equippable: false },
        ARTIFACT: { label: 'Артефакт', icon: '🔮', equippable: false },
        CONSUMABLE: { label: 'Расходник', icon: '🧪', equippable: false }
    };

    /* Демо: один игрок рыбачил на двух каналах — статистика и инвентарь у каждого свои. */
    const DEMO_CHANNELS = [
        {
            id: 'dyadyapog',
            login: 'dyadyapog',
            displayName: 'DyadyaPog',
            player: {
                userId: '00000001',
                username: 'DemoFisher',
                balance: 1250,
                level: 7,
                xp: 150,
                xpForCurrent: 132,
                xpForNext: 167,
                fishCaught: 312
            },
            inventory: [
                { item_id: 'rod_rare_1', item_type: 'ROD', name: 'Удочка «Прилив»', rarity: 'rare', type_modifiers: {"fish":1.21,"treasure":1.36,"trash":0.83,"empty":0.85}, rarity_modifiers: {"common":0.96,"uncommon":1.05,"rare":1.1,"epic":1.17,"legendary":1.22,"mythic":1.27}, quantity: 1, is_equipped: true, meta: 'Прочность 82 / 100' },
                { item_id: 'rod_common_1', item_type: 'ROD', name: 'Бамбуковая удочка', rarity: 'common', type_modifiers: {"fish":1.05,"treasure":1.08,"trash":0.96,"empty":0.96}, rarity_modifiers: {"common":1,"uncommon":1.01,"rare":1.02,"epic":1.03,"legendary":1.04,"mythic":1.05}, quantity: 1, is_equipped: false, meta: 'Прочность 45 / 100' },
                { item_id: 'line_epic_1', item_type: 'LINE', name: 'Леска «Бездна»', rarity: 'epic', type_modifiers: {"fish":1.23,"treasure":1.17,"trash":0.58,"empty":0.61}, rarity_modifiers: {"common":0.85,"uncommon":1,"rare":1.09,"epic":1.12,"legendary":1.12,"mythic":1.12}, quantity: 1, is_equipped: true, meta: 'Прочность 96 / 100' },
                { item_id: 'hook_legendary_1', item_type: 'HOOK', name: 'Крючок Посейдона', rarity: 'legendary', type_modifiers: {"fish":1.12,"treasure":1.12,"trash":0.84,"empty":0.84}, rarity_modifiers: {"common":0.44,"uncommon":0.76,"rare":1.4,"epic":1.8,"legendary":2.12,"mythic":2.44}, quantity: 1, is_equipped: false, meta: 'Прочность 74 / 100' },
                { item_id: 'bait_common_1', item_type: 'BAIT', name: 'Червь', rarity: 'common', quantity: 24, is_equipped: true, meta: 'Расходуется при забросе' },
                { item_id: 'bait_rare_1', item_type: 'BAIT', name: 'Светящаяся приманка', rarity: 'rare', quantity: 5, is_equipped: false, meta: 'Повышает шанс редкой рыбы' },
                { item_id: 'artifact_lucky_1', item_type: 'ARTIFACT', artifactType: 'luck', name: 'Амулет удачи', rarity: 'epic', quantity: 1, is_equipped: false, meta: '+12% к шансу сокровищ · не проклят', description: 'Дырявый, но рыбу почему-то притягивает.', effects: [{ type: 'rarity_bonus', target: 'treasure', value: 12 }, { type: 'cooldown_modifier', value: 0.85 }], cursed: false },
                { item_id: 'fish_mythic_1', item_type: 'FISH', name: 'Лунный карп', rarity: 'mythic', quantity: 1, is_equipped: false, meta: 'Цена продажи: 4200 💰' },
                { item_id: 'fish_trash_1', item_type: 'FISH', name: 'Старый сапог', rarity: 'trash', quantity: 3, is_equipped: false, meta: 'Цена продажи: 3 💰' },
                { item_id: 'fish_treasure_1', item_type: 'FISH', name: 'Затонувший сундук', rarity: 'treasure', quantity: 1, is_equipped: false, meta: 'Цена продажи: 900 💰' },
                { item_id: 'tonic_bite', item_type: 'CONSUMABLE', name: 'Настойка клёва', rarity: 'uncommon', quantity: 2, is_equipped: false, meta: 'Бафф на 25 мин', description: 'На 25 минут рыба клюёт заметнее, но пустых забросов становится больше.' },
                { item_id: 'scroll_of_cleansing', item_type: 'CONSUMABLE', name: 'Свиток очищения', rarity: 'rare', quantity: 1, is_equipped: false, is_unique: true, meta: 'Снимает проклятие артефакта', description: 'Сжигает проклятие артефакта и заново роллит его обычные эффекты.' }
            ],
            /* Демо-баффы: ends_at подставляется при входе в демо в startDemo(). */
            buffs: [
                { buff_id: 'tonic_bite', item_id: 'tonic_bite', stack_group: 'chance', buff_name: 'Настойка клёва', effects: [{ type: 'type_modifier', target: 'fish', value: 1.5 }, { type: 'type_modifier', target: 'empty', value: 0.7 }], minutesLeft: 17 },
                { buff_id: 'gold_dust', item_id: 'gold_dust', stack_group: 'gold', buff_name: 'Золотая пыль', effects: [{ type: 'gold_bonus', value: 5 }], minutesLeft: 9 },
                { buff_id: 'spirit_feast_xp', item_id: 'spirit_feast', stack_group: 'xp', buff_name: 'Пиршество духов (опыт)', effects: [{ type: 'xp_multiplier', value: 1.25 }], minutesLeft: 26 }
            ],
            catches: [
                { name: 'Лунный карп', rarity: 'mythic', price: 4200, at: '2 минуты назад' },
                { name: 'Полосатый окунь', rarity: 'common', price: 18, at: '6 минут назад' },
                { name: 'Старый сапог', rarity: 'trash', price: 3, at: '11 минут назад' },
                { name: 'Сундук с монетами', rarity: 'treasure', price: 900, at: '18 минут назад' }
            ],
            chances: {
                types: { fish: '72.00%', trash: '10.00%', treasure: '8.00%', empty: '10.00%' },
                rarities_if_fish: {
                    common: '58.30%', uncommon: '29.40%', rare: '7.60%',
                    epic: '3.60%', legendary: '0.95%', mythic: '0.15%'
                }
            }
        },
        {
            id: 'night_angler',
            login: 'night_angler',
            displayName: 'Night Angler',
            player: {
                userId: '00000001',
                username: 'DemoFisher',
                balance: 340,
                level: 4,
                xp: 62,
                xpForCurrent: 53,
                xpForNext: 75,
                fishCaught: 87
            },
            inventory: [
                { item_id: 'rod_common_2', item_type: 'ROD', name: 'Бамбуковая удочка', rarity: 'common', type_modifiers: {"fish":1.05,"treasure":1.08,"trash":0.96,"empty":0.96}, rarity_modifiers: {"common":1,"uncommon":1.01,"rare":1.02,"epic":1.03,"legendary":1.04,"mythic":1.05}, quantity: 1, is_equipped: true, meta: 'Прочность 61 / 100' },
                { item_id: 'line_common_2', item_type: 'LINE', name: 'Леска новичка', rarity: 'common', type_modifiers: {"fish":1.04,"treasure":1.02,"trash":0.94,"empty":0.94}, rarity_modifiers: {"common":1,"uncommon":1,"rare":1.01,"epic":1.01,"legendary":1.01,"mythic":1.01}, quantity: 1, is_equipped: true, meta: 'Прочность 88 / 100' },
                { item_id: 'hook_common_2', item_type: 'HOOK', name: 'Крючок новичка', rarity: 'common', type_modifiers: {"fish":1.01,"treasure":1.01,"trash":0.98,"empty":0.98}, rarity_modifiers: {"common":0.96,"uncommon":0.98,"rare":1.04,"epic":1.08,"legendary":1.1,"mythic":1.12}, quantity: 1, is_equipped: true, meta: 'Прочность 92 / 100' },
                { item_id: 'bait_worm_2', item_type: 'BAIT', name: 'Червь', rarity: 'common', type_modifiers: {"fish":1.45,"trash":0.6,"treasure":1,"empty":0.45}, rarity_modifiers: {"common":0.95,"uncommon":1.05,"rare":1,"epic":1,"legendary":1,"mythic":1}, quantity: 7, is_equipped: true, meta: 'Расходуется при забросе' },
                { item_id: 'fish_rare_2', item_type: 'FISH', name: 'Зеркальный карп', rarity: 'rare', quantity: 1, is_equipped: false, meta: 'Цена продажи: 74 💰' },
                { item_id: 'fish_common_2', item_type: 'FISH', name: 'Окунь', rarity: 'common', quantity: 4, is_equipped: false, meta: 'Цена продажи: 9 💰' },
                { item_id: 'elixir_insight', item_type: 'CONSUMABLE', name: 'Эликсир прозрения', rarity: 'uncommon', quantity: 1, is_equipped: false, meta: 'Бафф на 20 мин', description: 'На 20 минут опыт за улов растёт в полтора раза.' }
            ],
            buffs: [
                { buff_id: 'elixir_insight', item_id: 'elixir_insight', stack_group: 'xp', buff_name: 'Эликсир прозрения', effects: [{ type: 'xp_multiplier', value: 1.5 }], minutesLeft: 12 }
            ],
            catches: [
                { name: 'Зеркальный карп', rarity: 'rare', price: 74, at: 'минуту назад' },
                { name: 'Окунь', rarity: 'common', price: 9, at: '14 минут назад' },
                { name: 'Ржавая банка', rarity: 'trash', price: 0, at: '26 минут назад' }
            ],
            chances: {
                types: { fish: '69.50%', trash: '10.90%', treasure: '5.60%', empty: '14.00%' },
                rarities_if_fish: {
                    common: '63.20%', uncommon: '24.80%', rare: '8.10%',
                    epic: '2.90%', legendary: '0.85%', mythic: '0.15%'
                }
            }
        }
    ];

    const state = {
        tab: 'profile',
        channels: [],
        channelId: null,
        demo: false,
        /* Сессия Supabase есть, но профиль мог не загрузиться. */
        session: false,
        /* Профиль и каналы успешно прочитаны из базы. */
        loaded: false,
        userId: null,
        username: '',
        /* Подключение бота к своему каналу (шаг 46): статус из my_bot_channel. */
        botChannel: null,
        botSeenAt: null,
        filters: { type: 'all', rarity: 'all', q: '' },
        /* Массовая продажа уже идёт: защита от двойного клика. */
        sellAllInFlight: false,
        /* Локальный кэш справочника items (имя/редкость/цена/тип/описание). */
        itemsCatalog: new Map(),
        itemsCatalogLoaded: false,
        /* Магазин: выбранная страница редкости и кэш витрины по редкости. */
        shopRarity: 'common',
        shopItemsByRarity: new Map(),
        /* Окно магазина артефактов по каналам: channelId → время закрытия (мс). */
        shopState: new Map(),
        /* Какие окна уже показаны в тосте: channelId → время закрытия. */
        shopAnnounced: new Map(),
        shopWasOpen: false,
        shopMinutes: 0,
        /* Realtime-канал shop_state: подписка живёт до выхода из аккаунта. */
        shopChannel: null,
        /* Объявления: список активных и realtime-канал. */
        announcements: [],
        announcementChannel: null,
        announcementTimer: null,
        /* Перетаскиваемая рыба: { kind: 'add'|'remove', id } или null. */
        aquariumDrag: null,
        aquariumBusy: false,
        /* Предел рыб игрока: из aquarium_capacity, иначе 10 (демо/база без шага 77). */
        aquariumLimit: AQUARIUM_LIMIT_DEFAULT
    };

    const TITLES = {
        profile: 'Профиль',
        inventory: 'Инвентарь',
        artifacts: 'Артефакты',
        collection: 'Коллекция',
        aquarium: 'Аквариум',
        shop: 'Магазин',
        loadout: 'Экипировка',
        feedback: 'Отзыв',
        bot: 'Бот на канале'
    };

    /* Страницы магазина: те же шесть редкостей и тот же порядок, что в !shop бота. */
    const RARITY_PAGE_KEYS = ['common', 'uncommon', 'rare', 'epic', 'legendary', 'mythic'];

    /* Подписи и иконки товаров совпадают с EQUIPMENT_DETAILS / ARTIFACT_DETAILS бота. */
    const SHOP_KIND_DETAILS = {
        rod: { label: 'Удочка', icon: '🎣' },
        line: { label: 'Леска', icon: '🧵' },
        hook: { label: 'Крючок', icon: '🪝' },
        bait: { label: 'Наживка', icon: '🪱' },
        artifact: { label: 'Артефакт', icon: '🔮' }
    };

    /* Демо-витрина: те же поля, что отдаёт shop_items, но без сети. */
    const DEMO_SHOP = [
        { id: 'rod_common', name: 'Бамбуковая удочка', rarity: 'common', type_modifiers: {"fish":1.05,"treasure":1.08,"trash":0.96,"empty":0.96}, rarity_modifiers: {"common":1,"uncommon":1.01,"rare":1.02,"epic":1.03,"legendary":1.04,"mythic":1.05}, price: 900, levelRequired: 1, kind: 'rod', artifactType: null },
        { id: 'line_common', name: 'Обычная леска', rarity: 'common', type_modifiers: {"fish":1.04,"treasure":1.02,"trash":0.94,"empty":0.94}, rarity_modifiers: {"common":1,"uncommon":1,"rare":1.01,"epic":1.01,"legendary":1.01,"mythic":1.01}, price: 650, levelRequired: 1, kind: 'line', artifactType: null },
        { id: 'hook_common', name: 'Простой крючок', rarity: 'common', type_modifiers: {"fish":1.01,"treasure":1.01,"trash":0.98,"empty":0.98}, rarity_modifiers: {"common":0.96,"uncommon":0.98,"rare":1.04,"epic":1.08,"legendary":1.1,"mythic":1.12}, price: 450, levelRequired: 1, kind: 'hook', artifactType: null },
        { id: 'bait_worm', name: 'Червь', rarity: 'common', type_modifiers: {"fish":1.45,"trash":0.6,"treasure":1,"empty":0.45}, rarity_modifiers: {"common":0.95,"uncommon":1.05,"rare":1,"epic":1,"legendary":1,"mythic":1}, price: 60, levelRequired: 1, kind: 'bait', artifactType: null },
        { id: 'art_sock', name: 'Носок с дыркой', rarity: 'common', price: 3000, levelRequired: 1, kind: 'artifact', artifactType: 'catch', effects: [{ type: 'type_modifier', target: 'fish', min: 0.99, max: 1.06 }, { type: 'type_modifier', target: 'trash', min: 0.96, max: 1.03 }, { type: 'type_modifier', target: 'treasure', min: 0.99, max: 1.04 }, { type: 'gold_bonus', min: -1, max: 3 }], curseChance: 0.30 },
        { id: 'rod_uncommon', name: 'Карбоновая удочка', rarity: 'uncommon', type_modifiers: {"fish":1.13,"treasure":1.22,"trash":0.9,"empty":0.91}, rarity_modifiers: {"common":0.98,"uncommon":1.03,"rare":1.06,"epic":1.1,"legendary":1.13,"mythic":1.16}, price: 3600, levelRequired: 8, kind: 'rod', artifactType: null },
        { id: 'bait_dough', name: 'Тесто', rarity: 'uncommon', type_modifiers: {"fish":1.35,"trash":0.65,"treasure":1.55,"empty":0.5}, rarity_modifiers: {"common":0.92,"uncommon":1.08,"rare":1.08,"epic":1.05,"legendary":1.02,"mythic":1}, price: 160, levelRequired: 8, kind: 'bait', artifactType: null },
        { id: 'art_spoon', name: 'Позолоченная ложка деда', rarity: 'uncommon', price: 12000, levelRequired: 8, kind: 'artifact', artifactType: 'gold', effects: [{ type: 'gold_bonus', min: -1, max: 4 }, { type: 'type_modifier', target: 'fish', min: 0.97, max: 1.01 }], curseChance: 0.24 },
        { id: 'rod_rare', name: 'Удочка мастера', rarity: 'rare', type_modifiers: {"fish":1.21,"treasure":1.36,"trash":0.83,"empty":0.85}, rarity_modifiers: {"common":0.96,"uncommon":1.05,"rare":1.1,"epic":1.17,"legendary":1.22,"mythic":1.27}, price: 8500, levelRequired: 20, kind: 'rod', artifactType: null },
        { id: 'bait_spoon', name: 'Блесна', rarity: 'rare', type_modifiers: {"fish":1.15,"trash":0.8,"treasure":1.05,"empty":0.8}, rarity_modifiers: {"common":0.65,"uncommon":0.9,"rare":1.35,"epic":1.4,"legendary":1.3,"mythic":1.15}, price: 450, levelRequired: 22, kind: 'bait', artifactType: null },
        { id: 'art_glass_float', name: 'Стеклянный поплавок', rarity: 'rare', price: 35000, levelRequired: 20, kind: 'artifact', artifactType: 'comfort', effects: [{ type: 'bait_save_chance', min: 0, max: 0.08 }, { type: 'cooldown_modifier', min: 0.96, max: 1.02 }], curseChance: 0.20 },
        { id: 'rod_epic', name: 'Удочка глубин', rarity: 'epic', type_modifiers: {"fish":1.29,"treasure":1.5,"trash":0.75,"empty":0.78}, rarity_modifiers: {"common":0.94,"uncommon":1.06,"rare":1.15,"epic":1.24,"legendary":1.31,"mythic":1.38}, price: 15500, levelRequired: 30, kind: 'rod', artifactType: null },
        { id: 'rod_legendary', name: 'Посох Океана', rarity: 'legendary', type_modifiers: {"fish":1.37,"treasure":1.65,"trash":0.65,"empty":0.69}, rarity_modifiers: {"common":0.92,"uncommon":1.08,"rare":1.2,"epic":1.32,"legendary":1.4,"mythic":1.48}, price: 25800, levelRequired: 40, kind: 'rod', artifactType: null },
        { id: 'art_tide_crown', name: 'Корона Прилива', rarity: 'legendary', price: 180000, levelRequired: 40, kind: 'artifact', artifactType: 'treasure', effects: [{ type: 'type_modifier', target: 'treasure', min: 0.97, max: 1.1 }, { type: 'xp_multiplier', min: 0.98, max: 1.04 }, { type: 'type_modifier', target: 'empty', min: 0.99, max: 1.05 }], curseChance: 0.16 },
        { id: 'rod_mythic', name: 'Жезл Посейдона', rarity: 'mythic', type_modifiers: {"fish":1.45,"treasure":1.8,"trash":0.55,"empty":0.6}, rarity_modifiers: {"common":0.9,"uncommon":1.1,"rare":1.25,"epic":1.4,"legendary":1.5,"mythic":1.6}, price: 40000, levelRequired: 50, kind: 'rod', artifactType: null },
        { id: 'art_poseidon_seal', name: 'Печать Посейдона', rarity: 'mythic', price: 400000, levelRequired: 50, kind: 'artifact', artifactType: 'catch', effects: [{ type: 'type_modifier', target: 'fish', min: 0.96, max: 1.08 }, { type: 'type_modifier', target: 'treasure', min: 0.96, max: 1.08 }, { type: 'rarity_modifier', target: 'mythic', min: 0.97, max: 1.1 }, { type: 'cooldown_modifier', min: 0.99, max: 1.06 }], curseChance: 0.08 }
    ];

    const el = (id) => document.getElementById(id);

    const esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));

    /* Русская форма числительного: 1 предмет, 2 предмета, 5 предметов. */
    function plural(count, one, few, many) {
        const value = Math.abs(Number(count) || 0) % 100;
        const last = value % 10;
        if (value > 10 && value < 20) return many;
        if (last === 1) return one;
        if (last >= 2 && last <= 4) return few;
        return many;
    }

    const clone = (value) => JSON.parse(JSON.stringify(value));

    const currentChannel = () => state.channels.find((channel) => channel.id === state.channelId)
        || state.channels[0]
        || null;

    const currentInventory = () => (currentChannel() || {}).inventory || [];

    /* Локальный кэш справочника items: загружается один раз при авторизации
       (и при ручном обновлении), хранится в localStorage с TTL 1 час.
       Описания и метаданные берутся отсюда, а не отдельными запросами. */
    async function loadItemsCatalog(force) {
        if (!SUPABASE_READY || state.demo) return;
        const now = Date.now();
        if (!force && state.itemsCatalogLoaded && state.itemsCatalog.size) {
            const at = Number(localStorage.getItem(ITEMS_CACHE_AT_KEY) || 0);
            if (now - at < ITEMS_CACHE_TTL) return;
        }
        if (!force) {
            try {
                const raw = localStorage.getItem(ITEMS_CACHE_KEY);
                const at = Number(localStorage.getItem(ITEMS_CACHE_AT_KEY) || 0);
                if (raw && now - at < ITEMS_CACHE_TTL) {
                    const arr = JSON.parse(raw);
                    state.itemsCatalog = new Map((arr || []).map((x) => [String(x.id), {
                        name: x.name, rarity: x.rarity, price: x.price, kind: x.kind, description: x.description,
                        image_path: x.image_path || null,
                        sprite_path: x.sprite_path || null,
                        type_modifiers: x.type_modifiers || null, rarity_modifiers: x.rarity_modifiers || null
                    }]));
                    state.itemsCatalogLoaded = true;
                    return;
                }
            } catch (e) { /* повреждённый кэш — перезагрузим */ }
        }
        try {
            /* Таблица items закрыта для кабинета: читаем публичную вьюху
               (25_items_public.sql), где только витринные колонки. */
            const { data, error } = await client
                .from('items_public')
                .select('id,name,rarity,price,kind,description,image_path,sprite_path,type_modifiers,rarity_modifiers');
            if (error) throw error;
            state.itemsCatalog = new Map((data || []).map((x) => [String(x.id), {
                name: x.name, rarity: x.rarity, price: x.price, kind: x.kind, description: x.description,
                image_path: x.image_path || null,
                sprite_path: x.sprite_path || null,
                type_modifiers: x.type_modifiers || null, rarity_modifiers: x.rarity_modifiers || null
            }]));
            state.itemsCatalogLoaded = true;
            try {
                const arr = [...state.itemsCatalog.entries()].map(([id, v]) => ({ id, ...v }));
                localStorage.setItem(ITEMS_CACHE_KEY, JSON.stringify(arr));
                localStorage.setItem(ITEMS_CACHE_AT_KEY, String(Date.now()));
            } catch (e) { /* приватный режим */ }
        } catch (error) {
            console.warn('items catalog:', error.message);
        }
    }

    function clearItemsCache() {
        state.itemsCatalog = new Map();
        state.itemsCatalogLoaded = false;
        try { localStorage.removeItem(ITEMS_CACHE_KEY); localStorage.removeItem(ITEMS_CACHE_AT_KEY); } catch (e) {}
    }

    function itemMeta(id) {
        return state.itemsCatalog.get(String(id)) || null;
    }


    function toast(message) {
        const node = el('toast');
        node.textContent = message;
        node.classList.add('visible');
        clearTimeout(toast._timer);
        toast._timer = setTimeout(() => node.classList.remove('visible'), 2600);
    }

    function setStatus(text, online) {
        const node = el('auth-status');
        node.textContent = text;
        node.classList.toggle('online', Boolean(online));
        node.classList.toggle('offline', !online);
    }

    function rememberChannel(id) {
        try { localStorage.setItem(STORAGE_KEY, id); } catch (e) { /* приватный режим */ }
    }

    function savedChannel() {
        try { return localStorage.getItem(STORAGE_KEY); } catch (e) { return null; }
    }

    function formatMoney(value) {
        return `${Number(value || 0).toLocaleString('ru-RU')} 💰`;
    }

    function relativeTime(value) {
        const date = value ? new Date(value) : null;
        if (!date || Number.isNaN(date.getTime())) return '';
        const minutes = Math.floor((Date.now() - date.getTime()) / 60000);
        if (minutes < 1) return 'только что';
        if (minutes < 60) return `${minutes} мин назад`;
        const hours = Math.floor(minutes / 60);
        if (hours < 24) return `${hours} ч назад`;
        return `${Math.floor(hours / 24)} дн назад`;
    }

    function formatDateTime(value) {
        const date = value ? new Date(value) : null;
        if (!date || Number.isNaN(date.getTime())) return '';
        return date.toLocaleString('ru-RU', {
            day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit'
        });
    }

    function formatTimeLeft(value) {
        const end = value ? new Date(value) : null;
        if (!end || Number.isNaN(end.getTime())) return '';
        const diff = end.getTime() - Date.now();
        if (diff <= 0) return 'завершается';
        const minutes = Math.floor(diff / 60000);
        if (minutes < 1) return 'менее минуты';
        if (minutes < 60) return `осталось ${minutes} мин`;
        const hours = Math.floor(minutes / 60);
        const rem = minutes % 60;
        if (hours < 24) return rem ? `осталось ${hours} ч ${rem} мин` : `осталось ${hours} ч`;
        const days = Math.floor(hours / 24);
        const remH = hours % 24;
        return remH ? `осталось ${days} д ${remH} ч` : `осталось ${days} д`;
    }

    /* В meta лежит только то, что меняется у экземпляра (прочность, вес, эффекты). */
    /* Только постоянные характеристики. Цену подставляет база (sell_price). */
    function inventoryMetaText(row) {
        const meta = row.meta && typeof row.meta === 'object' ? row.meta : {};
        const type = uiType(row.item_type);
        const parts = [];

        if (meta.uses != null && meta.max_uses != null) parts.push(`Прочность: ${meta.uses}/${meta.max_uses}`);
        else if (meta.max_uses != null) parts.push(`Прочность: ${meta.max_uses}`);
        if (meta.weight != null && Number.isFinite(Number(meta.weight))) {
            parts.push(`Вес: ${(Number(meta.weight) / 1000).toFixed(3)} кг`);
        }
        if (row.expires_at) parts.push(`Истекает: ${formatDateTime(row.expires_at)}`);
        if (!parts.length && ITEM_TYPES[type] && ITEM_TYPES[type].equippable) parts.push('Снаряжение');

        return parts.join(' · ');
    }

    function mapInventoryRow(row) {
        const item = itemMeta(row.item_id) || (row.items && typeof row.items === 'object' ? row.items : {});
        const rawMeta = (row.meta && typeof row.meta === 'object')
            ? row.meta
            : (typeof row.meta === 'string' ? (function () { try { const p = JSON.parse(row.meta); return (p && typeof p === 'object' && !Array.isArray(p)) ? p : {}; } catch (e) { return {}; } })() : {});
        const metaEffects = rawMeta.effects;
        const effects = Array.isArray(metaEffects)
            ? metaEffects
            : (typeof metaEffects === 'string' ? (function () { try { const p = JSON.parse(metaEffects); return Array.isArray(p) ? p : []; } catch (e) { return []; } })() : []);
        return {
            id: String(row.id),
            item_id: row.item_id,
            /* Исходный тип строки inventory: fish/treasure/trash. UI-тип ниже
               сводит рыбу, мусор и сокровища к FISH. */
            kind: String(row.item_type || '').toLowerCase(),
            item_type: uiType(row.item_type),
            name: item.name || row.item_id,
            rarity: item.rarity || 'common',
            /* Цену продажи ставит attachSellPrices() из RPC, а не браузер. */
            sell_price: null,
            quantity: Number(row.quantity) || 1,
            is_equipped: Boolean(row.is_equipped),
            /* Уникальные расходники (свиток очищения) помечаются в карточке. */
            is_unique: Boolean(item && item.is_unique),
            meta: inventoryMetaText(row),
            /* Описание берётся из справочника items (бот синхронизирует его из
               конфигов); если в items пусто — fallback на meta.description
               (для старых строк и демо-данных). */
            description: (item.description != null && String(item.description).trim() !== '')
                ? String(item.description)
                : ((rawMeta.description != null && String(rawMeta.description).trim() !== '') ? String(rawMeta.description) : ''),
            /* Тип артефакта из meta (catch/treasure/luck/gold/comfort/mystic). */
            artifactType: rawMeta.type ? String(rawMeta.type) : null,
            effects: effects,
            cursed: (row.meta && typeof row.meta === 'object') ? Boolean(row.meta.cursed) : false,
            /* Модификаторы снаряжения: из справочника items, с fallback на meta. */
            type_modifiers: (item && item.type_modifiers) ? item.type_modifiers : (rawMeta.type_modifiers || null),
            rarity_modifiers: (item && item.rarity_modifiers) ? item.rarity_modifiers : (rawMeta.rarity_modifiers || null)
        };
    }

    /* Строка аквариума: RPC бота уже скопировал имя, редкость и вес в meta,
       поэтому справочник items здесь только запасной вариант. */
    function mapAquariumRow(row) {
        const rawMeta = (row.meta && typeof row.meta === 'object')
            ? row.meta
            : (typeof row.meta === 'string' ? (function () {
                try {
                    const parsed = JSON.parse(row.meta);
                    return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
                } catch (e) { return {}; }
            })() : {});
        const item = itemMeta(row.item_id) || {};
        const weight = Number(rawMeta.weight);
        return {
            id: String(row.id),
            itemId: String(row.item_id || ''),
            fishType: (rawMeta.fish_type || rawMeta.fishType)
                ? String(rawMeta.fish_type || rawMeta.fishType)
                : null,
            name: String(rawMeta.name || item.name || row.item_id || 'Рыба'),
            rarity: String(rawMeta.rarity || item.rarity || 'common').toLowerCase(),
            weight: Number.isFinite(weight) ? weight : 0,
            caughtAt: row.created_at || null,
            addedAt: row.added_at || null,
            locked: !!row.added_at && (new Date(row.added_at).getTime() + 12 * 60 * 60 * 1000 > Date.now())
        };
    }

    /* Профили игрока: view my_channels уже отфильтрован по auth.uid() и RLS. */
    async function loadPlayer() {
        if (!SUPABASE_READY) return;

        setStatus('Загрузка…', true);

        try {
            const claim = await client.rpc('claim_profile');
            if (claim.error) throw claim.error;
            state.userId = claim.data == null ? null : String(claim.data);

            /* Статус бота на своём канале. Ошибка RPC не ломает кабинет:
               миграция 46 может быть ещё не применена. */
            await refreshBotChannel();

            /* Справочник items обновляем при авторизации (триггер). */
            await loadItemsCatalog(true);

            const response = await client
                .from('my_channels')
                .select('channel_id,login,display_name,username,balance,xp,level,xp_for_current,xp_for_next,fish_caught')
                .order('login');
            if (response.error) throw response.error;

            const rows = response.data || [];
            state.session = true;
            state.loaded = true;
            state.demo = false;
            state.username = rows.length ? (rows[0].username || '') : '';
            state.channels = rows.map((row) => ({
                id: String(row.channel_id),
                login: row.login,
                displayName: row.display_name || row.login,
                player: {
                    userId: state.userId,
                    username: row.username || '',
                    balance: Number(row.balance) || 0,
                    level: Number(row.level) || 1,
                    xp: Number(row.xp) || 0,
                    xpForCurrent: Number(row.xp_for_current) || 0,
                    xpForNext: Number(row.xp_for_next) || 0,
                    fishCaught: Number(row.fish_caught) || 0
                },
                inventory: [],
                catches: [],
                caughtFish: new Set()
            }));

            const saved = savedChannel();
            state.channelId = state.channels.some((channel) => channel.id === saved)
                ? saved
                : (state.channels[0] ? state.channels[0].id : null);

            if (state.channelId) await loadChannel(state.channelId);

            /* Магазин: окно артефактов из базы + подписка на его открытие. */
            await loadShopState();
            subscribeShopState();
            startShopTicker();

            /* Объявления: читаем и подписываемся на realtime-обновления. */
            await loadAnnouncements();
            subscribeAnnouncements();
            startAnnouncementTimer();

            setStatus(state.username ? `Twitch · ${state.username}` : 'Вход выполнен', true);
            renderAll();
            if (state.channels.length) showTab(state.tab || 'profile');
            else renderAuthOnly();
        } catch (error) {
            console.error(error);
            state.loaded = false;
            setStatus('Ошибка загрузки', false);
            toast(`Не удалось загрузить данные: ${shortError(error)}`);
            renderChip();
            if (state.channels.length === 0) renderAuthOnly();
        }
    }

    let refundTimer = null;

    /* Цены продажи приходят из базы: те же числа, что начислит sell_item. */
    async function attachSellPrices(channel, channelId) {
        if (!client || !Number.isFinite(Number(channelId))) return;

        const { data, error } = await client.rpc('inventory_sell_prices', {
            p_channel_id: Number(channelId)
        });
        if (error) {
            console.warn('inventory_sell_prices:', error.message);
            return;
        }

        channel.pricesFetchedAt = Date.now();

        const rows = new Map((data || []).map((row) => [String(row.inventory_id), row]));
        channel.inventory.forEach((item) => {
            const row = rows.get(item.id);
            const price = row ? Number(row.sell_price) : NaN;
            item.sell_price = Number.isFinite(price) ? price : null;

            /* Задержку до конца окна возврата считаем по времени базы, чтобы
               сдвинутые часы браузера не пересчитали цену раньше времени. */
            const endsAt = row && row.refund_ends_at ? new Date(row.refund_ends_at).getTime() : NaN;
            const serverNow = row && row.server_now ? new Date(row.server_now).getTime() : Date.now();
            const remaining = endsAt - serverNow;
            item.refund_ends_at = Number.isFinite(remaining) && remaining > 0 ? Date.now() + remaining : null;
        });

        scheduleRefundRefresh(channel);
    }

    /* Окно полного возврата (5 минут) кончается само по себе. Будим кабинет
       ровно в этот момент, чтобы подпись не разошлась с выплатой. */
    function scheduleRefundRefresh(channel) {
        if (refundTimer) {
            clearTimeout(refundTimer);
            refundTimer = null;
        }
        if (!channel) return;

        let next = Infinity;
        channel.inventory.forEach((item) => {
            if (!item.refund_ends_at) return;
            if (item.refund_ends_at > Date.now() && item.refund_ends_at < next) {
                next = item.refund_ends_at;
            }
        });
        if (next === Infinity) return;

        const delay = Math.max(500, next - Date.now() + 500);
        refundTimer = setTimeout(refreshSellPrices, delay);
    }

    /* Детали одного канала: инвентарь и последние уловы. */
    async function loadChannel(channelId) {
        const channel = state.channels.find((entry) => entry.id === String(channelId));
        if (!channel || !SUPABASE_READY || !state.userId) return;

        /* Справочник items нужен для имён/описаний; грузим его до маппинга. */
        await loadItemsCatalog();
        if (!state.itemsCatalogLoaded || !state.itemsCatalog.size) {
            toast('Не удалось загрузить справочник предметов');
        }

        const [inventory, catches, chances, buffs, aquarium, capacity] = await Promise.all([
            /* Справочник items подгружается отдельно и кэшируется локально,
               поэтому здесь только данные игрока — без join и без дублирования
               метаданных. */
            client.from('inventory')
                .select('id,item_id,item_type,quantity,meta,is_equipped,expires_at')
                .eq('channel_id', channelId)
                .eq('user_id', state.userId)
                .order('item_type')
                .order('id'),
            /* Последние уловы — именно журнал catches: это лента конкретных
               событий. Коллекция считается по истории (my_caught_fish_ids), а
               сам журнал чистится по сроку хранения (шаг 60). */
            client.from('catches')
                .select('item_id,price,caught_at')
                .eq('channel_id', channelId)
                .eq('user_id', state.userId)
                .order('caught_at', { ascending: false })
                .limit(MAX_CATCHES),
            /* Шансы — снимок расчёта бота. Таблица может быть ещё не создана
               или строки ещё нет: это не повод ломать загрузку канала. */
            client.from('player_chances')
                .select('types,rarities_if_fish,updated_at')
                .eq('channel_id', channelId)
                .eq('user_id', state.userId)
                .maybeSingle(),
            /* Активные баффы расходников: активирует их бот, кабинет только
               показывает. Таблицы может ещё не быть — канал не ломаем. */
            client.from('player_buffs')
                .select('buff_id,item_id,stack_group,buff_name,effects,ends_at')
                .eq('channel_id', channelId)
                .eq('user_id', state.userId)
                .order('stack_group'),
            /* Аквариум — таблица шага 73; её может ещё не быть, канал не ломаем. */
            client.from('aquarium')
                .select('id,item_id,meta,created_at,added_at')
                .eq('channel_id', channelId)
                .eq('user_id', state.userId)
                .order('id'),
            /* Предел рыб задаёт база (шаг 77): та же функция, что у бота. */
            client.rpc('aquarium_capacity', { p_channel_id: Number(channelId) })
        ]);

        const error = inventory.error || catches.error;
        if (error) {
            console.error(error);
            /* Сбрасываем данные канала: иначе интерфейс покажет чужой канал как текущий. */
            channel.inventory = [];
            channel.catches = [];
            channel.loadError = shortError(error);
            toast(`Не удалось загрузить канал: ${shortError(error)}`);
            return;
        }

        channel.loadError = null;
        channel.inventory = (inventory.data || []).map(mapInventoryRow);
        if (aquarium.error) {
            console.warn('aquarium:', aquarium.error.message);
            channel.aquarium = [];
        } else {
            channel.aquarium = (aquarium.data || []).map(mapAquariumRow);
        }

        if (capacity.error) {
            console.warn('aquarium_capacity:', capacity.error.message);
            state.aquariumLimit = AQUARIUM_LIMIT_DEFAULT;
        } else {
            const limit = Number(capacity.data);
            state.aquariumLimit = Number.isFinite(limit) && limit > 0
                ? limit
                : AQUARIUM_LIMIT_DEFAULT;
        }

        if (chances.error) {
            console.warn('player_chances:', chances.error.message);
            channel.chances = null;
            channel.chancesUpdatedAt = null;
        } else {
            channel.chances = chances.data || null;
            channel.chancesUpdatedAt = chances.data ? chances.data.updated_at : null;
        }

        if (buffs.error) {
            console.warn('player_buffs:', buffs.error.message);
            channel.buffs = [];
        } else {
            channel.buffs = (buffs.data || []).map((row) => ({
                ...row,
                effects: Array.isArray(row.effects) ? row.effects : []
            }));
        }

        await attachSellPrices(channel, channelId);
        channel.catches = (catches.data || []).map((row) => {
            const item = itemMeta(row.item_id) || (row.items && typeof row.items === 'object' ? row.items : {});
            return {
                name: item.name || row.item_id,
                rarity: item.rarity || 'common',
                description: item.description ? String(item.description) : '',
                price: Number(row.price) || 0,
                at: relativeTime(row.caught_at)
            };
        });
        /* Коллекция: какие рыбы игрок уже ловил на этом канале. */
        try {
            const caughtRes = await client.rpc('my_caught_fish_ids', { p_channel_id: Number(channelId) });
            if (caughtRes.error) throw caughtRes.error;
            channel.caughtFish = new Set((caughtRes.data || []).map((row) => String(row.item_id)));
        } catch (caughtError) {
            console.warn('my_caught_fish_ids:', caughtError && caughtError.message);
            channel.caughtFish = channel.caughtFish || new Set();
        }
    }

    /* Общее обновление: сбрасывает кэш справочника items и перезагружает
       данные текущего канала. Триггер — кнопка «↻ Обновить» у ника. */
    async function refreshAllData() {
        if (!SUPABASE_READY || state.demo || !state.session) return;
        const button = el('btn-refresh-data');
        if (button) button.disabled = true;
        try {
            clearItemsCache();
            await loadItemsCatalog(true);
            const channel = currentChannel();
            if (channel) await loadChannel(channel.id);
            await loadAnnouncements();
            renderAll();
            toast('Данные обновлены.');
        } catch (error) {
            toast(`Не удалось обновить: ${shortError(error)}`);
        } finally {
            if (button) button.disabled = false;
        }
    }

    /* Обновляет цены без полной перезагрузки канала: окно полного возврата
       (5 минут) может закончиться, пока страница открыта. */
    async function refreshSellPrices(force) {
        const channel = currentChannel();
        if (!channel || state.demo || !channel.inventory.length) return;

        /* Не дёргаем RPC на каждое переключение вкладки/фокус: цены уже
           пришли с loadChannel, а окно возврата само разбудит таймер. */
        const last = Number(channel.pricesFetchedAt) || 0;
        const hasRefund = channel.inventory.some((item) => item.refund_ends_at);
        if (!force && !hasRefund && Date.now() - last < 30000) return;

        await attachSellPrices(channel, channel.id);
        renderInventory();
        renderArtifacts();
        renderLoadout();
    }

    function showTab(name) {
        /* Бот и отзыв доступны по одной сессии: стример может ни разу не
           рыбачить и всё равно подключить бота, а зритель — оставить отзыв. */
        const sessionOnly = name === 'bot' || name === 'feedback';
        if (state.channels.length === 0 && !(sessionOnly && state.session)) {
            renderAuthOnly();
            toast('Сначала войдите через Twitch или включите демо-режим');
            return;
        }

        state.tab = name;
        document.querySelectorAll('.tab-content').forEach((section) => section.classList.remove('active'));
        const target = el(name);
        if (target) target.classList.add('active');
        if (name === 'profile') scheduleCatchesMinHeight();
        if (window.Aquarium) {
            window.Aquarium.setMode(name === 'aquarium' ? 'stage' : 'background');
        }

        document.querySelectorAll('.nav-links button').forEach((button) => button.classList.remove('active'));
        const navButton = el(`btn-${name}`);
        if (navButton) navButton.classList.add('active');

        const title = el('page-title');
        if (title) title.textContent = TITLES[name] || 'Кабинет';

        if (name === 'aquarium') {
            renderAquarium();
        } else if (name === 'shop') {
            openShopTab();
        } else if (name === 'collection') {
            renderCollection();
        } else if (name === 'feedback') {
            renderFeedback();
        } else if (name === 'inventory' || name === 'artifacts' || name === 'loadout') {
            refreshSellPrices();
        }
    }

    function renderAuthOnly() {
        document.querySelectorAll('.tab-content').forEach((section) => section.classList.remove('active'));
        el('guest').classList.add('active');
        document.querySelectorAll('.nav-links button').forEach((button) => button.classList.remove('active'));
        el('btn-profile').classList.add('active');
        el('page-title').textContent = 'Кабинет';
        renderAnnouncements();
        if (window.Aquarium) {
            window.Aquarium.setFish([]);
            window.Aquarium.setMode('background');
        }
        renderAquarium();
    }

    /* Список каналов появляется только когда есть данные: страница ничего не знает
       о канале заранее. Выбранный канал хранится в localStorage. */
    function renderChannels() {
        const picker = el('channel-picker');
        const select = el('channel-select');
        const hasChannels = state.channels.length > 0;

        picker.hidden = !hasChannels;
        if (!hasChannels) {
            select.innerHTML = '';
            return;
        }

        select.innerHTML = state.channels.map((channel) => {
            const label = `${channel.displayName} · @${channel.login}`;
            const selected = channel.id === state.channelId ? ' selected' : '';
            return `<option value="${esc(channel.id)}"${selected}>${esc(label)}</option>`;
        }).join('');
    }

    async function selectChannel(id) {
        if (!state.channels.some((channel) => channel.id === id)) return;

        state.channelId = id;
        rememberChannel(id);
        if (!state.demo) await loadChannel(id);
        if (!state.demo) await loadAnnouncements();

        /* У каждого канала своё окно магазина: сбрасываем прошлое состояние. */
        const channelForShop = currentChannel();
        state.shopWasOpen = Boolean(channelForShop && isArtifactShopOpen(channelForShop.id));
        state.shopMinutes = state.shopWasOpen ? shopMinutesLeft(channelForShop.id) : 0;

        renderAll();

        const channel = currentChannel();
        if (channel && !channel.loadError) toast(`Канал: ${channel.displayName}`);
    }

    function renderChip() {
        const chip = el('user-chip');
        const name = el('user-chip-name');
        const avatar = el('user-chip-avatar');

        const channel = currentChannel();
        const username = state.username || (channel && channel.player.username);

        if (username) {
            chip.hidden = false;
            name.textContent = username;
            avatar.textContent = state.demo ? '🧪' : '🟣';
        } else {
            chip.hidden = true;
        }

        const refreshItem = el('nav-refresh-data');
        if (refreshItem) refreshItem.hidden = !(state.session && !state.demo);

        const feedbackItem = el('nav-feedback');
        if (feedbackItem) feedbackItem.hidden = !(state.session && !state.demo);

        const login = el('btn-login');
        if (state.demo || !state.session) {
            login.textContent = 'Войти через Twitch';
        } else {
            login.textContent = state.loaded ? 'Выйти' : 'Повторить';
        }
        el('btn-demo').textContent = state.demo
            ? 'Сбросить'
            : (state.session ? 'Обновить' : 'Демо-режим');
    }

    /* ---------------------------------------------------------------------
       Бот на канале: стример сам ставит заявку и отключает бота.
       Владельца проверяет база (шаг 46): строка channels берётся по Twitch ID
       вошедшего, поэтому чужой канал через эти RPC не меняется.
       --------------------------------------------------------------------- */

    const BOT_STATUS = {
        active: { text: 'Бот работает', icon: '🟢' },
        pending: { text: 'Заявка отправлена', icon: '🕒' },
        disabled: { text: 'Бот отключён', icon: '⚪️' }
    };

    /* ---------------------------------------------------------------------
       Авторизация бота: Twitch показывает значок чат-бота только сообщениям,
       отправленным приложением с app access token, если канал выдал
       разрешение channel:bot (или бот — модератор). Вход через Supabase
       такого права не даёт, поэтому стример проходит отдельную авторизацию
       Twitch. Альтернатива — выдать боту модератора канала.
       --------------------------------------------------------------------- */

    /** Уводит на Edge Function: она начнёт OAuth и сама обработает возврат. */
    function startBadgeAuthorization() {
        if (!TWITCH_BADGE_URL) {
            toast('Авторизация бота временно недоступна.');
            return;
        }
        location.assign(TWITCH_BADGE_URL);
    }

    /* Коды, с которыми Edge Function возвращает стримера в кабинет. */
    const BADGE_RESULTS = {
        ok: 'Бот авторизован: значок бота проверится на ближайшем сообщении.',
        denied: 'Вы не авторизовали бота — значок чат-бота не включится.',
        scope: 'Twitch не подтвердил channel:bot. Попробуйте снова.',
        state: 'Ответ Twitch не совпал с запросом. Попробуйте авторизовать бота ещё раз.',
        nochannel: 'Сначала подключите бота к каналу — без этого авторизация не сохранится.',
        expired: 'Ссылка авторизации устарела. Нажмите «Авторизовать бота» ещё раз.',
        ratelimited: 'Слишком много попыток авторизации. Подождите несколько минут.',
        error: 'Не удалось завершить авторизацию. Попробуйте позже.'
    };

    /**
     * Возврат с Edge Function: ?badge=ok|denied|... В адресе только код
     * результата — токен и code обмена сюда не доходят, поэтому его можно
     * показать и сразу убрать из адреса.
     */
    async function finishBadgeAuthorization() {
        const params = new URLSearchParams(location.search);
        const result = params.get('badge');
        if (!result) return;

        params.delete('badge');
        const query = params.toString();
        try {
            history.replaceState(null, '', `${location.pathname}${query ? `?${query}` : ''}${location.hash}`);
        } catch (error) { /* адресная строка не критична */ }

        if (result === 'ok') {
            if (!client || !state.session) {
                toast('Авторизация получена.');
                return;
            }
            await refreshBotChannel();
        }

        toast(BADGE_RESULTS[result] || BADGE_RESULTS.error);
    }

    async function loadBotChannel() {
        if (!SUPABASE_READY || !state.session || state.demo) {
            state.botChannel = null;
            return;
        }

        try {
            const { data, error } = await client.rpc('my_bot_channel');
            if (error) throw error;
            const row = Array.isArray(data) ? data[0] : data;
            state.botChannel = row ? {
                id: String(row.channel_id),
                login: row.login || '',
                displayName: row.display_name || row.login || '',
                status: row.bot_status || 'disabled',
                banned: Boolean(row.banned),
                requestedAt: row.requested_at || null,
                joinedAt: row.joined_at || null,
                badgeRequestedAt: row.badge_requested_at || null,
                badgeAt: row.badge_at || null
            } : null;
        } catch (error) {
            console.warn('my_bot_channel:', shortError(error));
            state.botChannel = null;
        }
    }

    async function loadBotStatus() {
        if (!SUPABASE_READY || state.demo) {
            state.botSeenAt = null;
            return;
        }

        try {
            const { data, error } = await client.rpc('bot_heartbeat');
            if (error) throw error;
            const row = Array.isArray(data) ? data[0] : data;
            state.botSeenAt = row && row.seen_at ? row.seen_at : null;
        } catch (error) {
            console.warn('bot_heartbeat:', shortError(error));
            state.botSeenAt = null;
        }
    }

    function renderBotStatus() {
        const host = el('bot-heartbeat');
        if (!host) return;

        const seen = state.botSeenAt ? new Date(state.botSeenAt).getTime() : 0;
        const online = Boolean(seen) && (Date.now() - seen < 5 * 60 * 1000);

        host.className = `bot-heartbeat ${online ? 'online' : 'offline'}`;
        host.textContent = online
            ? '🟢 Бот на связи'
            : (seen ? `⚪️ Бот не запущен · последний сигнал ${formatDateTime(state.botSeenAt)}` : '⚪️ Бот не запущен');
    }

    async function refreshBotChannel() {
        await Promise.all([loadBotChannel(), loadBotStatus()]);
        renderBotChannel();
        renderBotStatus();
    }

    function renderBotChannel() {
        const host = el('bot-channel-body');
        const caption = el('bot-status-caption');
        if (!host) return;

        if (caption) caption.textContent = '';

        /* Демо проверяем первым: он работает и без сессии, и с ней. */
        if (state.demo) {
            if (caption) caption.textContent = 'демо';
            host.innerHTML = `
                <p class="bot-channel-text">Демо-режим: здесь появится подключение бота.
                В реальном кабинете заявка уходит в базу, а бот сам входит в чат вашего канала.</p>`;
            return;
        }

        if (!state.session) {
            if (caption) caption.textContent = 'нужен вход через Twitch';
            host.innerHTML = `
                <p class="bot-channel-text">Войдите через Twitch, чтобы подключить бота к своему каналу.
                Право на канал проверяется по вашему Twitch ID — чужой канал подключить нельзя.</p>`;
            return;
        }

        const channel = state.botChannel;
        const status = channel ? channel.status : null;
        /* Блокировка важнее статуса: бот вышел из чата и заявку не примет. */
        const banned = Boolean(channel && channel.banned);
        const meta = banned
            ? { text: 'Подключение заблокировано', icon: '🚫' }
            : (BOT_STATUS[status] || { text: 'Бот не подключён', icon: '⚪️' });
        const isConnected = !banned && (status === 'active' || status === 'pending');
        const badgeActive = Boolean(channel && channel.badgeAt);
        const badgeRequested = Boolean(channel && channel.badgeRequestedAt);

        const details = [];
        if (channel) {
            details.push(`@${esc(BOT_LOGIN || channel.login)}`);
            if (status === 'active' && channel.joinedAt) {
                details.push(`в чате с ${esc(formatDateTime(channel.joinedAt))}`);
            } else if (status === 'pending' && channel.requestedAt) {
                details.push(`заявка от ${esc(formatDateTime(channel.requestedAt))}`);
            }
        }

        const text = banned
            ? 'Владелец бота заблокировал подключение для этого канала. Обратитесь к администратору бота: сам кабинет блокировку снять не может.'
            : (status === 'active'
                ? 'Бот входит в чат вашего канала и отвечает на команды игры.'
                : (status === 'pending'
                    ? 'Заявка в очереди: бот подключится сам в течение минуты.'
                    : 'Бот не подключён к вашему каналу. Подключите его — и он начнёт отвечать на команды в чате.'));

        const button = banned
            ? ''
            : (isConnected
                ? `<button class="btn-ghost" data-action="bot-disconnect">${status === 'pending' ? 'Отменить заявку' : 'Отключить бота'}</button>`
                : '<button class="btn-twitch" data-action="bot-connect"><span>🤖</span><span>Подключить бота</span></button>');

        const badgeTitle = badgeActive
            ? '✅ Бот авторизован для значка'
            : (badgeRequested ? '🕒 Проверяем авторизацию для значка' : '⚪️ Бот не авторизован для значка');
        const badgeText = badgeActive
            ? `Twitch подтвердил авторизацию ${formatDateTime(channel.badgeAt)}.`
            : (badgeRequested
                ? 'Бот проверит авторизацию на ближайшем сообщении после синхронизации (до минуты). Если значка нет, свяжитесь с владельцем бота.'
                : 'Авторизация даёт боту разрешение channel:bot — с ним Twitch показывает значок чат-бота. Обычный вход через Twitch такого права не даёт. Если бот уже модератор канала, отдельная авторизация не нужна.');
        const badgeButton = badgeActive
            ? ''
            : (TWITCH_BADGE_URL
                ? '<button class="btn-ghost" data-action="bot-badge">Авторизовать бота</button>'
                : '<span class="bot-channel-login">Авторизация бота недоступна</span>');
        const badgeBlock = channel && !banned && isConnected
            ? `<div class="bot-badge-block">
                <div class="bot-badge-title">${esc(badgeTitle)}</div>
                <p class="bot-channel-text">${esc(badgeText)}</p>
                <div class="bot-channel-actions">${badgeButton}</div>
            </div>`
            : '';

        host.innerHTML = `
            <div class="bot-channel-head">
                <span class="bot-channel-badge ${esc(banned ? 'disabled' : (status || 'disabled'))}">${meta.icon} ${esc(meta.text)}</span>
                <span id="bot-heartbeat" class="bot-heartbeat"></span>
                ${details.length ? `<span class="bot-channel-login">${details.join(' · ')}</span>` : ''}
            </div>
            <p class="bot-channel-text">${esc(text)}</p>
            <div class="bot-channel-actions">${button}</div>
            ${badgeBlock}
            <ul class="bot-channel-hints">
                <li>Отключение тоже действует в течение минуты. Баланс, инвентарь и уловы остаются на месте.</li>
                <li>Значок можно включить и без авторизации: выдайте боту модератора канала —
                    Twitch показывает значок чат-бота модераторам.</li>
            </ul>`;
        renderBotStatus();
    }

    async function botChannelAction(method) {
        if (!SUPABASE_READY) {
            toast('Кабинет временно недоступен. Попробуйте позже.');
            return;
        }
        if (!client || state.demo) return;

        const button = document.querySelector('[data-action="bot-connect"], [data-action="bot-disconnect"]');
        if (button) button.disabled = true;

        try {
            const { data, error } = await client.rpc(method);
            if (error) throw error;

            const status = data && typeof data === 'object' ? String(data.status || '') : '';
            await refreshBotChannel();

            if (method === 'disable_bot_channel') {
                toast('Бот отключён от канала. Он выйдет из чата в течение минуты.');
            } else if (status === 'active') {
                toast('Бот уже работает на вашем канале.');
            } else {
                toast('Заявка отправлена: бот подключится к каналу в течение минуты.');
            }
        } catch (error) {
            console.error(error);
            toast(`Не удалось изменить подключение: ${shortError(error)}`);
            if (button) button.disabled = false;
        }
    }

    let catchHeightFrame = 0;

    function scheduleCatchesMinHeight() {
        cancelAnimationFrame(catchHeightFrame);
        catchHeightFrame = requestAnimationFrame(updateCatchesMinHeight);
    }

    /* Высота «Последних уловов» — ровно MAX_CATCHES реальных строк.
       Если строк меньше, берём самую высокую: текст в ней уже перенёсся. */
    function updateCatchesMinHeight() {
        const container = el('recent-catches');
        if (!container) return;

        const rows = Array.from(container.querySelectorAll('.admin-event-row'));
        if (!rows.length) {
            container.style.minHeight = '';
            return;
        }

        const heights = rows.map((row) => {
            const style = getComputedStyle(row);
            return row.getBoundingClientRect().height
                + (parseFloat(style.marginTop) || 0)
                + (parseFloat(style.marginBottom) || 0);
        }).filter((height) => height > 0);
        if (!heights.length) return;

        const rowsHeight = heights.length >= MAX_CATCHES
            ? heights.slice(0, MAX_CATCHES).reduce((sum, height) => sum + height, 0)
            : Math.max(...heights) * MAX_CATCHES;

        const style = getComputedStyle(container);
        const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
        const gap = parseFloat(style.rowGap) || 0;

        container.style.minHeight = `${Math.ceil(rowsHeight + padding + gap * (MAX_CATCHES - 1))}px`;
    }

    function renderProfile() {
        const channel = currentChannel();
        if (!channel) return;

        const player = channel.player;
        const catches = channel.catches || [];

        el('stat-balance').textContent = `${Number(player.balance || 0).toLocaleString('ru-RU')}`;
        renderShopBalance();
        el('stat-level').textContent = player.level;
        el('stat-fish').textContent = Number(player.fishCaught || 0).toLocaleString('ru-RU');

        const start = Number(player.xpForCurrent) || 0;
        const next = Number(player.xpForNext) || 0;
        const span = Math.max(1, next - start);
        const percent = Math.max(0, Math.min(100, ((Number(player.xp) - start) / span) * 100));
        el('xp-fill').style.width = `${percent.toFixed(1)}%`;
        el('xp-current').textContent = `${Number(player.xp).toLocaleString('ru-RU')} XP`;
        el('xp-next').textContent = `до ${Number(next).toLocaleString('ru-RU')} XP`;
        const xpPercent = el('xp-percent');
        if (xpPercent) xpPercent.textContent = `${percent.toFixed(0)}%`;

        if (channel.loadError) {
            el('recent-catches').innerHTML = '<div class="empty-state">Не удалось загрузить уловы</div>';
        } else {
            el('recent-catches').innerHTML = catches.map((catchItem) => {
            const rarity = RARITY[catchItem.rarity] || RARITY.empty;
            return `
                <div class="admin-event-row">
                    <div class="grow">
                        <div class="item-name">🐟 ${esc(catchItem.name)}</div>
                        ${catchItem.description ? `<div class="item-meta">${esc(catchItem.description)}</div>` : ''}
                        <div class="item-meta">${esc(catchItem.at)}</div>
                    </div>
                    <div class="item-details" style="color:${rarity.color}">${Number(catchItem.price) || 0} 💰</div>
                </div>
            `;
            }).join('');
        }

        scheduleCatchesMinHeight();
    }

    const RARITY_ORDER = ['common', 'uncommon', 'rare', 'epic', 'legendary', 'mythic', 'hidden'];
    const IMAGE_CACHE_VERSION_KEY = 'fishbot.images.version';
    let imageCacheClearPromise = null;

    async function ensureImageCacheVersion() {
        if (imageCacheClearPromise) return imageCacheClearPromise;
        imageCacheClearPromise = (async () => {
            try {
                const stored = (typeof localStorage !== 'undefined') ? localStorage.getItem(IMAGE_CACHE_VERSION_KEY) : null;
                if (stored === String(IMAGES_VERSION)) return;
                const db = await openFishImageDB();
                if (db) {
                    await new Promise((resolve) => {
                        try {
                            const tx = db.transaction(FISH_IMAGE_STORE, 'readwrite');
                            const store = tx.objectStore(FISH_IMAGE_STORE);
                            const req = store.clear();
                            req.onsuccess = () => resolve();
                            req.onerror = () => resolve();
                        } catch (e) { resolve(); }
                    });
                }
                if (typeof localStorage !== 'undefined') {
                    localStorage.setItem(IMAGE_CACHE_VERSION_KEY, String(IMAGES_VERSION));
                }
            } catch (e) { /* ignore */ }
        })();
        return imageCacheClearPromise;
    }

    /* Демо-сумка хранит искусственные id (fish_common_2 и т. п.):
       показываем для них настоящую картинку рыбы, а не битую ссылку. */
    const DEMO_FISH_IMAGES = {
        common: 'perch', uncommon: 'crucian', rare: 'crucian',
        epic: 'catfish', legendary: 'sturgeon', mythic: 'golden_carp',
        trash: 'perch', treasure: 'sturgeon', hidden: 'perch'
    };

    function storageUrl(bucket, file) {
        const base = (SUPABASE_URL || 'https://early-river-7421.a.tuna.free').replace(/\/+$/, '');
        return `${base}/storage/v1/object/public/${bucket}/${file}?v=${IMAGES_VERSION}`;
    }

    function fishImageUrl(item) {
        if (!item) return '';
        const demoId = /^fish_(common|uncommon|rare|epic|legendary|mythic|trash|treasure|hidden)_\d+$/i.exec(String(item.id || ''));
        if (state.demo) {
            // Демо тянет картинки из Supabase Storage (БАЗА), а не из гита.
            const name = demoId
                ? (DEMO_FISH_IMAGES[demoId[1].toLowerCase()] || 'perch')
                : String(item.id || 'perch');
            return storageUrl('fish-images-full', `${name}.webp`);
        }
        let path = item.image_path ? String(item.image_path) : `assets/fish-images/${item.id}.webp`;
        if (demoId) {
            path = `assets/fish-images/${DEMO_FISH_IMAGES[demoId[1].toLowerCase()] || 'perch'}.webp`;
        }
        // Веб-кабинет тянет картинки только из Supabase Storage (БАЗА), не из гита.
        const fileMatch = /(?:^|[\/])fish-images[\/]([^\/]+)$/i.exec(path);
        if (fileMatch) {
            return storageUrl('fish-images-full', fileMatch[1]);
        }
        if (!/[\/]/.test(path) && !/^https?:/i.test(path)) {
            path = `assets/fish-images/${path}`;
            const m2 = /(?:^|[\/])fish-images[\/]([^\/]+)$/i.exec(path);
            if (m2) return storageUrl('fish-images-full', m2[1]);
        }
        if (/^https?:/i.test(path) || path.startsWith('/')) return path;
        // Общая версия картинок: меняет URL-ключ IndexedDB/HTTP-кэша без переименования файла.
        return `${path}?v=${IMAGES_VERSION}`;
    }

    function renderCollection() {
        ensureImageCacheVersion().catch(() => {});
        const framesContainer = el('collection-frames');
        const progress = el('collection-progress');
        if (!framesContainer) return;

        const channel = currentChannel();
        const caught = (channel && channel.caughtFish) ? channel.caughtFish : new Set();

        // Список рыб: из каталога (kind fish) или демо-набор.
        let fishList = [];
        if (state.demo) {
            fishList = DEMO_FISH || [];
        } else {
            fishList = [...state.itemsCatalog.entries()]
                .filter(([, v]) => String(v.kind || '').toLowerCase() === 'fish')
                .map(([id, v]) => ({ id: String(id), ...v }));
        }

        // Группировка по редкости.
        const groups = new Map();
        RARITY_ORDER.forEach((r) => groups.set(r, []));
        fishList.forEach((fish) => {
            const r = String(fish.rarity || 'common').toLowerCase();
            if (!groups.has(r)) groups.set(r, []);
            groups.get(r).push(fish);
        });

        const total = fishList.length;
        const caughtCount = fishList.filter((f) => caught.has(String(f.id))).length;
        if (progress) progress.textContent = `${caughtCount} / ${total} поймано`;

        const framesHtml = RARITY_ORDER
            .filter((r) => (groups.get(r) || []).length > 0)
            .map((rarityKey) => {
                const items = groups.get(rarityKey) || [];
                const rarityCaught = items.filter((f) => caught.has(String(f.id))).length;
                const rarityInfo = RARITY[rarityKey] || RARITY.common;
                const label = RARITY_LABELS[rarityKey] || rarityKey;
                const cards = items.map((fish) => {
                    const isCaught = caught.has(String(fish.id));
                    if (isCaught) {
                        const url = fishImageUrl(fish);
                        const desc = fish.description ? `<div class="item-meta">${esc(fish.description)}</div>` : '';
                        return `
                            <div class="collection-card caught" style="--rarity-color:${rarityInfo.color}; border-left-color:${rarityInfo.color}">
                                <div class="collection-img-wrap">
                                    <img class="collection-img" data-src="${esc(url)}" alt="" loading="lazy" />
                                </div>
                                <div class="collection-name">${esc(fish.name || fish.id)}</div>
                                ${desc}
                            </div>
                        `;
                    }
                    return `
                        <div class="collection-card locked" style="--rarity-color:${rarityInfo.color}; border-left-color:${rarityInfo.color}">
                            <div class="collection-img-wrap silhouette">
                                <span class="collection-q">????</span>
                            </div>
                            <div class="collection-name">????</div>
                        </div>
                    `;
                }).join('');
                return `
                    <div class="collection-frame" style="--rarity-color:${rarityInfo.color}">
                        <div class="collection-frame-header">
                            <span class="collection-frame-title" style="color:${rarityInfo.color}">${esc(label)}</span>
                            <span class="collection-frame-count">${rarityCaught} / ${items.length}</span>
                        </div>
                        <div class="collection-grid">${cards}</div>
                    </div>
                `;
            }).join('');

        framesContainer.innerHTML = framesHtml || '<div class="empty-state">Коллекция пуста</div>';
        initCollectionImages();
    }

    function showImageFallback(img) {
        img.classList.add('img-error');
        img.removeAttribute('src');
        img.alt = '';
        const wrap = img.closest('.collection-img-wrap');
        if (wrap) wrap.classList.add('img-error-wrap');
    }

    function initCollectionImages() {
        const imgs = document.querySelectorAll('#collection-frames img.collection-img[data-src]');
        if (!imgs.length) return;
        const loadOne = (img) => {
            const url = img.getAttribute('data-src');
            if (!url || img.dataset.loaded) return;
            img.dataset.loaded = '1';
            (async () => {
                let blob = await getCachedImage(url);
                if (!blob) {
                    try {
                        const res = await fetch(url);
                        if (!res.ok) throw new Error('img');
                        blob = await res.blob();
                        setCachedImage(url, blob);
                    } catch (e) {
                        showImageFallback(img);
                        return;
                    }
                }
                // CSP разрешает только 'self' и data:, поэтому blob: URL нельзя.
                // Кэшированный Blob конвертируем в data: URL.
                const reader = new FileReader();
                reader.onload = () => {
                    img.src = reader.result;
                    img.classList.add('img-loaded');
                };
                reader.onerror = () => showImageFallback(img);
                reader.readAsDataURL(blob);
            })();
        };
        if (!('IntersectionObserver' in window)) {
            imgs.forEach(loadOne);
            return;
        }
        if (window._collectionObserver) window._collectionObserver.disconnect();
        const observer = new IntersectionObserver((entries) => {
            entries.forEach((entry) => {
                if (entry.isIntersecting) {
                    loadOne(entry.target);
                    observer.unobserve(entry.target);
                }
            });
        }, { rootMargin: '200px' });
        window._collectionObserver = observer;
        imgs.forEach((img) => observer.observe(img));
    }

    function initAquariumImages() {
        const imgs = document.querySelectorAll('#aquarium-list img.aquarium-thumb[data-src], #aquarium-bag-list img.aquarium-thumb[data-src]');
        imgs.forEach((img) => {
            const url = img.getAttribute('data-src');
            if (!url || img.dataset.loaded) return;
            img.dataset.loaded = '1';
            (async () => {
                let blob = await getCachedImage(url);
                if (!blob) {
                    try {
                        const res = await fetch(url);
                        if (!res.ok) throw new Error('img');
                        blob = await res.blob();
                        setCachedImage(url, blob);
                    } catch (e) {
                        showImageFallback(img);
                        return;
                    }
                }
                const reader = new FileReader();
                reader.onload = () => {
                    img.src = reader.result;
                    img.classList.add('img-loaded');
                };
                reader.onerror = () => showImageFallback(img);
                reader.readAsDataURL(blob);
            })();
        });
    }

    function loadAquariumBg() {
        const url = storageUrl('aquarium', 'aquarium_bg.webp');
        (async () => {
            let blob = await getCachedImage(url);
            if (!blob) {
                try {
                    const res = await fetch(url);
                    if (!res.ok) throw new Error('bg');
                    blob = await res.blob();
                    setCachedImage(url, blob);
                } catch (e) { return; }
            }
            const reader = new FileReader();
            reader.onload = () => {
                document.querySelectorAll('.aquarium-stage').forEach((el) => {
                    el.style.backgroundImage = `url(${reader.result})`;
                });
            };
            reader.readAsDataURL(blob);
        })();
    }

    // IndexedDB cache for fish images.
    const FISH_IMAGE_DB = 'FishImageCache';
    const FISH_IMAGE_STORE = 'images';
    function openFishImageDB() {
        return new Promise((resolve) => {
            if (!('indexedDB' in window)) { resolve(null); return; }
            const req = indexedDB.open(FISH_IMAGE_DB, 1);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(FISH_IMAGE_STORE)) db.createObjectStore(FISH_IMAGE_STORE);
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
        });
    }
    async function getCachedImage(url) {
        try {
            const db = await openFishImageDB();
            if (!db) return null;
            return await new Promise((resolve) => {
                const tx = db.transaction(FISH_IMAGE_STORE, 'readonly');
                const store = tx.objectStore(FISH_IMAGE_STORE);
                const r = store.get(url);
                r.onsuccess = () => resolve(r.result || null);
                r.onerror = () => resolve(null);
            });
        } catch (e) { return null; }
    }
    async function setCachedImage(url, blob) {
        try {
            const db = await openFishImageDB();
            if (!db) return;
            const tx = db.transaction(FISH_IMAGE_STORE, 'readwrite');
            tx.objectStore(FISH_IMAGE_STORE).put(blob, url);
        } catch (e) { /* ignore */ }
    }

    /* Активные баффы расходников. Данные — player_buffs, время считаем
       по ends_at в браузере; активирует баффы только бот в чате. */
    function buffRemaining(endsAt) {
        const end = endsAt ? new Date(endsAt).getTime() : 0;
        const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
        if (left >= 60) {
            const minutes = Math.floor(left / 60);
            const seconds = left % 60;
            return seconds ? `${minutes} мин ${seconds} с` : `${minutes} мин`;
        }
        return `${left} с`;
    }

    function renderBuffs() {
        const host = el('buffs-panel');
        if (!host) return;

        const channel = currentChannel();
        const buffs = (channel && Array.isArray(channel.buffs) ? channel.buffs : [])
            .filter((buff) => buff && new Date(buff.ends_at).getTime() > Date.now());

        const header = `
            <div class="panel-header">
                <div class="panel-title-group">
                    <div class="panel-title"><span class="panel-icon">⏳</span> Активные баффы</div>
                    <span class="chances-caption">включаются в чате: !использовать</span>
                </div>
            </div>
        `;

        if (!buffs.length) {
            host.innerHTML = `
                <div class="dashboard-panel">
                    ${header}
                    <div class="chances-body">
                        <div class="empty-state">Активных баффов нет</div>
                    </div>
                </div>
            `;
            return;
        }

        const rows = buffs.map((buff) => {
            const effects = Array.isArray(buff.effects) ? buff.effects : [];
            const chips = effects
                .map((effect) => `<span class="inv-effect-chip">${esc(formatArtifactEffect(effect))}</span>`)
                .join('');
            return `
                <div class="buff-row">
                    <span class="buff-name">${esc(buff.buff_name || buff.item_id || '')}</span>
                    <span class="buff-effects">${chips}</span>
                    <span class="buff-remaining">${esc(buffRemaining(buff.ends_at))}</span>
                </div>
            `;
        }).join('');

        host.innerHTML = `
            <div class="dashboard-panel">
                ${header}
                <div class="chances-body">${rows}</div>
            </div>
        `;
    }

    /* Остатки обновляем, только пока вкладка видима. */
    setInterval(() => {
        if (!document.hidden) renderBuffs();
    }, 30000);

    function renderLoadout() {
        const slots = ['ROD', 'LINE', 'HOOK', 'BAIT'];
        const inventory = currentInventory();

        const loadoutGrid = el('loadout-grid');
        if (loadoutGrid) {
            const equipmentItems = inventory.filter((item) => ITEM_TYPES[item.item_type] && ITEM_TYPES[item.item_type].equippable);
            loadoutGrid.innerHTML = equipmentItems.map(renderItemCard).join('');
        }

        renderBuffs();
        renderChances();

        el('slot-grid').innerHTML = slots.map((type) => {
            const meta = ITEM_TYPES[type];
            const item = inventory.find((entry) => entry.item_type === type && entry.is_equipped);
            const rarity = item ? (RARITY[item.rarity] || RARITY.empty) : null;

            if (!item) {
                return `
                    <div class="slot-card">
                        <div class="slot-type">${meta.icon} ${meta.label}</div>
                        <div class="slot-name">Пусто</div>
                    </div>
                `;
            }

            return `
                <div class="slot-card filled">
                    <div class="slot-type">${meta.icon} ${meta.label}</div>
                    <div class="slot-name">${esc(item.name)}</div>
                    <div class="slot-rarity" style="color:${rarity.color}">${esc(RARITY_LABELS[item.rarity] || item.rarity)}</div>
                </div>
            `;
        }).join('');
    }

    /* Шансы улова. Проценты приходят из player_chances: их считает бот
       (!шансы) с учётом экипировки, артефактов и ручных настроек канала,
       поэтому кабинет ничего не пересчитывает и не расходится с чатом. */
    function chancePercent(value) {
        const number = parseFloat(String(value == null ? '' : value).replace(/%/g, '').replace(/,/g, '.'));
        return Number.isFinite(number) ? number : 0;
    }

    function chanceRow(label, icon, color, value) {
        const percent = chancePercent(value);
        const width = Math.max(0, Math.min(100, percent));
        return `
            <div class="chance-row">
                <span class="chance-name"><span class="chance-icon">${icon}</span>${esc(label)}</span>
                <span class="chance-bar"><span class="chance-fill" style="width:${width.toFixed(2)}%;background:${color}"></span></span>
                <span class="chance-value">${percent.toFixed(2)}%</span>
            </div>
        `;
    }

    function renderChances() {
        const host = el('chances-panel');
        if (!host) return;

        const channel = currentChannel();
        const chances = channel && channel.chances;
        const types = chances && chances.types;
        const rarities = chances && chances.rarities_if_fish;

        const canRefresh = SUPABASE_READY && !state.demo && channel;
        const refreshButton = canRefresh
            ? `<button class="chances-refresh" data-action="refresh-chances" data-channel="${esc(channel.id)}" title="Попросить бота пересчитать шансы">↻ Обновить</button>`
            : '';
        const header = (caption) => `
            <div class="panel-header">
                <div class="panel-title-group">
                    <div class="panel-title"><span class="panel-icon">🎯</span> Шансы улова</div>
                    <span class="chances-caption">${esc(caption)}</span>
                </div>
                ${refreshButton}
            </div>
        `;

        if (!types || Object.keys(types).length === 0) {
            host.innerHTML = `
                <div class="dashboard-panel">
                    ${header('считает бот')}
                    <div class="chances-body">
                        <div class="empty-state">Шансы появятся после команды !шансы или первого заброса в чате</div>
                    </div>
                </div>
            `;
            return;
        }

        const typeRows = Object.keys(LOOT_LABELS)
            .filter((key) => types[key] !== undefined)
            .map((key) => {
                const info = LOOT_LABELS[key];
                return chanceRow(info.label, info.icon, info.color, types[key]);
            })
            .join('');

        const rarityRows = Object.keys(RARITY_LABELS)
            .filter((key) => !RARITY[key]?.hidden && rarities && rarities[key] !== undefined)
            .map((key) => {
                const info = RARITY[key] || RARITY.empty;
                return chanceRow(RARITY_LABELS[key], info.icon, info.color, rarities[key]);
            })
            .join('');

        host.innerHTML = `
            <div class="dashboard-panel">
                ${header('с учётом экипировки и артефактов')}
                <div class="chances-body">
                    <div class="chances-group">
                        <div class="chances-group-title">Тип улова</div>
                        ${typeRows}
                    </div>
                    <div class="chances-group">
                        <div class="chances-group-title">Редкость рыб и сокровищ</div>
                        ${rarityRows}
                    </div>
                </div>
            </div>
        `;
    }

    async function requestChancesRefresh(channelId) {
        if (!SUPABASE_READY || !client || state.demo || !channelId) return;
        const button = document.querySelector('[data-action="refresh-chances"]');
        if (button) button.disabled = true;
        try {
            const { error } = await client.rpc('request_chances_refresh', { p_channel_id: Number(channelId) });
            if (error) throw error;
            toast('Запрос отправлен. Бот пересчитает шансы в течение нескольких секунд.');
            const channel = currentChannel();
            const previous = channel ? channel.chancesUpdatedAt : null;
            // Опрашиваем player_chances до изменения updated_at (макс ~30 с).
            const started = Date.now();
            const timer = setInterval(async () => {
                if (Date.now() - started > 30000) { clearInterval(timer); if (button) button.disabled = false; return; }
                if (!state.channelId) { clearInterval(timer); if (button) button.disabled = false; return; }
                const { data } = await client
                    .from('player_chances')
                    .select('types,rarities_if_fish,updated_at')
                    .eq('channel_id', state.channelId)
                    .eq('user_id', state.userId)
                    .maybeSingle();
                if (data && data.updated_at && data.updated_at !== previous) {
                    clearInterval(timer);
                    const ch = currentChannel();
                    if (ch) { ch.chances = data; ch.chancesUpdatedAt = data.updated_at; }
                    renderChances();
                    toast('Шансы обновлены.');
                    if (button) button.disabled = false;
                }
            }, 2000);
        } catch (error) {
            toast(`Не удалось запросить пересчёт: ${shortError(error)}`);
            if (button) button.disabled = false;
        }
    }

    function filteredInventory() {
        const { type, rarity, q } = state.filters;
        const needle = q.trim().toLowerCase();

        return currentInventory().filter((item) => {
            if (type !== 'all' && item.item_type !== type) return false;
            if (rarity !== 'all' && item.rarity !== rarity) return false;
            if (needle && !String(item.name).toLowerCase().includes(needle)) return false;
            return true;
        });
    }

    function formatArtifactEffect(effect) {
        const value = Number(effect && effect.value);
        const percent = (v) => `${Math.round(Number(v) * 100)}%`;
        switch (effect && effect.type) {
            case 'type_modifier': {
                const emoji = { fish: '🐟', trash: '🟤', treasure: '🪎', empty: '💨' }[effect.target] || '';
                return `${emoji}×${percent(value)}`;
            }
            case 'rarity_modifier':
                return `${RARITY_EFFECT_ICONS[effect.target] || ''}×${percent(value)}`;
            case 'rarity_bonus':
                return `${RARITY_EFFECT_ICONS[effect.target] || ''}${value >= 0 ? '+' : ''}${value} к весу`;
            case 'gold_bonus':
                return `${value >= 0 ? '+' : ''}${value}💰/заброс`;
            case 'xp_multiplier':
                return `XP ×${percent(value)}`;
            case 'cooldown_modifier':
                return `кулдаун ×${percent(value)}`;
            case 'bait_save_chance':
                return `наживка цела: ${percent(value)}`;
            case 'double_catch_chance':
                return `двойной улов: ${percent(value)}`;
            case 'inventory_bonus':
                return `${value >= 0 ? '+' : ''}${value} слота`;
            default:
                return String(effect && effect.type || '');
        }
    }

    function formatArtifactEffects(effects) {
        if (!Array.isArray(effects) || effects.length === 0) return 'без эффектов';
        return effects.map(formatArtifactEffect).join(', ');
    }

    /* Диапазоны возможных статов артефакта до покупки (как !help у бота,
       но в процентном виде, чтобы совпадать с чипами купленных артефактов). */
    function formatArtifactEffectRange(effect) {
        const min = Number(effect && effect.min);
        const max = Number(effect && effect.max);
        const isRange = Number.isFinite(min) && Number.isFinite(max) && min !== max;
        const percent = (v) => `${Math.round(Number(v) * 100)}%`;
        const rangeOf = (fmt) => isRange ? `${fmt(min)}…${fmt(max)}` : fmt(min);
        switch (effect && effect.type) {
            case 'type_modifier': {
                const emoji = { fish: '🐟', trash: '🟤', treasure: '🪎', empty: '💨' }[effect.target] || '';
                return `${emoji}×${rangeOf(percent)}`;
            }
            case 'rarity_modifier': {
                const icon = RARITY_EFFECT_ICONS[effect.target] || '';
                return `${icon}×${rangeOf(percent)}`;
            }
            case 'rarity_bonus': {
                const icon = RARITY_EFFECT_ICONS[effect.target] || '';
                const fmt = (v) => `${v >= 0 ? '+' : ''}${v}`;
                return `${icon}${rangeOf(fmt)} к весу`;
            }
            case 'gold_bonus': {
                const fmt = (v) => `${v >= 0 ? '+' : ''}${v}`;
                return `${rangeOf(fmt)}💰/заброс`;
            }
            case 'xp_multiplier':
                return `XP ×${rangeOf(percent)}`;
            case 'cooldown_modifier':
                return `кулдаун ×${rangeOf(percent)}`;
            case 'bait_save_chance':
                return `наживка цела: ${rangeOf(percent)}`;
            case 'double_catch_chance':
                return `двойной улов: ${rangeOf(percent)}`;
            case 'inventory_bonus': {
                const fmt = (v) => `${v >= 0 ? '+' : ''}${v}`;
                return `${rangeOf(fmt)} слота`;
            }
            default:
                return String(effect && effect.type || '');
        }
    }

    /* Понятное описание стата для тултипа (русский). range=true — диапазон возможных значений. */
    function artifactEffectTooltip(effect, range) {
        const typeTarget = (t) => ({ fish: 'рыбы', trash: 'мусора', treasure: 'сокровищ', empty: 'пустоты' }[t] || t);
        const rarityTarget = (r) => RARITY_LABELS[r] || (LOOT_LABELS[r] && LOOT_LABELS[r].label) || r;
        const pct = (v) => `${Math.round(Number(v) * 100)}%`;
        const num = (v) => `${Number(v) >= 0 ? '+' : ''}${v}`;
        if (range) {
            const min = Number(effect.min), max = Number(effect.max);
            const rngPct = min !== max ? `от ${pct(min)} до ${pct(max)}` : pct(min);
            const rngNum = min !== max ? `от ${num(min)} до ${num(max)}` : num(min);
            switch (effect.type) {
                case 'type_modifier': return `Умножает шанс выпадения «${typeTarget(effect.target)}»: ${rngPct}`;
                case 'rarity_modifier': return `Умножает шанс редкости «${rarityTarget(effect.target)}»: ${rngPct}`;
                case 'rarity_bonus': return `Добавляет к весу редкости «${rarityTarget(effect.target)}»: ${rngNum}`;
                case 'gold_bonus': return `Золото за заброс: ${rngNum} 💰`;
                case 'xp_multiplier': return `Умножает получаемый опыт: ${rngPct}`;
                case 'cooldown_modifier': return `Умножает кулдаун заброса: ${rngPct}`;
                case 'bait_save_chance': return `Шанс не потратить наживку: ${rngPct}`;
                case 'double_catch_chance': return `Шанс поймать двойной улов: ${rngPct}`;
                case 'inventory_bonus': return `Слоты инвентаря: ${rngNum}`;
                default: return String(effect.type);
            }
        }
        const v = Number(effect.value);
        switch (effect.type) {
            case 'type_modifier': return `Умножает шанс выпадения «${typeTarget(effect.target)}» на ${pct(v)}`;
            case 'rarity_modifier': return `Умножает шанс редкости «${rarityTarget(effect.target)}» на ${pct(v)}`;
            case 'rarity_bonus': return `Добавляет ${num(v)} к весу редкости «${rarityTarget(effect.target)}»`;
            case 'gold_bonus': return `${num(v)} 💰 за каждый заброс`;
            case 'xp_multiplier': return `Умножает получаемый опыт на ${pct(v)}`;
            case 'cooldown_modifier': return `Умножает кулдаун заброса на ${pct(v)}`;
            case 'bait_save_chance': return `${pct(v)} шанс не потратить наживку`;
            case 'double_catch_chance': return `${pct(v)} шанс поймать двойной улов`;
            case 'inventory_bonus': return `${num(v)} слотов инвентаря`;
            default: return String(effect.type);
        }
    }

    function parseModifiers(raw) {
    if (!raw) return {};
    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw);
            return (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) ? parsed : {};
        } catch (e) {
            return {};
        }
    }
    return (typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
}

    function equipmentModsFor(item) {
        if (!item) return null;
        /* Сначала модификаторы самого предмета (демо-данные и shop_items),
           затем — справочник items_public (единственный источник истины). */
        if (item.type_modifiers || item.rarity_modifiers) {
            return {
                type: parseModifiers(item.type_modifiers),
                rarity: parseModifiers(item.rarity_modifiers)
            };
        }
        const meta = itemMeta(item.item_id || item.id);
        if (meta && (meta.type_modifiers || meta.rarity_modifiers)) {
            return {
                type: parseModifiers(meta.type_modifiers),
                rarity: parseModifiers(meta.rarity_modifiers)
            };
        }
        /* Fallback для строк с суффиксом: ищем базовый id в справочнике. */
        const id = String(item.item_id || item.id || '').replace(/_\d+$/, '');
        const baseMeta = itemMeta(id);
        if (baseMeta && (baseMeta.type_modifiers || baseMeta.rarity_modifiers)) {
            return {
                type: parseModifiers(baseMeta.type_modifiers),
                rarity: parseModifiers(baseMeta.rarity_modifiers)
            };
        }
        return null;
    }

    function equipmentModChips(item) {
        const mods = equipmentModsFor(item);
        if (!mods) return '';
        const chips = [];
        const typeEmoji = { fish: '🐟', trash: '🟤', treasure: '🪎', empty: '💨' };
        for (const [key, value] of Object.entries(mods.type || {})) {
            const num = Number(value);
            if (!Number.isFinite(num) || num === 1) continue;
            chips.push(`<span class="inv-effect-chip" title="${esc('Множитель типа «' + key + '»: ' + Math.round(num * 100) + '%')}">${esc((typeEmoji[key] || key) + '×' + Math.round(num * 100) + '%')}</span>`);
        }
        for (const [key, value] of Object.entries(mods.rarity || {})) {
            const num = Number(value);
            if (!Number.isFinite(num) || num === 1) continue;
            const icon = RARITY_EFFECT_ICONS[key] || '';
            chips.push(`<span class="inv-effect-chip" title="${esc('Множитель редкости «' + key + '»: ' + Math.round(num * 100) + '%')}">${esc(icon + '×' + Math.round(num * 100) + '%')}</span>`);
        }
        return chips.length ? `<div class="inv-effects">${chips.join('')}</div>` : '';
    }

    function renderItemCard(item) {
        const meta = ITEM_TYPES[item.item_type] || { label: item.item_type, icon: '❔', equippable: false };
        const rarity = RARITY[item.rarity] || RARITY.empty;
        const isHidden = String(item.rarity || '').toLowerCase() === 'hidden';
        const id = String(item.id);

        const action = meta.equippable
            ? (item.is_equipped
                ? `<button class="btn-admin" data-action="unequip" data-id="${esc(id)}">Снять</button>`
                : `<button class="btn-admin primary" data-action="equip" data-id="${esc(id)}">Экипировать</button>`)
            : '';

        const sellTitle = isHidden
            ? 'Тайную рыбу продать нельзя'
            : (item.is_equipped
                ? 'Сначала снимите предмет'
                : (item.cursed ? 'Проклятый артефакт продать нельзя' : 'Продать предмет'));
        const sellButton = `<button class="btn-admin" data-action="sell" data-id="${esc(id)}"${item.is_equipped || item.cursed || isHidden ? ' disabled' : ''} title="${sellTitle}">Продать</button>`;
        const cleanseButton = item.item_type === 'ARTIFACT' && item.cursed
            ? `<button class="btn-admin primary" data-action="cleanse" data-id="${esc(id)}" title="Снять проклятие: свиток очищения или гадалка за монеты">Очистить</button>`
            : '';
        /* Расходники активируются только в чате: там бот списывает предмет
           и пишет бафф в базу, поэтому кнопка здесь информационная. */
        const consumeButton = item.item_type === 'CONSUMABLE'
            ? `<button class="btn-admin" disabled title="Активируется в чате: !использовать ${esc(item.name)}">Использовать</button>`
            : '';
        const secondary = item.item_type === 'CONSUMABLE'
            ? consumeButton + sellButton
            : cleanseButton + sellButton;
        const uniqueBadge = item.is_unique ? '<div class="inv-unique">⭐ Уникальный</div>' : '';

        /* Цена — из RPC inventory_sell_prices, то есть ровно та, что выплатит sell_item. */
        const hasSellPrice = !isHidden && item.sell_price != null && Number.isFinite(Number(item.sell_price));
        const priceLabel = item.item_type === 'FISH' ? 'Цена' : 'Цена продажи';
        const priceBlock = hasSellPrice
            ? `<div class="inv-info-block">${esc(`${priceLabel}: ${formatMoney(item.sell_price)}`)}</div>`
            : '';

        const artifactDetails = item.item_type === 'ARTIFACT' ? ARTIFACT_TYPES[item.artifactType] : null;
        const artifactTypeBlock = item.item_type === 'ARTIFACT' && item.artifactType
            ? `<div class="inv-info-block">${esc(`Тип: ${artifactDetails ? `${artifactDetails.emoji} ${artifactDetails.label}` : item.artifactType}`)}</div>`
            : '';

                    return `
                <div class="inv-item${item.is_equipped ? ' equipped' : ''}" style="--rarity-color:${rarity.color}; border-left-color:${rarity.color}">
                <div class="inv-head">
                                            <div class="inv-icon">${meta.icon}</div>
                    <div class="inv-title">
                        <div class="inv-name">${esc(item.name)}</div>
                        <div class="inv-rarity" style="color:${rarity.color}">${esc(RARITY_LABELS[item.rarity] || item.rarity)} · ${meta.label}</div>
                    </div>
                    ${item.quantity > 1 ? `<div class="inv-qty">×${Number(item.quantity)}</div>` : ''}
                </div>
                ${(item.item_type === 'FISH' || (ITEM_TYPES[item.item_type] && ITEM_TYPES[item.item_type].equippable)) && item.meta
                    ? item.meta.split(' · ').filter(Boolean).map((part) => `<div class="inv-info-block">${esc(part)}</div>`).join('')
                    : `<div class="inv-meta">${esc(item.meta || '')}</div>`}
                ${priceBlock}
                ${item.description ? `<div class="inv-description">${esc('📝 ' + item.description)}</div>` : ''}
                ${artifactTypeBlock}
                ${item.item_type === 'ARTIFACT' && Array.isArray(item.effects) && item.effects.length ? `<div class="inv-effects">${item.effects.map((effect) => `<span class="inv-effect-chip" title="${esc(artifactEffectTooltip(effect, false))}">${esc(formatArtifactEffect(effect))}</span>`).join('')}</div>` : ''}
                ${meta.equippable ? equipmentModChips(item) : ''}
                ${item.cursed ? '<div class="inv-cursed">☠️ проклят</div>' : ''}
                ${uniqueBadge}
                <div class="inv-actions">
                    ${action}
                    ${secondary}
                </div>
            </div>
        `;
    }

    function renderInventory() {
        const grid = el('inventory-grid');
        const items = filteredInventory().filter((item) => item.item_type !== 'ARTIFACT');
        const occupied = currentInventory().filter((item) => item.item_type !== 'ARTIFACT').length;
        const channel = currentChannel();
        const limit = inventoryLimitForLevel(channel && channel.player ? channel.player.level : 1);

        updateSellAllButton();

        const counter = el('inventory-counter');
        if (counter) {
            counter.textContent = `занято ${occupied} из ${limit}`;
            counter.classList.toggle('full', occupied >= limit);
        }

        if (items.length === 0) {
            const message = channel && channel.loadError
                ? 'Не удалось загрузить инвентарь канала'
                : (occupied === 0 ? 'На этом канале инвентарь пуст' : 'По фильтрам ничего не найдено');
            grid.innerHTML = `<div class="empty-state">${message}</div>`;
            return;
        }

        grid.innerHTML = items.map(renderItemCard).join('');
    }

    /* Массовая продажа повторяет !продать без аргументов: только рыба и
       сокровища, без мусора, тайной рыбы, надетого и проклятого. */
    function sellableLoot() {
        return currentInventory().filter((item) => {
            const kind = String(item.kind || '').toLowerCase();
            if (kind) {
                if (kind !== 'fish' && kind !== 'treasure') return false;
            } else if (item.item_type !== 'FISH') {
                return false;
            }

            const rarity = String(item.rarity || '').toLowerCase();
            if (rarity === 'trash' || rarity === 'hidden') return false;
            return !item.is_equipped && !item.cursed;
        });
    }

    function updateSellAllButton(available = null) {
        const button = el('sell-all-loot');
        if (!button) return;
        if (state.sellAllInFlight) {
            button.disabled = true;
            return;
        }

        const items = available === null ? sellableLoot() : available;
        button.disabled = !currentChannel() || items.length === 0;
    }

    function renderArtifacts() {
        const grid = el('artifacts-grid');
        if (!grid) return;
        const items = currentInventory().filter((item) => item.item_type === 'ARTIFACT');
        const counter = el('artifacts-counter');
        if (counter) counter.textContent = `${items.length} ${plural(items.length, 'артефакт', 'артефакта', 'артефактов')}`;

        if (items.length === 0) {
            grid.innerHTML = `
                <div class="artifacts-empty">
                    <div class="artifacts-empty-icon">🔮</div>
                    <div class="artifacts-empty-title">Артефактов пока нет</div>
                    <div class="artifacts-empty-text">Купите артефакт в боте — он сразу появится здесь и начнёт действовать.</div>
                </div>
            `;
            return;
        }

        grid.innerHTML = items.map(renderItemCard).join('');
    }

    /* ---------- Магазин ---------- */

    function artifactShopUntil(channelId) {
        return Number(state.shopState.get(String(channelId)) || 0);
    }

    function isArtifactShopOpen(channelId) {
        return artifactShopUntil(channelId) > Date.now();
    }

    function shopMinutesLeft(channelId) {
        return Math.max(1, Math.ceil((artifactShopUntil(channelId) - Date.now()) / 60000));
    }

    /* Окно магазина приходит из shop_state: его пишет только бот. */
    function applyShopState(rows) {
        const next = new Map();
        for (const row of rows || []) {
            const until = row.artifact_open_until ? new Date(row.artifact_open_until).getTime() : 0;
            next.set(String(row.channel_id), Number.isFinite(until) ? until : 0);
        }
        state.shopState = next;

        const channel = currentChannel();
        state.shopWasOpen = Boolean(channel && isArtifactShopOpen(channel.id));
        state.shopMinutes = channel && state.shopWasOpen ? shopMinutesLeft(channel.id) : 0;

        renderShopNav();
        renderShopAlert();
        renderArtifactShop();
    }

    /* Читаем окно только своих каналов: чужие магазины кабинету не нужны. */
    async function loadShopState() {
        if (!SUPABASE_READY || !client || state.demo || !state.session) return;
        const ids = state.channels
            .map((channel) => Number(channel.id))
            .filter((id) => Number.isFinite(id));
        if (!ids.length) return;

        try {
            const { data, error } = await client
                .from('shop_state')
                .select('channel_id,artifact_open_until')
                .in('channel_id', ids);
            if (error) throw error;
            applyShopState(data || []);
        } catch (error) {
            console.warn('shop_state:', error.message);
        }
    }

    /* Realtime: открытие магазина приходит без обновления страницы. */
    function subscribeShopState() {
        if (!SUPABASE_READY || !client || state.demo || !state.session || state.shopChannel) return;

        try {
            state.shopChannel = client
                .channel('shop-state')
                .on(
                    'postgres_changes',
                    { event: '*', schema: 'public', table: 'shop_state' },
                    (payload) => {
                        const row = payload.new && Object.keys(payload.new).length
                            ? payload.new
                            : payload.old;
                        if (!row || row.channel_id == null) {
                            loadShopState();
                            return;
                        }

                        const id = String(row.channel_id);
                        if (!state.channels.some((channel) => channel.id === id)) return;

                        const until = payload.eventType === 'DELETE' || !row.artifact_open_until
                            ? 0
                            : new Date(row.artifact_open_until).getTime();
                        state.shopState.set(id, Number.isFinite(until) ? until : 0);
                        handleShopStateChange(id);
                    }
                )
                .subscribe();
        } catch (error) {
            console.warn('shop_state realtime:', error.message);
        }
    }

    function unsubscribeShopState() {
        if (state.shopChannel && client) {
            try { client.removeChannel(state.shopChannel); } catch (e) { /* приватный режим */ }
        }
        state.shopChannel = null;
    }

    /* Активно ли объявление в данный момент (по времени и отметке выполнения). */
    function isAnnouncementActive(row) {
        if (!row || row.completed_at) return false;
        const now = Date.now();
        const starts = row.starts_at ? new Date(row.starts_at).getTime() : null;
        const ends = row.ends_at ? new Date(row.ends_at).getTime() : null;
        if (starts != null && Number.isFinite(starts) && starts > now) return false;
        if (ends != null && Number.isFinite(ends) && ends <= now) return false;
        return true;
    }

    /* Читаем объявления текущего канала и общие. */
    async function loadAnnouncements() {
        if (!SUPABASE_READY || !client || state.demo || !state.session) return;
        const channel = currentChannel();
        const channelId = channel ? channel.id : state.channelId;
        try {
            let query = client
                .from('announcements')
                .select('id,title,body,type,channel_id,starts_at,ends_at,completed_at,created_at')
                .order('created_at', { ascending: false });
            if (channelId) {
                query = query.or(`channel_id.is.null,channel_id.eq.${Number(channelId)}`);
            } else {
                query = query.is('channel_id', null);
            }
            const { data, error } = await query;
            if (error) throw error;
            state.announcements = data || [];
            renderAnnouncements();
        } catch (error) {
            console.warn('announcements:', error.message);
            state.announcements = [];
            renderAnnouncements();
        }
    }

    /* Realtime: новые/изменённые объявления приходят без обновления страницы. */
    function subscribeAnnouncements() {
        if (!SUPABASE_READY || !client || state.demo || !state.session || state.announcementChannel) return;
        try {
            state.announcementChannel = client
                .channel('announcements')
                .on(
                    'postgres_changes',
                    { event: '*', schema: 'public', table: 'announcements' },
                    (payload) => {
                        const row = payload.new && Object.keys(payload.new).length
                            ? payload.new
                            : payload.old;
                        /* Объявление другого канала нас не касается; глобальные приходят всем. */
                        if (row?.channel_id != null && state.channelId && String(row.channel_id) !== String(state.channelId)) {
                            return;
                        }
                        loadAnnouncements();
                    }
                )
                .subscribe();
        } catch (error) {
            console.warn('announcements realtime:', error.message);
        }
    }

    function unsubscribeAnnouncements() {
        if (state.announcementChannel && client) {
            try { client.removeChannel(state.announcementChannel); } catch (e) { /* приватный режим */ }
        }
        state.announcementChannel = null;
        state.announcements = [];
        stopAnnouncementTimer();
    }

    /* Раз в минуту перепроверяем starts_at/ends_at/completed_at без realtime. */
    function startAnnouncementTimer() {
        if (state.announcementTimer) return;
        state.announcementTimer = setInterval(() => {
            if (state.demo || !state.session) return;
            renderAnnouncements();
        }, 60 * 1000);
    }

    function stopAnnouncementTimer() {
        if (state.announcementTimer) {
            clearInterval(state.announcementTimer);
            state.announcementTimer = null;
        }
    }

    function renderAnnouncements() {
        const node = el('announcements');
        if (!node) return;
        const rows = (state.announcements || []).filter(isAnnouncementActive);
        if (!rows.length) {
            node.hidden = true;
            node.innerHTML = '';
            return;
        }
        node.hidden = false;
        node.innerHTML = rows.map((row) => {
            const scope = row.channel_id == null ? 'Общее объявление' : 'Объявление канала';
            const endText = row.ends_at ? `Окончание: ${formatDateTime(row.ends_at)}` : 'Без срока';
            const left = row.ends_at ? formatTimeLeft(row.ends_at) : '';
            const meta = [scope, endText, left].filter(Boolean).join(' · ');
            return `<div class="notice notice-announcement">
                <div class="announcement-head">
                    <span class="announcement-icon">📢</span>
                    <div class="announcement-title">${esc(row.title || '')}</div>
                </div>
                <div class="announcement-body">${esc(row.body || '')}</div>
                <div class="announcement-meta">${esc(meta)}</div>
            </div>`;
        }).join('');
    }

    /* Открытие магазина: тост и подсветка, но только один раз на окно. */
    function handleShopStateChange(channelId) {
        const channel = state.channels.find((entry) => entry.id === channelId);
        const open = isArtifactShopOpen(channelId);
        const until = artifactShopUntil(channelId);

        if (open && state.shopAnnounced.get(channelId) !== until) {
            state.shopAnnounced.set(channelId, until);
            if (channelId === state.channelId) {
                toast(`🔮 Магазин артефактов открыт: ${shopMinutesLeft(channelId)} мин.`);
            } else if (channel) {
                toast(`🔔 Магазин артефактов открыт на канале ${channel.displayName}`);
            }
        }

        const current = currentChannel();
        state.shopWasOpen = Boolean(current && isArtifactShopOpen(current.id));
        state.shopMinutes = current && state.shopWasOpen ? shopMinutesLeft(current.id) : 0;

        renderShopNav();
        renderShopAlert();
        renderShop();
        renderArtifactShop();
    }

    /* Пункт «Магазин» подсвечивается, чтобы открытие не пропустили. */
    function renderShopNav() {
        const button = el('btn-shop');
        const badge = el('shop-badge');
        if (!button || !badge) return;

        const current = currentChannel();
        const anyOpen = state.channels.some((channel) => isArtifactShopOpen(channel.id));
        const currentOpen = Boolean(current && isArtifactShopOpen(current.id));

        button.classList.toggle('shop-hot', anyOpen);
        badge.hidden = !anyOpen;
        badge.textContent = currentOpen ? 'открыт' : 'другой канал';
    }

    /* Плашка видна с любой вкладки: открыт здесь — или на другом канале. */
    function renderShopAlert() {
        const node = el('shop-alert');
        if (!node) return;

        const current = currentChannel();
        if (!current) {
            node.hidden = true;
            return;
        }

        if (isArtifactShopOpen(current.id)) {
            node.className = 'notice notice-shop';
            node.innerHTML = `<span class="notice-shop-icon">🔮</span>
                <span class="grow">Магазин артефактов открыт — закрывается через ${shopMinutesLeft(current.id)} мин.</span>
                <button class="notice-shop-action" data-action="open-artifacts">К артефактам</button>`;
            node.hidden = false;
            return;
        }

        const other = state.channels.find((channel) =>
            channel.id !== current.id && isArtifactShopOpen(channel.id)
        );

        if (other) {
            node.className = 'notice notice-shop muted';
            node.innerHTML = `<span class="notice-shop-icon">🔔</span>
                <span class="grow">Магазин артефактов открыт на канале <b>${esc(other.displayName)}</b> — вы смотрите ${esc(current.displayName)}.</span>
                <button class="notice-shop-action" data-action="switch-shop-channel" data-channel="${esc(other.id)}">Перейти</button>`;
            node.hidden = false;
            return;
        }

        node.hidden = true;
    }

    function shopItemsFor(rarity) {
        return state.shopItemsByRarity.get(String(rarity)) || null;
    }

    function shopKindDetails(kind) {
        return SHOP_KIND_DETAILS[kind] || { label: kind || 'Предмет', icon: '❔' };
    }

    /* Типы артефактов, которые уже заняты: второй такой же не купить. */
    function ownedArtifactTypes() {
        const types = new Set();
        for (const item of currentInventory()) {
            if (item.item_type === 'ARTIFACT' && item.artifactType) types.add(item.artifactType);
        }
        return types;
    }

    /* Те же ограничения, что проверяет RPC: показываем их до нажатия. */
    function shopBlockReason(item) {
        const channel = currentChannel();
        if (!channel) return '';

        const level = Number(channel.player.level) || 1;
        const balance = Number(channel.player.balance) || 0;

        if (level < item.levelRequired) return `Нужен ${item.levelRequired} ур.`;
        if (item.kind === 'artifact' && !isArtifactShopOpen(channel.id)) return 'Магазин закрыт';
        if (item.kind === 'artifact' && ownedArtifactTypes().has(item.artifactType)) return 'Тип уже занят';
        if (balance < item.price) return 'Не хватает золота';
        return '';
    }

    function renderShopCard(item) {
        const rarity = RARITY[item.rarity] || RARITY.empty;
        const kind = shopKindDetails(item.kind);
        const reason = shopBlockReason(item);
        const artifactType = item.kind === 'artifact' && item.artifactType
            ? ARTIFACT_TYPES[item.artifactType]
            : null;
        const typeLabel = artifactType
            ? `${kind.label} · ${artifactType.emoji} ${artifactType.label}`
            : kind.label;

        const isArtifact = item.kind === 'artifact';
        const effectsBlock = isArtifact && Array.isArray(item.effects) && item.effects.length
            ? `<div class="inv-effects">${item.effects.map((effect) => `<span class="inv-effect-chip" title="${esc(artifactEffectTooltip(effect, true))}">${esc(formatArtifactEffectRange(effect))}</span>`).join('')}</div>`
            : (!isArtifact ? equipmentModChips(item) : '');
        const curseBlock = isArtifact && item.curseChance > 0
            ? `<div class="shop-curse">☠️ шанс проклятия: ${Math.round(item.curseChance * 100)}%</div>`
            : '';

        return `
            <div class="inv-item shop-item" style="--rarity-color:${rarity.color}; border-left-color:${rarity.color}">
                <div class="inv-head">
                    <div class="inv-icon">${kind.icon}</div>
                    <div class="inv-title">
                        <div class="inv-name">${esc(item.name)}</div>
                        <div class="inv-rarity" style="color:${rarity.color}">${esc(RARITY_LABELS[item.rarity] || item.rarity)} · ${esc(typeLabel)}</div>
                    </div>
                </div>
                <div class="inv-info-block">${esc(`Цена: ${formatMoney(item.price)}`)}</div>
                <div class="inv-info-block">${esc(`Минимальный уровень: ${item.levelRequired}`)}</div>
                ${effectsBlock}
                ${curseBlock}
                <div class="shop-footer">
                    ${reason ? `<div class="shop-lock">${esc(reason)}</div>` : ''}
                    <div class="inv-actions">
                        <button class="btn-admin primary" data-action="shop-buy" data-item="${esc(item.id)}" data-kind="${esc(item.kind)}"${reason ? ' disabled' : ''}>Купить</button>
                    </div>
                </div>
            </div>
        `;
    }

    function renderShopPages() {
        const host = el('shop-pages');
        if (!host) return;

        host.innerHTML = RARITY_PAGE_KEYS.map((key) => {
            const active = key === state.shopRarity ? ' active' : '';
            return `<button class="shop-page${active}" data-action="shop-rarity" data-rarity="${key}">
                <span class="shop-page-icon">${RARITY_EFFECT_ICONS[key] || '❔'}</span>${esc(RARITY_LABELS[key] || key)}
            </button>`;
        }).join('');
    }

    /* Баланс в шапке магазина: то же число, что в профиле. */
    function renderShopBalance() {
        const node = el('shop-balance');
        if (!node) return;
        const channel = currentChannel();
        node.textContent = channel
            ? formatMoney(channel.player && channel.player.balance)
            : '💰 —';
    }

    /* Витрина снаряжения: артефакты живут в отдельном магазине ниже. */
    function renderShop() {
        renderShopBalance();
        renderShopPages();
        renderShopNav();
        renderShopAlert();
        renderArtifactShop();

        const grid = el('shop-grid');
        const counter = el('shop-counter');
        if (!grid) return;

        if (!state.channels.length) {
            grid.innerHTML = '<div class="empty-state">Войдите через Twitch, чтобы увидеть магазин</div>';
            if (counter) counter.textContent = '—';
            return;
        }

        const items = state.demo
            ? DEMO_SHOP.filter((item) => item.rarity === state.shopRarity && item.kind !== 'artifact')
            : shopItemsFor(state.shopRarity);

        if (!items) {
            grid.innerHTML = '<div class="empty-state">Загрузка магазина…</div>';
            if (counter) counter.textContent = '—';
            ensureShopItems();
            return;
        }

        const equipment = items.filter((item) => item.kind !== 'artifact');
        if (counter) counter.textContent = `${equipment.length} ${plural(equipment.length, 'предмет', 'предмета', 'предметов')}`;
        grid.innerHTML = equipment.length
            ? equipment.map(renderShopCard).join('')
            : '<div class="empty-state">На этой странице магазина ничего нет</div>';
    }

    /* Магазин артефактов виден только когда бот открыл окно. */
    function renderArtifactShop() {
        const grid = el('artifact-shop-grid');
        const panel = el('artifact-shop-panel');
        const status = el('artifact-shop-status');
        if (!grid || !panel) return;

        const channel = currentChannel();
        const open = Boolean(channel && isArtifactShopOpen(channel.id));
        panel.classList.toggle('shop-open', open);

        if (status) {
            status.textContent = open
                ? `закрывается через ${shopMinutesLeft(channel.id)} мин`
                : 'закрыт';
        }

        if (!open) {
            grid.innerHTML = '<div class="empty-state">Магазин закрыт: бот открывает его ненадолго. Когда он откроется, пункт «Магазин» подсветится, а здесь появятся артефакты.</div>';
            return;
        }

        const items = state.demo
            ? DEMO_SHOP.filter((item) => item.rarity === state.shopRarity && item.kind === 'artifact')
            : shopItemsFor(state.shopRarity);

        if (!items) {
            grid.innerHTML = '<div class="empty-state">Загрузка магазина…</div>';
            return;
        }

        const artifacts = items.filter((item) => item.kind === 'artifact');
        grid.innerHTML = artifacts.length
            ? artifacts.map(renderShopCard).join('')
            : '<div class="empty-state">На этой странице артефактов нет</div>';
    }

    /* Витрину отдаёт shop_items: бот и кабинет читают один каталог. */
    async function loadShopItems(rarity, force) {
        if (!SUPABASE_READY || !client || state.demo) return null;

        const key = String(rarity);
        if (!force && state.shopItemsByRarity.has(key)) return state.shopItemsByRarity.get(key);

        const { data, error } = await client.rpc('shop_items', { p_rarity: key });
        if (error) {
            console.warn('shop_items:', error.message);
            state.shopItemsByRarity.set(key, []);
            toast('Не удалось загрузить магазин');
            return [];
        }

        const items = (data || []).map((row) => ({
            id: String(row.item_id),
            name: row.name,
            rarity: row.rarity,
            price: Number(row.price) || 0,
            levelRequired: Number(row.level_required) || 1,
            kind: row.kind,
            artifactType: row.artifact_type || null,
            effects: (function (v) { if (Array.isArray(v)) return v; if (typeof v === 'string') { try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch (e) { return []; } } return []; })(row.effects),
            curseEffects: (function (v) { if (Array.isArray(v)) return v; if (typeof v === 'string') { try { const p = JSON.parse(v); return Array.isArray(p) ? p : []; } catch (e) { return []; } } return []; })(row.curse_effects),
            curseChance: Number(row.curse_chance) || 0,
            type_modifiers: row.type_modifiers || null,
            rarity_modifiers: row.rarity_modifiers || null
        }));

        state.shopItemsByRarity.set(key, items);
        return items;
    }

    let shopRequestInFlight = false;

    async function ensureShopItems(force) {
        if (shopRequestInFlight || state.demo || !SUPABASE_READY || !state.channels.length) return;

        const key = state.shopRarity;
        if (!force && state.shopItemsByRarity.has(key)) return;

        shopRequestInFlight = true;
        try {
            await loadShopItems(key, force);
        } finally {
            shopRequestInFlight = false;
            renderShop();
        }
    }

    async function openShopTab(options = {}) {
        renderShop();
        await loadShopState();
        await ensureShopItems(false);

        const panel = el('artifact-shop-panel');
        if (options.artifacts && panel && panel.scrollIntoView) {
            panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    }

    /* Покупка: уровень, место, деньги, тип артефакта и окно магазина
       проверяет база (buy_item / buy_artifact), кабинет только показывает итог. */
    async function buyShopItem(rawId, rawKind) {
        const channel = currentChannel();
        if (!channel) return;

        const item = (shopItemsFor(state.shopRarity) || []).find((entry) => entry.id === rawId)
            || DEMO_SHOP.find((entry) => entry.id === rawId);
        if (!item) return;

        if (state.demo) {
            toast('Демо-режим: покупки недоступны');
            return;
        }
        if (!client) return;

        const reason = shopBlockReason(item);
        if (reason) {
            toast(reason);
            return;
        }

        if (!window.confirm(`Купить «${item.name}» за ${formatMoney(item.price)}?`)) return;

        const isArtifact = rawKind === 'artifact' || item.kind === 'artifact';
        const payload = {
            p_item_id: item.id,
            p_channel_id: Number(channel.id)
        };
        if (!isArtifact) payload.p_quantity = 1;

        const { data, error } = await client.rpc(isArtifact ? 'buy_artifact' : 'buy_item', payload);

        if (error) {
            console.error(error);
            toast(`Не удалось купить: ${shortError(error)}`);
            return;
        }

        if (!data || data.ok !== true) {
            toast((data && data.error) || 'Не удалось купить предмет');
            if (data && data.code === 'shop_closed') await loadShopState();
            renderShop();
            return;
        }

        if (data.balance != null) channel.player.balance = Number(data.balance) || 0;

        await reloadInventory(channel.id);
        await ensureShopItems(true);

        renderProfile();
        renderInventory();
        renderArtifacts();
        renderLoadout();
        renderShop();

        const curse = isArtifact && data.cursed ? ' — проклят ☠️' : '';
        toast(`Куплено: ${data.name || item.name}${curse}`);
    }

    /* Обратный отсчёт окна: секунды обновляют подписи, закрытие — перерисовку.
       Опрос раз в минуту страхует Realtime при обрыве связи. */
    let shopTicker = null;
    let shopPollAt = 0;

    function startShopTicker() {
        if (shopTicker) return;

        shopTicker = setInterval(() => {
            const channel = currentChannel();
            if (!channel || state.demo || !state.channels.length) return;

            const open = isArtifactShopOpen(channel.id);
            const minutes = open ? shopMinutesLeft(channel.id) : 0;

            if (open !== state.shopWasOpen) {
                handleShopStateChange(channel.id);
            } else if (open && minutes !== state.shopMinutes) {
                state.shopMinutes = minutes;
                renderShopAlert();
                renderArtifactShop();
            }

            if (Date.now() > shopPollAt) {
                shopPollAt = Date.now() + 60 * 1000;
                loadShopState();
            }
        }, 1000);
    }

    function renderAll() {
        renderChannels();
        renderChip();
        renderBotChannel();
        renderFeedback();
        renderProfile();
        renderInventory();
        renderArtifacts();
        renderCollection();
        renderAquarium();
        renderLoadout();
        renderShop();
        renderAnnouncements();
    }

    function feedbackWordCount(text) {
        return String(text || '').trim().split(/\s+/).filter(Boolean).length;
    }

    function updateFeedbackCounter() {
        const input = el('feedback-message');
        const counter = el('feedback-counter');
        if (!input || !counter) return;
        const length = input.value.length;
        counter.textContent = `${length} / ${FEEDBACK_MAX_CHARS}`;
        counter.classList.toggle('limit', length >= FEEDBACK_MAX_CHARS);
    }

    function renderFeedback() {
        const channel = currentChannel();
        const form = el('feedback-form');
        const unavailable = el('feedback-unavailable');
        const caption = el('feedback-channel-caption');
        const allowed = Boolean(state.session && !state.demo && channel && SUPABASE_READY && client);

        if (caption) caption.textContent = channel ? `Канал: ${channel.displayName}` : 'Канал не выбран';
        if (form) form.hidden = !allowed;
        if (unavailable) {
            unavailable.hidden = allowed;
            if (!allowed) {
                unavailable.textContent = !state.session
                    ? 'Отзыв можно оставить только после входа через Twitch.'
                    : (!channel ? 'Сначала выберите канал, на котором играете.' : 'Отзыв сейчас недоступен.');
            }
        }
        updateFeedbackCounter();
    }

    async function submitFeedback() {
        const channel = currentChannel();
        const input = el('feedback-message');
        const status = el('feedback-status');
        const button = el('btn-feedback-submit');
        const message = String(input ? input.value : '').trim();

        if (!state.session || state.demo) {
            toast('Отзыв можно оставить только после входа через Twitch');
            return;
        }
        if (!channel) {
            toast('Сначала выберите канал');
            return;
        }
        if (!message) {
            toast('Напишите отзыв');
            return;
        }
        if (message.length < FEEDBACK_MIN_CHARS) {
            toast(`Отзыв слишком короткий: минимум ${FEEDBACK_MIN_CHARS} символов`);
            return;
        }
        if (feedbackWordCount(message) < FEEDBACK_MIN_WORDS) {
            toast(`Отзыв слишком короткий: нужно минимум ${FEEDBACK_MIN_WORDS} слова`);
            return;
        }
        if (!SUPABASE_READY || !client) {
            toast('Отзыв временно недоступен. Попробуйте позже.');
            return;
        }

        if (button) button.disabled = true;
        if (status) {
            status.textContent = 'Отправляем…';
            status.className = 'status-msg';
        }

        try {
            const { error } = await client.rpc('submit_player_feedback', {
                p_channel_id: Number(channel.id),
                p_message: message
            });
            if (error) throw error;

            if (input) input.value = '';
            updateFeedbackCounter();
            if (status) {
                status.textContent = 'Отзыв отправлен. Спасибо!';
                status.className = 'status-msg success';
            }
            toast('Спасибо! Отзыв отправлен.');
        } catch (error) {
            console.error(error);
            if (status) {
                status.textContent = shortError(error);
                status.className = 'status-msg error';
            }
            toast(`Не удалось отправить отзыв: ${shortError(error)}`);
        } finally {
            if (button) button.disabled = false;
        }
    }

    function setFilter(key, value) {
        state.filters[key] = value;
        renderInventory();
    }

    /* В демо — локальный флаг, на живой базе — RPC с проверкой владельца строки. */
    async function changeEquipment(action, rawId) {
        const channel = currentChannel();
        if (!channel) return;

        const item = channel.inventory.find((entry) => String(entry.id) === String(rawId));
        if (!item) return;

        if (!state.demo) {
            if (!client) return;
            const method = action === 'equip' ? 'equip_item' : 'unequip_item';
            const { error } = await client.rpc(method, { p_inventory_id: Number(item.id) });
            if (error) {
                console.error(error);
                toast(`Не удалось изменить экипировку: ${shortError(error)}`);
                return;
            }
        }

        if (action === 'equip') {
            channel.inventory.forEach((entry) => {
                if (entry.item_type === item.item_type) entry.is_equipped = false;
            });
            item.is_equipped = true;
            toast(`Экипировано: ${item.name}`);
        } else {
            item.is_equipped = false;
            toast(`Снято: ${item.name}`);
        }

        renderInventory();
        renderLoadout();
    }

    /* После продажи меняются только инвентарь и баланс: не тянем уловы,
       рейтинг и шансы повторно. */
    async function reloadInventory(channelId) {
        const channel = state.channels.find((entry) => entry.id === String(channelId));
        if (!channel || !SUPABASE_READY || !state.userId) return;

        const { data, error } = await client
            .from('inventory')
            .select('id,item_id,item_type,quantity,meta,is_equipped,expires_at')
            .eq('channel_id', channelId)
            .eq('user_id', state.userId)
            .order('item_type')
            .order('id');
        if (error) {
            console.warn('inventory:', error.message);
            return;
        }

        channel.inventory = (data || []).map(mapInventoryRow);
        await attachSellPrices(channel, channelId);
    }

    /* Очистка артефакта: свиток или гадалка. Всю механику и ролл
       выполняет RPC cleanse_artifact, браузер только показывает результат. */
    async function cleanseCursedArtifact(rawId) {
        const channel = currentChannel();
        if (!channel) return;

        const item = channel.inventory.find((entry) => String(entry.id) === String(rawId));
        if (!item || item.item_type !== 'ARTIFACT' || !item.cursed) return;

        if (state.demo) {
            toast('Демо-режим: очистка артефактов недоступна');
            return;
        }
        if (!client) return;

        const hasScroll = channel.inventory.some((entry) =>
            entry.item_id === 'scroll_of_cleansing' && Number(entry.quantity) > 0
        );
        const hint = hasScroll
            ? 'Будет использован свиток очищения.'
            : 'Свитка нет: гадалка возьмёт монеты, и есть риск усилить проклятие.';
        if (!window.confirm(`Снять проклятие с «${item.name}»? ${hint}`)) return;

        const { data, error } = await client.rpc('cleanse_artifact', {
            p_inventory_id: Number(item.id)
        });

        if (error) {
            console.error(error);
            toast(`Не удалось очистить: ${shortError(error)}`);
            return;
        }
        if (!data || data.ok !== true) {
            toast((data && data.error) || 'Не удалось очистить артефакт');
            return;
        }

        if (data.balance != null) channel.player.balance = Number(data.balance) || 0;

        await reloadInventory(channel.id);
        renderProfile();
        renderInventory();
        renderArtifacts();
        renderLoadout();

        if (data.method === 'failed') {
            toast(`Гадалка не справилась: проклятие «${item.name}» усилено, потрачено ${formatMoney(data.cost)}`);
        } else if (data.method === 'scroll') {
            toast(`Свиток очищения сжёг проклятие: ${item.name}`);
        } else {
            toast(`Гадалка сняла проклятие с «${item.name}» за ${formatMoney(data.cost)}`);
        }
    }

    /* Продажа: владельца строки и цену проверяет и считает только база (RPC sell_item). */
    async function sellItem(rawId) {
        const channel = currentChannel();
        if (!channel) return;

        const item = channel.inventory.find((entry) => String(entry.id) === String(rawId));
        if (!item) return;

        if (item.is_equipped) {
            toast('Сначала снимите предмет');
            return;
        }
        if (item.cursed) {
            toast('Проклятый артефакт продать нельзя');
            return;
        }
        if (String(item.rarity || '').toLowerCase() === 'hidden') {
            toast('Тайную рыбу продать нельзя');
            return;
        }

        const priceLabel = item.sell_price != null ? ` за ${formatMoney(item.sell_price)}` : '';
        if (!window.confirm(`Продать «${item.name}»${priceLabel}?`)) return;

        if (state.demo) {
            toast(`Демо-режим: ${item.name} не продаётся`);
            return;
        }
        if (!client) return;

        /* Количество не передаём: sell_item с null продаёт всю строку. */
        const { data, error } = await client.rpc('sell_item', {
            p_inventory_id: Number(item.id),
            p_quantity: null
        });
        if (error) {
            console.error(error);
            toast(`Не удалось продать: ${shortError(error)}`);
            return;
        }

        if (data && data.balance != null) channel.player.balance = Number(data.balance) || 0;

        await reloadInventory(channel.id);
        renderProfile();
        renderInventory();
        renderArtifacts();
        renderLoadout();
        toast(`Продано: ${item.name} (+${formatMoney(data && data.gold)})`);
    }

    /* Массовая продажа: каждая строка продаётся тем же RPC sell_item, поэтому
       цена, владелец и запреты остаются на стороне базы. */
    async function sellAllLoot() {
        if (state.sellAllInFlight) return;

        const channel = currentChannel();
        if (!channel) return;

        const items = sellableLoot();
        if (items.length === 0) {
            toast('Нет рыбы или сокровищ для продажи');
            return;
        }

        if (state.demo) {
            toast('Демо-режим: продажа недоступна');
            return;
        }
        if (!client) return;

        const count = items.reduce((sum, item) => sum + (Number(item.quantity) || 1), 0);
        const priced = items.every((item) => item.sell_price != null && Number.isFinite(Number(item.sell_price)));
        const total = items.reduce((sum, item) => sum + (Number(item.sell_price) || 0), 0);
        const priceLabel = priced ? ` на ${formatMoney(total)}` : '';
        if (!window.confirm(`Продать всю рыбу и сокровища (${count} ${plural(count, 'предмет', 'предмета', 'предметов')})${priceLabel}?`)) return;

        state.sellAllInFlight = true;
        const button = el('sell-all-loot');
        if (button) button.disabled = true;

        let soldCount = 0;
        let soldGold = 0;
        let newBalance = null;
        let failure = null;
        try {
            for (const item of items) {
                const { data, error } = await client.rpc('sell_item', {
                    p_inventory_id: Number(item.id),
                    p_quantity: null
                });

                if (error) {
                    failure = shortError(error);
                    break;
                }
                if (!data || data.ok !== true) {
                    failure = (data && data.message) || (data && data.error) || 'не удалось продать предмет';
                    break;
                }

                soldCount += Number(data.quantity) || Number(item.quantity) || 1;
                soldGold += Number(data.gold) || 0;
                if (data.balance != null) newBalance = Number(data.balance) || 0;
            }
        } catch (error) {
            console.error(error);
            failure = shortError(error);
        } finally {
            state.sellAllInFlight = false;
        }

        if (newBalance != null) channel.player.balance = newBalance;

        try {
            await reloadInventory(channel.id);
        } catch (error) {
            console.error(error);
        }
        renderProfile();
        renderInventory();
        renderArtifacts();
        renderLoadout();
        updateSellAllButton();

        if (soldCount > 0) {
            const suffix = failure ? `. Остановлено: ${failure}` : '';
            toast(`Продано ${soldCount} ${plural(soldCount, 'предмет', 'предмета', 'предметов')} на ${formatMoney(soldGold)}${suffix}`);
        } else {
            toast(`Не удалось продать: ${failure || 'неизвестная ошибка'}`);
        }
    }

    /* Демо-аквариум: те же рыбы, что в коллекции, плюс повторы — видно стаю. */
    function demoAquariumRows(channelIndex) {
        const now = Date.now();
        const base = (DEMO_FISH || []).map((fish, index) => ({
            id: `demo-aquarium-${channelIndex}-${index}`,
            itemId: fish.id,
            fishType: null,
            name: fish.name,
            rarity: fish.rarity,
            weight: 350 + index * 680,
            caughtAt: new Date(now - (index + 1) * 37 * 60000).toISOString()
        }));
        if (channelIndex !== 0) return base.slice(0, 4);
        [0, 1, 2].forEach((sourceIndex) => {
            base.push({
                ...base[sourceIndex],
                id: `demo-aquarium-${channelIndex}-extra-${sourceIndex}`,
                weight: 900 + sourceIndex * 540,
                caughtAt: new Date(now - (sourceIndex + 8) * 11 * 60000).toISOString()
            });
        });
        return base.slice(0, AQUARIUM_LIMIT_DEFAULT);
    }

    /* Рыбы, которые можно запустить: только item_type = fish, без мусора
       и сокровищ (они тоже лежат в инвентаре с типом FISH в старом UI). */
    function aquariumBagFish(channel) {
        if (!channel) return [];
        return (channel.inventory || []).filter((item) => String(item.kind || item.item_type || '').toLowerCase() === 'fish' && !['trash', 'treasure'].includes(String(item.rarity || '').toLowerCase()));
    }

    function aquariumRowHtml(row, source) {
        const rarity = String(row.rarity || 'common').toLowerCase();
        const rarityMeta = RARITY[rarity] || RARITY.common;
        const weight = Number(row.weight) > 0
            ? `Вес: ${(Number(row.weight) / 1000).toFixed(3)} кг`
            : '';
        const when = source === 'aquarium' && row.caughtAt ? relativeTime(row.caughtAt) : '';
        const meta = [weight, when].filter(Boolean).join(' · ');
        const itemId = source === 'aquarium' ? row.itemId : row.item_id;
        const name = source === 'aquarium' ? row.name : row.name;
        const action = source === 'aquarium' ? 'remove' : 'add';
        const id = source === 'aquarium' ? row.id : row.id;
        const locked = source === 'aquarium' && Boolean(row.locked);
        const aria = source === 'aquarium' ? 'Убрать рыбу в сумку' : 'Запустить рыбу в аквариум';
        return `<li class="aquarium-row aquarium-row-${source}${locked ? ' is-locked' : ''}" draggable="${locked ? 'false' : 'true'}"
                data-aquarium-id="${esc(id)}"
                data-drag-kind="${action === 'add' ? 'add' : 'remove'}"
                data-drag-id="${esc(id)}"
                data-aquarium-locked="${locked ? '1' : '0'}"
                tabindex="0">
            <img class="aquarium-thumb" data-src="${esc(fishImageUrl(itemMeta(itemId) || { id: itemId }))}" alt="" loading="lazy" draggable="false">
            <span class="aquarium-row-body">
                <span class="aquarium-row-name">${esc(name)}</span>
                <span class="aquarium-row-meta">${rarityMeta.icon} ${esc(RARITY_LABELS[rarity] || rarity)}${meta ? ' · ' + esc(meta) : ''}</span>
            </span>
            <button class="aquarium-row-action" type="button"
                data-aquarium-action="${action}"
                data-aquarium-id="${esc(id)}"
                title="${locked ? 'Заблокирована на 12 часов после добавления в аквариум' : aria}"
                aria-label="${locked ? 'Заблокирована на 12 часов' : aria}"
                ${locked ? 'disabled' : ''}
                draggable="false">${action === 'add' ? '+' : (locked ? '🔒' : '×')}</button>
        </li>`;
    }

    /* Список рыб и передача тех же строк в Phaser: один aquarium.id — одна рыба. */
    function renderAquarium() {
        const list = el('aquarium-list');
        const counter = el('aquarium-counter');
        const empty = el('aquarium-empty');
        if (!list) return;

        const channel = currentChannel();
        const rows = (channel && Array.isArray(channel.aquarium)) ? channel.aquarium : [];
        const bag = aquariumBagFish(channel);
        const limit = state.aquariumLimit;
        if (counter) counter.textContent = `${rows.length} / ${limit}`;
        if (empty) empty.hidden = rows.length > 0 || !channel;

        list.innerHTML = rows.map((row) => aquariumRowHtml(row, 'aquarium')).join('');

        const bagList = el('aquarium-bag-list');
        const bagCount = el('aquarium-bag-count');
        if (bagCount) bagCount.textContent = String(bag.length);
        if (bagList) {
            bagList.innerHTML = bag.length
                ? bag.map((item) => aquariumRowHtml(item, 'bag')).join('')
                : '<li class="aquarium-empty-row">В инвентаре нет рыб — поймайте кого-нибудь.</li>';
        }

        initAquariumImages();
        loadAquariumBg();

        if (window.Aquarium) {
            try {
                const aquariumRows = (rows || []).map((row) => {
                    const itemId = String((row && (row.itemId || row.item_id)) || '');
                    const meta = itemMeta(itemId);
                    return {
                        ...row,
                        spritePath: (meta && meta.sprite_path) || row.spritePath || row.sprite_path || null
                    };
                });
                window.Aquarium.setFish(aquariumRows, limit);
            } catch (error) {
                console.warn('aquarium scene:', error);
            }
        }
    }

    /* Наведение на строку подсвечивает рыбу, наведение на рыбу — строку.
       Перетаскивание: из сумки на сцену — добавить, из аквариума в сумку — убрать. */
    function bindAquarium() {
        const list = el('aquarium-list');
        const bagList = el('aquarium-bag-list');
        const panel = el('aquarium-panel');
        const stage = el('aquarium-stage');
        const dropHint = el('aquarium-drop-hint');
        if (!list) return;

        const rowFrom = (node) => (node && node.closest ? node.closest('[data-aquarium-id]') : null);
        const clearDrop = () => {
            state.aquariumDrag = null;
            if (stage) stage.classList.remove('is-drop-target');
            if (list) list.classList.remove('is-drop-target');
            if (bagList) bagList.classList.remove('is-drop-target');
            if (dropHint) dropHint.hidden = true;
        };

        list.addEventListener('pointerover', (event) => {
            const row = rowFrom(event.target);
            if (row && window.Aquarium) window.Aquarium.highlight(row.dataset.aquariumId);
        });
        list.addEventListener('pointerout', (event) => {
            const row = rowFrom(event.target);
            if (!row || row.contains(event.relatedTarget)) return;
            if (window.Aquarium) window.Aquarium.highlight(null);
        });
        list.addEventListener('focusin', (event) => {
            const row = rowFrom(event.target);
            if (row && window.Aquarium) window.Aquarium.highlight(row.dataset.aquariumId);
        });
        list.addEventListener('focusout', (event) => {
            const row = rowFrom(event.target);
            if (!row || row.contains(event.relatedTarget)) return;
            if (window.Aquarium) window.Aquarium.highlight(null);
        });
        [list, bagList].forEach((node) => {
            if (!node) return;
            node.addEventListener('dragstart', (event) => {
                const row = rowFrom(event.target);
                if (!row) return;
                if (row.dataset.aquariumLocked === '1' && row.dataset.dragKind === 'remove') {
                    event.preventDefault();
                    return;
                }
                state.aquariumDrag = {
                    kind: row.dataset.dragKind === 'remove' ? 'remove' : 'add',
                    id: row.dataset.dragId
                };
                if (event.dataTransfer) {
                    event.dataTransfer.effectAllowed = state.aquariumDrag.kind === 'add' ? 'copy' : 'move';
                    try { event.dataTransfer.setData('text/plain', row.dataset.dragId); } catch (e) {}
                }
            });
            node.addEventListener('dragend', clearDrop);
        });

        if (stage) {
            stage.addEventListener('dragover', (event) => {
                if (!state.aquariumDrag || state.aquariumDrag.kind !== 'add') return;
                event.preventDefault();
                if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
                stage.classList.add('is-drop-target');
                if (dropHint) dropHint.hidden = false;
            });
            stage.addEventListener('dragleave', (event) => {
                if (stage.contains(event.relatedTarget)) return;
                stage.classList.remove('is-drop-target');
                if (dropHint) dropHint.hidden = true;
            });
            stage.addEventListener('drop', (event) => {
                const drag = state.aquariumDrag;
                if (!drag || drag.kind !== 'add') { clearDrop(); return; }
                event.preventDefault();
                clearDrop();
                addAquariumFish(drag.id);
            });
        }

        /* Перенос между списками: в аквариум — из сумки, в сумку — из аквариума.
           Список-источник сам по себе не считается зоной сброса, поэтому
           отпускание мыши над исходным списком ничего не удаляет. */
        if (list) {
            list.addEventListener('dragover', (event) => {
                if (!state.aquariumDrag || state.aquariumDrag.kind !== 'add') return;
                event.preventDefault();
                if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
                list.classList.add('is-drop-target');
            });
            list.addEventListener('dragleave', (event) => {
                if (list.contains(event.relatedTarget)) return;
                list.classList.remove('is-drop-target');
            });
            list.addEventListener('drop', (event) => {
                const drag = state.aquariumDrag;
                if (!drag || drag.kind !== 'add') { clearDrop(); return; }
                event.preventDefault();
                clearDrop();
                addAquariumFish(drag.id);
            });
        }

        if (bagList) {
            bagList.addEventListener('dragover', (event) => {
                if (!state.aquariumDrag || state.aquariumDrag.kind !== 'remove') return;
                event.preventDefault();
                if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
                bagList.classList.add('is-drop-target');
            });
            bagList.addEventListener('dragleave', (event) => {
                if (bagList.contains(event.relatedTarget)) return;
                bagList.classList.remove('is-drop-target');
            });
            bagList.addEventListener('drop', (event) => {
                const drag = state.aquariumDrag;
                if (!drag || drag.kind !== 'remove') { clearDrop(); return; }
                event.preventDefault();
                clearDrop();
                removeAquariumFish(drag.id);
            });
        }

        document.addEventListener('click', (event) => {
            const action = event.target.closest('[data-aquarium-action]');
            if (!action) return;
            event.preventDefault();
            if (action.dataset.aquariumAction === 'add') addAquariumFish(action.dataset.aquariumId);
            else if (action.dataset.aquariumLocked !== '1') removeAquariumFish(action.dataset.aquariumId);
        });

        list.addEventListener('click', (event) => {
            if (event.target.closest('[data-aquarium-action]')) return;
            const row = rowFrom(event.target);
            if (row && window.Aquarium) window.Aquarium.focus(row.dataset.aquariumId);
        });

        if (window.Aquarium && window.Aquarium.onHover) {
            window.Aquarium.onHover((id) => {
                list.querySelectorAll('.aquarium-row').forEach((row) => {
                    row.classList.toggle('is-hovered', id != null && row.dataset.aquariumId === String(id));
                });
            });
        }
    }

    /* Перетаскивание в аквариум. В демо данные меняются локально, в базе —
       через RPC aquarium_add_item / aquarium_remove_item (миграция 74). */
    async function addAquariumFish(inventoryId) {
        const channel = currentChannel();
        if (!channel || state.aquariumBusy) return;
        const item = (channel.inventory || []).find((entry) => entry.id === String(inventoryId));
        if (!item) return;
        const current = Array.isArray(channel.aquarium) ? channel.aquarium : [];
        const limit = state.aquariumLimit;
        if (current.length >= limit) {
            toast(`В аквариуме уже ${limit} рыб — сначала уберите кого-нибудь.`);
            return;
        }

        if (state.demo) {
            const weight = 600;
            current.push({
                id: `demo-aquarium-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                itemId: item.item_id,
                fishType: null,
                name: item.name,
                rarity: item.rarity || 'common',
                weight,
                caughtAt: new Date().toISOString()
            });
            channel.aquarium = current;
            if (Number(item.quantity) > 1) item.quantity = Number(item.quantity) - 1;
            else channel.inventory = channel.inventory.filter((entry) => entry.id !== item.id);
            renderAll();
            toast(`${item.name} — в аквариуме`);
            return;
        }

        if (!SUPABASE_READY || !client) return;
        state.aquariumBusy = true;
        try {
            const { data, error } = await client.rpc('aquarium_add_item', {
                p_channel_id: Number(channel.id),
                p_inventory_id: Number(inventoryId)
            });
            if (error) throw error;
            if (!data || data.ok !== true) {
                toast(data && data.code === 'limit'
                    ? 'В аквариуме нет места.'
                    : 'Эту рыбу не удалось запустить.');
                return;
            }
            await loadChannel(channel.id);
            renderAll();
            toast(`${data.name || 'Рыба'} — в аквариуме`);
        } catch (error) {
            console.warn('aquarium_add_item:', error && error.message);
            toast('Добавление из кабинета пока недоступно в базе.');
        } finally {
            state.aquariumBusy = false;
        }
    }

    async function removeAquariumFish(aquariumId) {
        const channel = currentChannel();
        if (!channel || state.aquariumBusy) return;
        const rows = Array.isArray(channel.aquarium) ? channel.aquarium : [];
        const row = rows.find((entry) => entry.id === String(aquariumId));
        if (!row) return;

        if (state.demo) {
            channel.aquarium = rows.filter((entry) => entry.id !== row.id);
            if (!Array.isArray(channel.inventory)) channel.inventory = [];
            channel.inventory.unshift({
                id: `demo-inventory-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                item_id: row.itemId,
                item_type: 'FISH',
                name: row.name,
                rarity: row.rarity,
                quantity: 1,
                is_equipped: false,
                meta: row.weight > 0 ? `Вес: ${(row.weight / 1000).toFixed(3)} кг` : ''
            });
            renderAll();
            toast(`${row.name} — обратно в сумку`);
            return;
        }

        if (!SUPABASE_READY || !client) return;
        state.aquariumBusy = true;
        try {
            const { data, error } = await client.rpc('aquarium_remove_item', {
                p_channel_id: Number(channel.id),
                p_aquarium_id: Number(aquariumId)
            });
            if (error) throw error;
            if (!data || data.ok !== true) {
                if (data && data.code === 'no_space') {
                    toast(`В инвентаре нет места (лимит ${data.limit || ''}).`);
                } else if (data && data.code === 'locked') {
                    toast('Рыба заблокирована на 12 часов после добавления в аквариум.');
                } else {
                    toast('Эту рыбу не удалось вернуть в сумку.');
                }
                return;
            }
            await loadChannel(channel.id);
            renderAll();
            toast(`${data.name || row.name} — обратно в сумку`);
        } catch (error) {
            console.warn('aquarium_remove_item:', error && error.message);
            toast('Удаление из кабинета пока недоступно в базе.');
        } finally {
            state.aquariumBusy = false;
        }
    }

    function startDemo() {
        state.demo = true;
        state.userId = null;
        state.botChannel = null;
        state.channels = clone(DEMO_CHANNELS).map((channel, index) => ({
            ...channel,
            inventory: channel.inventory.map((item, i) => ({
                ...item,
                id: `${channel.id}-${i}`
            })),
            /* Демо-баффы: остаток считаем от входа в демо, чтобы таймер шёл. */
            buffs: (channel.buffs || []).map(({ minutesLeft, ...buff }) => ({
                ...buff,
                ends_at: new Date(Date.now() + minutesLeft * 60 * 1000).toISOString()
            })),
            caughtFish: new Set(index === 0
                                 ? ['perch', 'pike', 'golden_carp']
                 : ['perch', 'roach']),
            aquarium: demoAquariumRows(index)
        }));

        state.aquariumLimit = AQUARIUM_LIMIT_DEFAULT;
        const saved = savedChannel();
        state.channelId = state.channels.some((channel) => channel.id === saved)
            ? saved
            : state.channels[0].id;
        state.username = state.channels[0].player.username;

        /* Демо: магазин артефактов открыт только на втором канале — так видно
           и уведомление про другой канал, и переход к артефактам. */
        state.shopState = new Map();
        state.shopAnnounced = new Map();
        if (state.channels[0]) state.shopState.set(state.channels[0].id, 0);
        if (state.channels[1]) state.shopState.set(state.channels[1].id, Date.now() + 8 * 60 * 1000);
        state.shopWasOpen = isArtifactShopOpen(state.channelId);

        /* Демо: пример объявления, чтобы было видно, как оно выглядит. */
        state.announcements = [
            {
                id: 'demo-announcement',
                type: 'info',
                title: 'Тестовое объявление',
                body: 'Так выглядит объявление в кабинете. Оно обновляется само.',
                channel_id: null,
                starts_at: new Date().toISOString(),
                ends_at: null,
                completed_at: null,
                created_at: new Date().toISOString()
            }
        ];

        setStatus('Демо-данные', true);
        startAnnouncementTimer();
        renderAll();
        showTab('profile');
        toast('Демо-режим: два канала, данные ненастоящие');
    }

    function toggleDemo() {
        if (state.demo) {
            state.demo = false;
            state.channels = [];
            state.channelId = null;
            state.username = '';
            state.shopState = new Map();
            state.shopWasOpen = false;
            state.announcements = [];
            stopAnnouncementTimer();
            if (state.session) { loadPlayer(); return; }
            setStatus('Гостевой режим', false);
            renderShop();
            renderAnnouncements();
            renderAuthOnly();
            renderChannels();
            renderChip();
            return;
        }

        if (state.session) { loadPlayer(); return; }
        startDemo();
    }

    /* Supabase хранит сессию под ключом sb-<project-ref>-auth-token.
       Если signOut не смог удалить её (офлайн/истёкший токен), чистим
       ключи вручную — иначе после перезагрузки пользователь снова войдёт. */
    function clearSupabaseSessionStorage() {
        let ref = '';
        try { ref = new URL(SUPABASE_URL).hostname.split('.')[0]; } catch (e) { return; }
        if (!ref) return;

        const keys = [`sb-${ref}-auth-token`, `sb-${ref}-auth-token-code-verifier`];
        for (const key of keys) {
            try { localStorage.removeItem(key); } catch (e) { /* приватный режим */ }
            try { sessionStorage.removeItem(key); } catch (e) { /* приватный режим */ }
        }
    }

    async function logout() {
        try {
            if (client) {
                /* Не ждём бесконечно: в офлайне signOut может зависнуть
                   на ретраях. Локальные ключи всё равно очистим ниже. */
                await Promise.race([
                    client.auth.signOut(),
                    new Promise((resolve) => setTimeout(resolve, 5000))
                ]);
            }
        } catch (error) {
            console.error(error);
        } finally {
            clearSupabaseSessionStorage();
        }

        unsubscribeShopState();
        unsubscribeAnnouncements();

        if (shopTicker) {
            clearInterval(shopTicker);
            shopTicker = null;
        }
        shopPollAt = 0;

        state.session = false;
        state.loaded = false;
        state.demo = false;
        state.userId = null;
        state.channels = [];
        state.channelId = null;
        state.username = '';
        state.botChannel = null;
        state.shopState = new Map();
        state.shopAnnounced = new Map();
        state.shopWasOpen = false;
        state.shopItemsByRarity = new Map();

        setStatus('Гостевой режим', false);
        renderAuthOnly();
        renderChannels();
        renderChip();
        renderProfile();
        renderInventory();
        renderArtifacts();
        renderLoadout();
        renderShop();
        stopAnnouncementTimer();
        renderAnnouncements();
        toast('Вы вышли из аккаунта');
    }

    function handleLogin() {
        if (state.demo) {
            state.demo = false;
            state.channels = [];
            state.channelId = null;
            state.username = '';
            state.shopState = new Map();
            state.shopWasOpen = false;
            setStatus('Гостевой режим', false);
            renderShop();
            renderAnnouncements();
            renderAuthOnly();
            renderChannels();
            renderChip();
        }

        /* Сессия уже есть: повторяем загрузку профиля, а не новый OAuth. */
        if (state.session) {
            if (state.loaded) logout();
            else loadPlayer();
            return;
        }

        if (!SUPABASE_READY) {
            el('setup-notice').hidden = false;
            toast('Кабинет временно недоступен. Попробуйте позже.');
            return;
        }

        client.auth.signInWithOAuth({
            provider: 'twitch',
            options: { redirectTo: redirectUrl() }
        }).then(({ error }) => {
            if (!error) return;
            console.error(error);
            toast(`Вход через Twitch не удался: ${shortError(error)}`);
        });
    }

    /* Сессию после redirect разбирает supabase-js; здесь только догружаем данные. */
    async function startSession() {
        if (!SUPABASE_READY) {
            document.body.classList.remove('auth-pending');
            setStatus('Гостевой режим', false);
            renderAuthOnly();
            return;
        }

        /* Страховка только на случай зависшего getSession. Как только сессия
           получена, таймер снимаем: loadPlayer может грузиться долго, и
           auth-pending должен держаться до конца загрузки профиля. */
        let sessionGuard = setTimeout(() => document.body.classList.remove('auth-pending'), 5000);

        try {
            const { data, error } = await client.auth.getSession();
            clearTimeout(sessionGuard);
            sessionGuard = null;
            if (error) throw error;
            if (!data.session) {
                document.body.classList.remove('auth-pending');
                setStatus('Гостевой режим', false);
                renderAuthOnly();
                await finishBadgeAuthorization();
                return;
            }
            state.session = true;
            await loadPlayer();
            await finishBadgeAuthorization();
        } catch (error) {
            console.error(error);
            setStatus('Гостевой режим', false);
            renderAuthOnly();
            toast(`Не удалось восстановить сессию: ${shortError(error)}`);
        } finally {
            if (sessionGuard) clearTimeout(sessionGuard);
            document.body.classList.remove('auth-pending');
        }
    }

    function bind() {
        /* Навигация, вход и смена канала висят здесь, а не в onclick:
           так страница открывается со строгой CSP без 'unsafe-inline'. */
        document.addEventListener('click', (event) => {
            const tab = event.target.closest('[data-tab]');
            if (tab) {
                showTab(tab.dataset.tab);
                return;
            }

            const action = event.target.closest('[data-action]');
            if (!action) return;

            if (action.dataset.action === 'login') handleLogin();
            else if (action.dataset.action === 'demo') toggleDemo();
            else if (action.dataset.action === 'refresh-all') refreshAllData();
            else if (action.dataset.action === 'bot-connect') botChannelAction('request_bot_channel');
            else if (action.dataset.action === 'bot-disconnect') botChannelAction('disable_bot_channel');
            else if (action.dataset.action === 'bot-badge') startBadgeAuthorization();
        });

        const channelSelect = el('channel-select');
        if (channelSelect) {
            channelSelect.addEventListener('change', () => selectChannel(channelSelect.value));
        }

        document.querySelectorAll('[data-filter]').forEach((select) => {
            select.addEventListener('change', () => setFilter(select.dataset.filter, select.value));
        });

        const searchInput = el('filter-search');
        if (searchInput) {
            searchInput.addEventListener('input', () => setFilter('q', searchInput.value));
        }

        const feedbackForm = el('feedback-form');
        if (feedbackForm) {
            feedbackForm.addEventListener('submit', (event) => {
                event.preventDefault();
                submitFeedback();
            });
        }
        const feedbackMessage = el('feedback-message');
        if (feedbackMessage) feedbackMessage.addEventListener('input', updateFeedbackCounter);

        el('inventory-grid').addEventListener('click', (event) => {
            const button = event.target.closest('[data-action="equip"], [data-action="unequip"]');
            if (!button || button.disabled) return;
            changeEquipment(button.dataset.action, button.dataset.id);
        });

        const loadoutGrid = el('loadout-grid');
        if (loadoutGrid) {
            loadoutGrid.addEventListener('click', (event) => {
                const button = event.target.closest('[data-action="equip"], [data-action="unequip"]');
                if (!button || button.disabled) return;
                changeEquipment(button.dataset.action, button.dataset.id);
            });
        }

        document.addEventListener('click', (event) => {
            const button = event.target.closest('[data-action="sell"]');
            if (!button || button.disabled) return;
            sellItem(button.dataset.id);
        });

        document.addEventListener('click', (event) => {
            const button = event.target.closest('[data-action="sell-all-loot"]');
            if (!button || button.disabled) return;
            sellAllLoot();
        });

        document.addEventListener('click', (event) => {
            const button = event.target.closest('[data-action="cleanse"]');
            if (!button || button.disabled) return;
            cleanseCursedArtifact(button.dataset.id);
        });

        document.addEventListener('click', (event) => {
            const button = event.target.closest('[data-action="refresh-chances"]');
            if (!button || button.disabled) return;
            requestChancesRefresh(button.dataset.channel);
        });

        document.addEventListener('click', (event) => {
            const page = event.target.closest('[data-action="shop-rarity"]');
            if (page) {
                state.shopRarity = page.dataset.rarity;
                renderShop();
                ensureShopItems();
                return;
            }

            const buy = event.target.closest('[data-action="shop-buy"]');
            if (buy && !buy.disabled) {
                buyShopItem(buy.dataset.item, buy.dataset.kind);
                return;
            }

            const artifacts = event.target.closest('[data-action="open-artifacts"]');
            if (artifacts) {
                showTab('shop');
                openShopTab({ artifacts: true });
                return;
            }

            const otherChannel = event.target.closest('[data-action="switch-shop-channel"]');
            if (otherChannel) {
                selectChannel(otherChannel.dataset.channel);
                showTab('shop');
            }
        });

        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState !== 'visible') return;
            refreshSellPrices();
            loadShopState();
            /* Статус бота меняет бот или админ-панель: обновляем при возврате. */
            refreshBotChannel();
        });

        /* Бот пишет сигнал раз в две минуты: статус перечитываем без перезагрузки страницы. */
        setInterval(() => {
            if (document.visibilityState === 'hidden') return;
            loadBotStatus().then(renderBotStatus);
        }, 60 * 1000);

        window.addEventListener('resize', scheduleCatchesMinHeight);
        if (document.fonts && document.fonts.ready) {
            document.fonts.ready.then(scheduleCatchesMinHeight);
        }

        if (!SUPABASE_READY) el('setup-notice').hidden = false;
    }

    window.showTab = showTab;
    window.toggleDemo = toggleDemo;
    window.handleLogin = handleLogin;
    window.setFilter = setFilter;
    window.selectChannel = selectChannel;
    window.refreshAllData = refreshAllData;

    document.addEventListener('DOMContentLoaded', () => {
        bind();
        bindAquarium();
        window.addEventListener('aquarium-scene-drop-inventory', (event) => {
            const id = event && event.detail && event.detail.id;
            if (id) removeAquariumFish(id);
        });
        renderChannels();
        /* До входа вкладка бота объясняет, что нужен Twitch. */
        renderBotChannel();
        /* Гостевой экран не показываем до проверки сессии. */
        setStatus('Проверка входа…', true);
        startSession();
    });
})();
