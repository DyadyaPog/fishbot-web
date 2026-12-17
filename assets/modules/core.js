// Ядро кабинета: конфиг, состояние, авторизация, загрузка данных и навигация.
// Модуль без сборки; вкладки подключаются фабриками из ./tabs/*.js.

/* Версия из адреса core.js (?v=) переходит во все вкладки. Так браузер
   загружает один согласованный набор модулей, а не смесь из кэша. */
const MODULE_VERSION = new URL(import.meta.url).search;
const [
    { createBotTab },
    { createProfileTab },
    { createCollectionTab },
    { createInventoryTab },
    { createShopTab },
    { createFeedbackTab },
    { createAquariumTab }
] = await Promise.all([
    import(`./tabs/bot.js${MODULE_VERSION}`),
    import(`./tabs/profile.js${MODULE_VERSION}`),
    import(`./tabs/collection.js${MODULE_VERSION}`),
    import(`./tabs/inventory.js${MODULE_VERSION}`),
    import(`./tabs/shop.js${MODULE_VERSION}`),
    import(`./tabs/feedback.js${MODULE_VERSION}`),
    import(`./tabs/aquarium.js${MODULE_VERSION}`)
]);

/* Кабинет игрока — статическая страница поверх Supabase.
 * Вход через Twitch (Supabase Auth), данные — строки игрока из Postgres.
 * Канал не задаётся в конфиге: после входа список приходит из view my_channels.
 * Без Supabase-конфига и сети остаётся демо-режим.
 */
const CONFIG = window.FISHBOT_CONFIG || {};
/* Единый контракт из бота: типы предметов и лимиты. Генерируется
   fishBot/scripts/export-contract.mjs, руками не правится. */
const CONTRACT = window.FISHBOT_CONTRACT || {};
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
/* Провайдер входа в Supabase Auth. 'custom:twitch' — свой OAuth-провайдер
   без почты; 'twitch' — встроенный провайдер Supabase, он всегда просит
   scope user:read:email. Значение задаётся в config.js. */
const TWITCH_AUTH_PROVIDER = String(CONFIG.twitchAuthProvider || 'custom:twitch').trim();

/* PKCE: токены не приходят в URL-фрагменте, обмен идёт по коду.
   Redirect URL в Supabase остаётся тем же, что и для implicit. */
const client = SUPABASE_READY
    ? window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
        auth: { flowType: 'pkce', detectSessionInUrl: true }
    })
    : null;
const STORAGE_KEY = 'fishbot.channel';
const ITEMS_CACHE_KEY = 'fishbot.items.catalog.v5';
/* Колонки витрины: с шагом 88 добавились данные рыбы. Старый набор нужен,
   пока база не догнала код: карточки останутся без веса и типа. */
const ITEMS_SELECT = 'id,name,rarity,price,kind,description,image_path,sprite_path,type_modifiers,rarity_modifiers';
const ITEMS_CACHE_AT_KEY = 'fishbot.items.catalog.at';
const ITEMS_CACHE_TTL = 60 * 60 * 1000;
const MAX_CATCHES = 10;
/* Запасной предел: демо-режим и база без aquarium_capacity. В бою число
   приходит из RPC (база + купленные слоты), константа — из контракта. */
const AQUARIUM_LIMIT_DEFAULT = Number(CONTRACT.aquarium && CONTRACT.aquarium.baseLimit) || 10;
const FEEDBACK_MIN_CHARS = 20;
const FEEDBACK_MAX_CHARS = 500;
const FEEDBACK_MIN_WORDS = 3;
/* Общая версия набора картинок рыб (из config.js). Меняется при обновлении изображений. */
const IMAGES_VERSION = Number(CONFIG.imagesVersion) || 1;

/* Типы предметов в базе строчные (enum item_kind), в интерфейсе — заглавные.
   Соответствие приходит из assets/contract.js (источник — конфиг бота). */
const ITEM_KIND_TO_TYPE = CONTRACT.itemKindToType || {};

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
    const rules = CONTRACT.inventory || { base: 10, perLevels: 5, maxBonus: 10 };
    const base = Number(rules.base) || 10;
    const perLevels = Number(rules.perLevels) || 5;
    const maxBonus = Number(rules.maxBonus) || 10;
    const safeLevel = Math.max(0, Number(level) || 0);
    return base + Math.min(maxBonus, Math.floor(safeLevel / perLevels));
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

/* Демо-коллекция: рыбы всех редкостей для показа без сети.
   Поля совпадают с таблицей лута: вес, цена и тип. Тайной рыбы здесь нет. */
const DEMO_FISH = [
    { id: 'roach', name: 'Плотва', rarity: 'common', description: 'Стайная рыбка у поверхности воды.', minPrice: 6, maxPrice: 9, minWeight: 30, maxWeight: 1800, fishType: 'surface' },
    { id: 'perch', name: 'Окунь', rarity: 'common', description: 'Полосатый хищник средних вод.', minPrice: 7, maxPrice: 10, minWeight: 60, maxWeight: 4800, fishType: 'predator' },
    { id: 'pike', name: 'Щука', rarity: 'uncommon', description: 'Засадный хищник, берёт крупную добычу.', minPrice: 22, maxPrice: 32, minWeight: 500, maxWeight: 28400, fishType: 'predator' },
    { id: 'catfish', name: 'Сом', rarity: 'uncommon', description: 'Донный усач, любит глубокие ямы.', minPrice: 25, maxPrice: 37, minWeight: 2000, maxWeight: 130000, fishType: 'bottom' },
    { id: 'salmon', name: 'Лосось', rarity: 'rare', description: 'Сильный хищник, идёт против течения.', minPrice: 53, maxPrice: 79, minWeight: 1500, maxWeight: 35890, fishType: 'predator' },
    { id: 'golden_fish', name: 'Золотая рыбка', rarity: 'epic', description: 'Маленькая, но очень дорогая редкость.', minPrice: 129, maxPrice: 194, minWeight: 100, maxWeight: 3000, fishType: 'midwater' },
    { id: 'golden_carp', name: 'Золотой карп', rarity: 'legendary', description: 'Символ богатства и удачи.', minPrice: 408, maxPrice: 612, minWeight: 5000, maxWeight: 20000, fishType: 'midwater' },
    { id: 'starry_ray', name: 'Звёздный скат', rarity: 'mythic', description: 'Мифический скат из глубин.', minPrice: 1416, maxPrice: 2124, minWeight: 200000, maxWeight: 400000, fishType: 'bottom' }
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
            { item_id: 'fish_mythic_1', item_type: 'FISH', name: 'Лунный карп', rarity: 'mythic', quantity: 1, is_equipped: false, weight: 12600, minWeight: 1000, maxWeight: 20000, price: 4200, fish_type: 'surface', aq: { meals: 32 }, meta: 'Цена продажи: 4200 💰' },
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
            { item_id: 'fish_rare_2', item_type: 'FISH', name: 'Зеркальный карп', rarity: 'rare', quantity: 1, is_equipped: false, weight: 4200, minWeight: 500, maxWeight: 8000, price: 74, fish_type: 'midwater', aq: { meals: 21 }, meta: 'Цена продажи: 74 💰' },
            { item_id: 'fish_common_2', item_type: 'FISH', name: 'Окунь', rarity: 'common', quantity: 4, is_equipped: false, weight: 350, minWeight: 100, maxWeight: 1000, price: 9, fish_type: 'midwater', aq: { meals: 2 }, meta: 'Цена продажи: 9 💰' },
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
    /* Рыбы текущего канала: только пойманные, из my_caught_fish_stats. */
    fishMeta: new Map(),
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
    /* Realtime-канал channels: статус бота на своём канале. */
    botChannelChannel: null,
    /* Realtime-канал bot_heartbeat: сигнал «бот жив». */
    botHeartbeatChannel: null,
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
                    id: String(x.id),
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
        const { data, error } = await client.from('items_public').select(ITEMS_SELECT);
        if (error) throw error;
        state.itemsCatalog = new Map((data || []).map((x) => [String(x.id), {
            id: String(x.id),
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
    return state.itemsCatalog.get(String(id)) || state.fishMeta.get(String(id)) || null;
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

/* Первое положительное число из перечисленных: вес рыбы приходит и
   отдельным полем (демо), и из meta (строки из базы). */
function firstNumber(...values) {
    for (const value of values) {
        const number = Number(value);
        if (Number.isFinite(number) && number > 0) return number;
    }
    return 0;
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
    const rawKind = String(row.item_type || '').toLowerCase();
    return {
        id: String(row.id),
        item_id: row.item_id,
        /* Исходный тип строки inventory: fish/treasure/trash. UI-тип ниже
           сводит рыбу, мусор и сокровища к FISH. */
        kind: rawKind,
        item_type: uiType(row.item_type),
        /* У рыбы нет id вместо имени: при сбое RPC показываем понятную подпись. */
        name: item.name || (rawKind === 'fish' ? 'Название недоступно' : row.item_id),
        rarity: item.rarity || 'common',
        /* Цену продажи ставит attachSellPrices() из RPC, а не браузер. */
        sell_price: null,
        quantity: Number(row.quantity) || 1,
        is_equipped: Boolean(row.is_equipped),
        /* Замок продажи: рыба с закрытым замком не продаётся.
           Флаг лежит в meta и переезжает вместе с рыбой в аквариум. */
        sell_locked: String(rawMeta.sell_locked) === 'true',
        /* Вес и прогресс рыбы: в инвентаре они лежат в meta, но карточке аквариума
           нужны отдельными полями — иначе их пришлось бы разбирать из строки. */
        weight: firstNumber(row.weight, rawMeta.weight),
        minWeight: firstNumber(row.minWeight, rawMeta.minWeight, rawMeta.min_weight),
        maxWeight: firstNumber(row.maxWeight, rawMeta.maxWeight, rawMeta.max_weight),
        fishType: (row.fish_type || rawMeta.fish_type || rawMeta.fishType)
            ? String(row.fish_type || rawMeta.fish_type || rawMeta.fishType)
            : null,
        aq: {
            meals: Math.max(0, Math.floor(Number(
                (row.aq && row.aq.meals) || (rawMeta.aq && rawMeta.aq.meals)
            ) || 0))
        },
        createdAt: row.created_at || null,
        unique: Boolean(row.unique || rawMeta.unique),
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
    const minWeight = Number(rawMeta.minWeight || rawMeta.min_weight);
    const maxWeight = Number(rawMeta.maxWeight || rawMeta.max_weight);
    return {
        id: String(row.id),
        itemId: String(row.item_id || ''),
        fishType: (rawMeta.fish_type || rawMeta.fishType)
            ? String(rawMeta.fish_type || rawMeta.fishType)
            : null,
        name: String(rawMeta.name || item.name || 'Название недоступно'),
        rarity: String(rawMeta.rarity || item.rarity || 'common').toLowerCase(),
        weight: Number.isFinite(weight) ? weight : 0,
        minWeight: Number.isFinite(minWeight) ? minWeight : 0,
        maxWeight: Number.isFinite(maxWeight) ? maxWeight : 0,
        price: Number(rawMeta.price) || 0,
        unique: Boolean(rawMeta.unique),
        /* Прогресс рыбы (шаг 80): число кормлений. Размер считается по весу
           относительно вида и по этим кормлениям, отдельно не хранится. */
        aq: (function () {
            const raw = (rawMeta.aq && typeof rawMeta.aq === 'object') ? rawMeta.aq : {};
            return { meals: Math.max(0, Math.floor(Number(raw.meals) || 0)) };
        })(),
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
            caughtFish: new Map(),
            fishDetails: new Map()
        }));

        const saved = savedChannel();
        state.channelId = state.channels.some((channel) => channel.id === saved)
            ? saved
            : (state.channels[0] ? state.channels[0].id : null);

        if (state.channelId) await loadChannel(state.channelId);

        /* Статус бота на своём канале + подписка на изменения. */
        await refreshBotChannel();
        subscribeBotChannel();
        subscribeBotHeartbeat();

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

    const [inventory, catches, chances, buffs, aquarium, capacity, aqStatus, fishStats, fishTotal, fishRarities] = await Promise.all([
        /* Справочник items подгружается отдельно и кэшируется локально,
           поэтому здесь только данные игрока — без join и без дублирования
           метаданных. */
        client.from('inventory')
            .select('id,item_id,item_type,quantity,meta,is_equipped,expires_at,created_at')
            .eq('channel_id', channelId)
            .eq('user_id', state.userId)
            .order('item_type')
            .order('id'),
        /* Последние уловы — именно журнал catches: это лента конкретных
           событий. Коллекция считается по истории (my_caught_fish_stats), а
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
        client.rpc('aquarium_capacity', { p_channel_id: Number(channelId) }),
        /* Прогресс аквариума (шаг 80): таблицы может ещё не быть, канал не ломаем. */
        client.rpc('aquarium_cabinet_status', { p_channel_id: Number(channelId) }),
        /* Только пойманные рыбы: имя, редкость, картинка и описание. */
        client.rpc('my_caught_fish_stats', { p_channel_id: Number(channelId) }),
        /* Сколько всего видов: для закрытых карточек без имён и редкости. */
        client.rpc('fish_species_total'),
        /* Сколько видов в каждой редкости: только числа для группировки. */
        client.rpc('fish_species_rarity_totals')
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

    /* Метаданные рыб: в items_public рыб больше нет, поэтому имя, редкость
       и картинку даёт RPC только для пойманных видов текущего канала. */
    channel.caughtFish = new Map();
    channel.fishDetails = new Map();
    channel.fishTotal = 0;
    channel.fishRarityTotals = new Map();
    channel.fishStatsError = false;
    channel.fishTotalError = false;
    channel.fishRarityError = false;
    channel.fishError = null;
    state.fishMeta = new Map();
    if (fishStats.error) {
        channel.fishStatsError = true;
        channel.fishError = shortError(fishStats.error);
        console.warn('my_caught_fish_stats:', fishStats.error.message);
    } else {
        const rows = fishStats.data || [];
        channel.fishDetails = new Map(rows.map((row) => {
            const id = String(row.item_id);
            return [id, {
                id,
                kind: 'fish',
                name: row.name || 'Название недоступно',
                rarity: row.rarity || 'common',
                description: row.description || '',
                image_path: row.image_path || null,
                sprite_path: row.sprite_path || null,
                price: Number(row.price) || 0,
                minWeight: Number(row.min_weight) || 0,
                maxWeight: Number(row.max_weight) || 0,
                fishType: row.fish_type ? String(row.fish_type) : ''
            }];
        }));
        state.fishMeta = channel.fishDetails;
        channel.caughtFish = new Map(rows.map((row) => [
            String(row.item_id), Math.max(0, Number(row.catches) || 0)
        ]));
    }
    if (fishTotal.error) {
        channel.fishTotalError = true;
        channel.fishError = channel.fishError || shortError(fishTotal.error);
        console.warn('fish_species_total:', fishTotal.error.message);
        channel.fishTotal = channel.fishDetails.size;
    } else {
        const total = Number(fishTotal.data);
        channel.fishTotal = Number.isFinite(total) && total >= 0
            ? total
            : channel.fishDetails.size;
    }
    if (fishRarities.error) {
        channel.fishRarityError = true;
        channel.fishError = channel.fishError || shortError(fishRarities.error);
        console.warn('fish_species_rarity_totals:', fishRarities.error.message);
    } else {
        channel.fishRarityTotals = new Map((fishRarities.data || []).map((row) => [
            String(row.rarity || 'common').toLowerCase(),
            Math.max(0, Number(row.species_count) || 0)
        ]));
    }
    if (channel.fishError) {
        toast('Не удалось загрузить данные рыб. Обновите страницу.');
    }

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

    if (aqStatus.error) {
        console.warn('aquarium_cabinet_status:', aqStatus.error.message);
        channel.aquariumState = null;
    } else {
        channel.aquariumState = aqStatus.data || null;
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
            name: item.name || 'Название недоступно',
            rarity: item.rarity || 'common',
            description: item.description ? String(item.description) : '',
            price: Number(row.price) || 0,
            at: relativeTime(row.caught_at)
        };
    });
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
        const content = document.querySelector('.content');
        if (content) content.scrollTop = 0;
        window.scrollTo(0, 0);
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

/* Демо-инвентарь хранит искусственные id (fish_common_2 и т. п.):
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
    /* Мета из справочника приходит без id: берём item_id, чтобы в путь
       не попало "undefined.webp". */
    const itemId = item.id != null && String(item.id).trim() !== ''
        ? String(item.id)
        : (item.item_id != null ? String(item.item_id) : '');
    if (!itemId && !item.image_path) return '';
    const demoId = /^fish_(common|uncommon|rare|epic|legendary|mythic|trash|treasure|hidden)_\d+$/i.exec(itemId);
    if (state.demo) {
        // Демо тянет картинки из Supabase Storage (БАЗА), а не из гита.
        const name = demoId
            ? (DEMO_FISH_IMAGES[demoId[1].toLowerCase()] || 'perch')
            : (itemId || 'perch');
        return storageUrl('fish-images-full', `${name}.webp`);
    }
    let path = item.image_path ? String(item.image_path) : `assets/fish-images/${itemId}.webp`;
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

function showImageFallback(img) {
    img.classList.add('img-error');
    img.removeAttribute('src');
    img.alt = '';
    const wrap = img.closest('.collection-img-wrap');
    if (wrap) wrap.classList.add('img-error-wrap');
}

/* Грузит картинки списка из IndexedDB или сети и отдаёт их в data: URL
   (CSP разрешает только 'self' и data:). Старый наблюдатель отключается:
   после перерисовки списка элементы уже другие. */
function initCachedImages(selector, observerKey) {
    const imgs = document.querySelectorAll(selector);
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
    if (window[observerKey]) window[observerKey].disconnect();
    const observer = new IntersectionObserver((entries) => {
        entries.forEach((entry) => {
            if (entry.isIntersecting) {
                loadOne(entry.target);
                observer.unobserve(entry.target);
            }
        });
    }, { rootMargin: '200px' });
    window[observerKey] = observer;
    imgs.forEach((img) => observer.observe(img));
}

function initCollectionImages() {
    initCachedImages('#collection-frames img.collection-img[data-src]', '_collectionObserver');
}

function initInventoryImages() {
    initCachedImages('#inventory-grid img.inv-icon-img[data-src]', '_inventoryObserver');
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

function startDemo() {
    state.demo = true;
    state.userId = null;
    state.botChannel = null;
    state.channels = clone(DEMO_CHANNELS).map((channel, index) => ({
        ...channel,
        inventory: channel.inventory.map((item, i) => ({
            ...item,
            id: `${channel.id}-${i}`,
            created_at: item.created_at || new Date(Date.now() - (i + 1) * 43 * 60000).toISOString()
        })),
        /* Демо-баффы: остаток считаем от входа в демо, чтобы таймер шёл. */
        buffs: (channel.buffs || []).map(({ minutesLeft, ...buff }) => ({
            ...buff,
            ends_at: new Date(Date.now() + minutesLeft * 60 * 1000).toISOString()
        })),
        /* Демо-счётчики: у каждого вида своё число уловов — так видно
           и звёзды, и подпись «поймано». */
        caughtFish: new Map(Object.entries(index === 0
            ? { roach: 24, perch: 12, pike: 3, salmon: 1, golden_carp: 1 }
            : { roach: 8, perch: 5, catfish: 2, golden_fish: 1 })),
        aquarium: demoAquariumRows(index),
        aquariumState: demoAquariumState(index)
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
    unsubscribeBotChannel();
    unsubscribeBotHeartbeat();

    if (shopTicker) {
        clearInterval(shopTicker);
        shopTicker = null;
    }

    state.session = false;
    state.loaded = false;
    state.demo = false;
    state.userId = null;
    state.channels = [];
    state.channelId = null;
    state.username = '';
    state.botChannel = null;
    state.botChannelChannel = null;
    state.botHeartbeatChannel = null;
    state.botSeenAt = null;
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
        provider: TWITCH_AUTH_PROVIDER,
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
        const button = event.target.closest('[data-action="open-collection-fish"]');
        if (!button) return;
        showTab('collection');
        if (typeof app.focusFish === 'function') {
            /* Карточки коллекции перерисованы в showTab: ищем рыбу после этого. */
            requestAnimationFrame(() => app.focusFish(button.dataset.fishId, button.dataset.fishName, button.dataset.fishRarity));
        }
    });

    document.addEventListener('click', (event) => {
        const button = event.target.closest('[data-action="sell"]');
        if (!button || button.disabled) return;
        sellItem(button.dataset.id);
    });

    document.addEventListener('click', (event) => {
        const button = event.target.closest('[data-action="toggle-sell-lock"]');
        if (!button || button.disabled) return;
        toggleSellLock(button.dataset.id);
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

        const scrollTopButton = el('scroll-top');
    const pageScroller = document.querySelector('.content');
    function updateScrollTopButton() {
        if (!scrollTopButton) return;
        const top = pageScroller ? pageScroller.scrollTop : 0;
        const windowTop = window.scrollY || document.documentElement.scrollTop || 0;
        scrollTopButton.hidden = Math.max(top, windowTop) < 300;
    }
    if (scrollTopButton) {
        scrollTopButton.addEventListener('click', () => {
            if (pageScroller) pageScroller.scrollTo({ top: 0, behavior: 'smooth' });
            window.scrollTo({ top: 0, behavior: 'smooth' });
            document.documentElement.scrollTop = 0;
        });
        if (pageScroller) pageScroller.addEventListener('scroll', updateScrollTopButton, { passive: true });
        window.addEventListener('scroll', updateScrollTopButton, { passive: true });
        updateScrollTopButton();
    }
document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible') return;
        refreshSellPrices();
        loadShopState();
        /* Статус бота меняет бот или админ-панель: обновляем при возврате. */
        refreshBotChannel();
    });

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

function boot() {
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
}

/* Вкладки живут в отдельных модулях: вызовы идут через app. */
function startBadgeAuthorization(...args) { return app.startBadgeAuthorization(...args); }
function finishBadgeAuthorization(...args) { return app.finishBadgeAuthorization(...args); }
function loadBotStatus(...args) { return app.loadBotStatus(...args); }
function subscribeBotChannel(...args) { return app.subscribeBotChannel(...args); }
function unsubscribeBotChannel(...args) { return app.unsubscribeBotChannel(...args); }
function subscribeBotHeartbeat(...args) { return app.subscribeBotHeartbeat(...args); }
function unsubscribeBotHeartbeat(...args) { return app.unsubscribeBotHeartbeat(...args); }
function renderBotStatus(...args) { return app.renderBotStatus(...args); }
function refreshBotChannel(...args) { return app.refreshBotChannel(...args); }
function renderBotChannel(...args) { return app.renderBotChannel(...args); }
function botChannelAction(...args) { return app.botChannelAction(...args); }
function scheduleCatchesMinHeight(...args) { return app.scheduleCatchesMinHeight(...args); }
function renderProfile(...args) { return app.renderProfile(...args); }
function renderCollection(...args) { return app.renderCollection(...args); }
function renderLoadout(...args) { return app.renderLoadout(...args); }
function requestChancesRefresh(...args) { return app.requestChancesRefresh(...args); }
function renderInventory(...args) { return app.renderInventory(...args); }
function renderArtifacts(...args) { return app.renderArtifacts(...args); }
function setFilter(...args) { return app.setFilter(...args); }
function changeEquipment(...args) { return app.changeEquipment(...args); }
function cleanseCursedArtifact(...args) { return app.cleanseCursedArtifact(...args); }
function sellItem(...args) { return app.sellItem(...args); }
function toggleSellLock(...args) { return app.toggleSellLock(...args); }
function sellAllLoot(...args) { return app.sellAllLoot(...args); }
function isArtifactShopOpen(...args) { return app.isArtifactShopOpen(...args); }
function shopMinutesLeft(...args) { return app.shopMinutesLeft(...args); }
function loadShopState(...args) { return app.loadShopState(...args); }
function subscribeShopState(...args) { return app.subscribeShopState(...args); }
function unsubscribeShopState(...args) { return app.unsubscribeShopState(...args); }
function loadAnnouncements(...args) { return app.loadAnnouncements(...args); }
function subscribeAnnouncements(...args) { return app.subscribeAnnouncements(...args); }
function unsubscribeAnnouncements(...args) { return app.unsubscribeAnnouncements(...args); }
function startAnnouncementTimer(...args) { return app.startAnnouncementTimer(...args); }
function stopAnnouncementTimer(...args) { return app.stopAnnouncementTimer(...args); }
function renderAnnouncements(...args) { return app.renderAnnouncements(...args); }
function renderShop(...args) { return app.renderShop(...args); }
function ensureShopItems(...args) { return app.ensureShopItems(...args); }
function openShopTab(...args) { return app.openShopTab(...args); }
function buyShopItem(...args) { return app.buyShopItem(...args); }
function shopTicker(...args) { return app.shopTicker(...args); }
function startShopTicker(...args) { return app.startShopTicker(...args); }
function updateFeedbackCounter(...args) { return app.updateFeedbackCounter(...args); }
function renderFeedback(...args) { return app.renderFeedback(...args); }
function submitFeedback(...args) { return app.submitFeedback(...args); }
function demoAquariumRows(...args) { return app.demoAquariumRows(...args); }
function demoAquariumState(...args) { return app.demoAquariumState(...args); }
function renderAquarium(...args) { return app.renderAquarium(...args); }
function bindAquarium(...args) { return app.bindAquarium(...args); }
function removeAquariumFish(...args) { return app.removeAquariumFish(...args); }

/* Общий объект для вкладок: живые объекты состояния и все хелперы ядра. */
const app = {};
Object.assign(app, { CONFIG, CONTRACT, SUPABASE_URL, SUPABASE_ANON_KEY, HAS_SDK, SUPABASE_READY, TWITCH_BADGE_URL, BOT_LOGIN, client, STORAGE_KEY, ITEMS_CACHE_KEY, ITEMS_CACHE_AT_KEY, ITEMS_CACHE_TTL, MAX_CATCHES, AQUARIUM_LIMIT_DEFAULT, FEEDBACK_MIN_CHARS, FEEDBACK_MAX_CHARS, FEEDBACK_MIN_WORDS, IMAGES_VERSION, ITEM_KIND_TO_TYPE, uiType, redirectUrl, shortError, inventoryLimitForLevel, RARITY, RARITY_EFFECT_ICONS, ARTIFACT_TYPES, LOOT_LABELS, RARITY_LABELS, DEMO_FISH, ITEM_TYPES, DEMO_CHANNELS, state, TITLES, demoAquariumState, RARITY_PAGE_KEYS, SHOP_KIND_DETAILS, DEMO_SHOP, el, esc, plural, clone, currentChannel, currentInventory, loadItemsCatalog, clearItemsCache, itemMeta, toast, setStatus, rememberChannel, savedChannel, formatMoney, relativeTime, formatDateTime, formatTimeLeft, inventoryMetaText, mapInventoryRow, mapAquariumRow, loadPlayer, refundTimer, attachSellPrices, scheduleRefundRefresh, loadChannel, refreshAllData, refreshSellPrices, showTab, renderAuthOnly, renderChannels, selectChannel, renderChip, RARITY_ORDER, IMAGE_CACHE_VERSION_KEY, imageCacheClearPromise, ensureImageCacheVersion, DEMO_FISH_IMAGES, storageUrl, fishImageUrl, showImageFallback, initCollectionImages, initInventoryImages, initAquariumImages, loadAquariumBg, FISH_IMAGE_DB, FISH_IMAGE_STORE, openFishImageDB, getCachedImage, setCachedImage, renderAll, startDemo, toggleDemo, clearSupabaseSessionStorage, logout, handleLogin, startSession, bind });

/* Вкладки получают app и складывают в него свои функции. */
Object.assign(app, createBotTab(app));
Object.assign(app, createProfileTab(app));
Object.assign(app, createCollectionTab(app));
Object.assign(app, createInventoryTab(app));
Object.assign(app, createShopTab(app));
Object.assign(app, createFeedbackTab(app));
Object.assign(app, createAquariumTab(app));

/* Вкладки загружены через await: к этому моменту DOMContentLoaded мог уже
   пройти. Тогда запускаемся сразу, иначе ждём событие. app уже собран. */
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
} else {
    boot();
}
