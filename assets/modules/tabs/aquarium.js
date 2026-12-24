// Вкладка «Аквариум»: разметка, действия и обработчики.
// Модуль без сборки: получает общий app из core и возвращает свои функции.
//
// Прогресс (шаг 80): стадия зависит от веса и кормления, аквариум производит
// планктон и жемчуг, жемчуг и золото покупают улучшения. В настоящем кабинете все суммы считает
// база через RPC. В демо-режиме те же формулы повторяются локально, чтобы
// механику можно было проверить без сети и без базы.

const MODULE_VERSION = new URL(import.meta.url).search;
const {
    TYPE_RULES, TYPE_KEYS, FISH_TYPE_LABELS, FEED_PRICE_FACTOR, PREDATOR_SATIETY_FACTOR,
    fishTypeOf, isTrophyFish, fishPearlUnits, typeEffectLabel, typeMods
} = await import(`../aquarium-types.js${MODULE_VERSION}`);

export function createAquariumTab(app) {
    const { SUPABASE_READY, client, AQUARIUM_LIMIT_DEFAULT, RARITY, RARITY_LABELS, DEMO_FISH, state, el, esc, currentChannel, toast, relativeTime, formatDateTime, formatTimeLeft, mapInventoryRow, fishImageUrl, initAquariumImages, loadAquariumBg, renderAll, shortError, sellItem } = app;

    /* Размеры рыбы и пороги — те же, что в SQL (шаг 80). */
    const STAGE_NAMES = ['малёк', 'подросток', 'взрослая', 'трофей'];
    const STAGE_LIMITS = [
        { from: 0, to: 4 },
        { from: 5, to: 9 },
        { from: 10, to: 39 },
        { from: 40, to: null }
    ];
    const FEED_BASE_COST = 100;
    const FEED_RARITY_EXTRA = {
        uncommon: 20,
        rare: 50,
        epic: 100,
        legendary: 200,
        mythic: 400,
        hidden: 400
    };

    /* Эндгейм: дополнительные места и обмен жемчуга на золото — те же числа,
       что в SQL aquarium_aq_slot_cost и aquarium_aq_exchange_rate/cap. */
    const SLOT_BASE_COST = 500;
    const SLOT_GROWTH = 1.15;
    const SLOT_MAX = 20;
    const EXCHANGE_RATE = 10;
    const EXCHANGE_CAP = 50000;
    let aquariumTab = 'upgrades';

    function slotCostFor(owned) {
        const slots = Math.max(0, Math.floor(Number(owned) || 0));
        return Math.round(SLOT_BASE_COST * Math.pow(SLOT_GROWTH, slots));
    }

    function todayKey() {
        return new Date().toISOString().slice(0, 10);
    }

    function exchangeCapForLevel(level) {
        return EXCHANGE_CAP + 5000 * Math.max(0, Math.floor(Number(level) || 0));
    }

    function demoExchangeInfo(aq) {
        const spent = aq.exchangeDay === todayKey() ? Number(aq.exchangeGold) || 0 : 0;
        const cap = exchangeCapForLevel((aq && aq.upgrades && aq.upgrades.exchange) || 0);
        return {
            rate: EXCHANGE_RATE,
            cap,
            gold: spent,
            left: Math.max(0, cap - spent)
        };
    }

    /* Цена кормления — те же числа, что в SQL aquarium_aq_feed_cost. */
    function feedCostFor(rarity, discount = false) {
        const key = String(rarity || 'common').toLowerCase();
        const base = FEED_BASE_COST + (FEED_RARITY_EXTRA[key] || 0);
        return Math.max(1, Math.round(base * (discount ? FEED_PRICE_FACTOR : 1)));
    }

    /* Труженик в аквариуме удешевляет любое кормление на 10% — как в SQL. */
    function hasMidwater(fish) {
        return (fish || []).some((row) => fishTypeOf(row) === 'midwater');
    }

    /* Планктон в час от одной рыбы: 5 плюс 1 за ступень редкости —
       те же числа, что в SQL aquarium_aq_plankton. */
    const PLANKTON_BASE = 5;
    const PLANKTON_RARITY_EXTRA = {
        uncommon: 1,
        rare: 2,
        epic: 3,
        legendary: 4,
        mythic: 5,
        hidden: 6
    };

    function planktonForFish(rarity) {
        const key = String(rarity || 'common').toLowerCase();
        return PLANKTON_BASE + (PLANKTON_RARITY_EXTRA[key] || 0);
    }

    function planktonBaseFor(fish) {
        return fish.reduce((sum, row) => sum + planktonForFish(row.rarity), 0);
    }

    /* Общие формулы демо-режима: один источник истины для settle и rates. */
    function demoPlanktonPerHour(fish, levels) {
        const stats = typeStats(fish);
        const flat = stats.planktonFlat;
        return Math.max(0,
            (planktonBaseFor(fish) * (1 + 0.25 * levels.feeder) + flat) * stats.eelMult
        ) * stats.jellyMult;
    }

    function demoPearlsPerHour(fish, levels) {
        const stats = typeStats(fish);
        return stats.pearlUnits * (1 + 0.20 * levels.light) * stats.ambushMult;
    }

    /* Подписи типов — из одного списка aquarium-types.js. */
    const FISH_TYPE_EFFECTS = Object.fromEntries(
        TYPE_KEYS.map((key) => [key, { label: typeEffectLabel(key) }])
    );

    function typeCounts(fish) {
        const counts = {};
        TYPE_KEYS.forEach((key) => { counts[key] = 0; });
        (fish || []).forEach((row) => {
            const type = fishTypeOf(row);
            if (counts[type] != null) counts[type] += 1;
        });
        return counts;
    }

    function typeStats(fish) {
        const counts = typeCounts(fish);
        const adults = (fish || []).filter((row) => stageOf(row.aq && row.aq.meals, weightStageOf(row)) >= 2);
        /* Трофей даёт базу своего типа, остальным — редкость, тип и стадия трофея. */
        const pearlUnits = (fish || []).reduce((sum, row) => {
            const stage = stageOf(row.aq && row.aq.meals, weightStageOf(row));
            return sum + fishPearlUnits(row, stage);
        }, 0);
        const species = new Set((fish || [])
            .map((row) => row && (row.itemId || row.item_id))
            .filter(Boolean)).size;
        const ambushTrophyCount = (fish || []).filter((row) =>
            fishTypeOf(row) === 'ambush'
            && stageOf(row.aq && row.aq.meals, weightStageOf(row)) >= 3
        ).length;
        return {
            counts,
            adults: adults.length,
            species,
            pearlUnits,
            ambushTrophyCount,
            ...typeMods(counts, species, ambushTrophyCount)
        };
    }

    
    const DEMO_FISH_TYPES = {
        perch: 'midwater',
        roach: 'surface',
        crucian: 'bottom',
        pike: 'predator',
        catfish: 'ambush',
        sturgeon: 'eel',
        golden_carp: 'ambush'
    };

    /* Улучшения для демо-режима. В настоящем кабинете цену и максимум
       присылает база в ответе aquarium_cabinet_status. */
    const UPGRADE_ORDER = ['feeder', 'filter', 'light', 'pump', 'exchange', 'lock'];
    const UPGRADE_DEFS = {
        feeder: { title: 'Кормушка', base: 50, gold: 500, growth: 1.35, max: 10, effect: '+25% планктона за уровень' },
        filter: { title: 'Фильтр', base: 75, gold: 750, growth: 1.35, max: 10, effect: 'Сытость падает на 8% медленнее за уровень' },
        light: { title: 'Свет', base: 100, gold: 1000, growth: 1.35, max: 10, effect: '+20% жемчуга за уровень' },
        pump: { title: 'Насос', base: 150, gold: 1500, growth: 1.35, max: 10, effect: '+1 час оффлайна за уровень' },
        exchange: { title: 'Увеличение лимита обмена', base: 50, gold: 2500, plankton: 1500, growth: 1.25, max: 20, effect: '+5 000 💰/день к лимиту обмена' },
        lock: { title: 'Снятие блокировки', base: 150, gold: 1500, growth: 1.5, max: 12, effect: '-1 час блокировки за уровень' }
    };

    /* Короткая подпись «что даёт» — одна на демо и на данные из базы. */
    const UPGRADE_GIVES = {
        feeder: 'больше планктона',
        filter: 'медленнее падает сытость',
        light: 'больше жемчуга',
        pump: 'дольше оффлайн-прогресс',
        exchange: 'выше суточный лимит обмена',
        lock: 'короче блокировка после переноса'
    };

    /* Стадия по весу: доля веса внутри диапазона вида. Четверти диапазона:
       до 25% — малёк, 25–49% — подросток, 50–74% — взрослая, 75%+ — трофей. */
    function weightStageOf(row) {
        const weight = Number(row && row.weight) || 0;
        const min = Number(row && row.minWeight) || 0;
        const max = Number(row && row.maxWeight) || 0;
        if (!weight || !max || max <= min) return 0;
        const ratio = Math.min(1, Math.max(0, (weight - min) / (max - min)));
        if (ratio >= 0.75) return 3;
        if (ratio >= 0.5) return 2;
        if (ratio >= 0.25) return 1;
        return 0;
    }

    /* Вес даёт фору: рыба как будто уже съела столько кормлений, сколько нужно
       для её весовой стадии. Подросток по весу стартует с 5, поэтому 5
       кормлений поверх дают 10 — это взрослая. */
    function effectiveMeals(meals, weightStage = 0) {
        const value = Math.max(0, Math.floor(Number(meals) || 0));
        const ws = Math.min(3, Math.max(0, Math.floor(Number(weightStage) || 0)));
        return value + STAGE_LIMITS[ws].from;
    }

    /* Итоговая стадия по прогрессу: реальные кормления плюс фора за вес. */
    function stageOf(meals, weightStage = 0) {
        const total = effectiveMeals(meals, weightStage);
        if (total >= 40) return 3;
        if (total >= 10) return 2;
        if (total >= 5) return 1;
        return 0;
    }

    /* Осталось кормлений до следующей стадии. */
    function mealsToNext(meals, stage, weightStage = 0) {
        const total = effectiveMeals(meals, weightStage);
        if (total >= 40) return 0;
        const nextFrom = total >= 10 ? 40 : (total >= 5 ? 10 : 5);
        return Math.max(0, nextFrom - total);
    }

    /* Что улучшение даёт на текущем уровне — без похода в подсказку. */
    function upgradeEffectLabel(key, level) {
        switch (key) {
            case 'feeder':
                return level ? `Сейчас: +${level * 25}% планктона` : 'Сейчас: без бонуса';
            case 'filter':
                return level ? `Сейчас: сытость падает на ${level * 8}% медленнее` : 'Сейчас: без бонуса';
            case 'light':
                return level ? `Сейчас: +${level * 20}% жемчуга` : 'Сейчас: без бонуса';
            case 'pump':
                return `Сейчас: ${Math.min(24, 4 + level)} ч оффлайна`;
            case 'exchange':
                return `Сейчас: ${50000 + 5000 * level} 💰/день`;
            case 'lock':
                return `Сейчас: ${Math.max(0, 12 - level)} ч блокировки`;
            default:
                return '';
        }
    }

    /* Прогресс внутри текущей фазы: 0 — только началась, 100 — пора расти.
       Вес даёт стартовый бонус, поэтому кормления сразу видны в прогрессе. */
    function stageProgress(meals, stage, weightStage = 0) {
        const limit = STAGE_LIMITS[stage];
        if (!limit || limit.to == null) return 100;
        const span = limit.to + 1 - limit.from;
        const total = effectiveMeals(meals, weightStage);
        return Math.max(0, Math.min(100, Math.round(((total - limit.from) / span) * 100)));
    }

    /* Граммы в килограммы: 350 → 0.350 кг, 130000 → 130.0 кг. */
    function kg(value) {
        const grams = Number(value) || 0;
        if (!grams) return '';
        return `${(grams / 1000).toFixed(grams >= 10000 ? 1 : 3)} кг`;
    }

    /* Приводит строку аквариума и строку инвентаря к одним полям. */
    function fishInfo(row, source) {
        const aquarium = source === 'aquarium';
        const meals = Math.max(0, Number(row.aq && row.aq.meals) || 0);
        const weightStage = weightStageOf(row);
        const stage = stageOf(meals, weightStage);
        return {
            id: String(row.id),
            itemId: String(aquarium ? row.itemId : row.item_id),
            name: row.name,
            rarity: String(row.rarity).toLowerCase(),
            weight: Number(row.weight) || 0,
            minWeight: Number(row.minWeight) || 0,
            maxWeight: Number(row.maxWeight) || 0,
            price: Number(aquarium ? row.price : (row.sell_price != null ? row.sell_price : row.price)) || 0,
            quantity: Number(row.quantity) || 1,
            unique: Boolean(row.unique),
            fishType: fishTypeOf(row),
            isTrophy: isTrophyFish(row),
            meals,
            weightStage,
            stage,
            next: mealsToNext(meals, stage, weightStage),
            caughtAt: aquarium ? row.caughtAt : (row.createdAt || row.created_at || null),
            addedAt: aquarium ? row.addedAt : null,
            locked: aquarium && Boolean(row.locked),
            sellLocked: source === 'bag' && Boolean(row.sell_locked)
        };
    }

    function fmt(value) {
        return Math.floor(Number(value) || 0).toLocaleString('ru-RU');
    }

    function rate(value) {
        const number = Number(value) || 0;
        return number >= 10 ? String(Math.round(number)) : number.toFixed(1);
    }

    function demoLevels(aq) {
        const source = (aq && aq.upgrades) || {};
        const levels = {};
        for (const key of UPGRADE_ORDER) {
            levels[key] = Math.max(0, Math.floor(Number(source[key]) || 0));
        }
        return levels;
    }

    function demoUpgradeInfo(aq) {
        const levels = demoLevels(aq);
        const info = {};
        for (const key of UPGRADE_ORDER) {
            const def = UPGRADE_DEFS[key];
            const level = levels[key];
            info[key] = {
                level,
                max: def.max,
                cost: Math.round(def.base * Math.pow(def.growth, level)),
                gold: Math.round(def.gold * Math.pow(def.growth, level)),
                plankton: def.plankton ? Math.round(def.plankton * Math.pow(def.growth, level)) : 0,
                title: def.title,
                effect: def.effect
            };
        }
        return info;
    }

    /* Производство в демо по тем же формулам, что в базе: оффлайн ограничен
       насосом, сытость падает, взрослые рыбы дают жемчуг. */
    function demoSettle() {
        const channel = currentChannel();
        const aq = channel && channel.aquariumState;
        if (!aq) return null;

        const now = Date.now();
        const last = new Date(aq.lastTickAt || now).getTime();
        const levels = demoLevels(aq);
        const fish = Array.isArray(channel.aquarium) ? channel.aquarium : [];
        const count = fish.length;
        const stats = typeStats(fish);
        const cap = Math.min(24, 4 + levels.pump + stats.offlineBonus);
        const elapsed = Math.min(cap, Math.max(0, (now - last) / 3600000));
        const factor = 0.25 + 0.75 * (Number(aq.satiety) || 0) / 100;
        const plankton = demoPlanktonPerHour(fish, levels);

        aq.plankton = (Number(aq.plankton) || 0) + plankton * factor * elapsed;
        aq.pearls = (Number(aq.pearls) || 0)
            + demoPearlsPerHour(fish, levels) * factor * elapsed;
        /* Охотник ест меньше: его доля расхода — 0.3 × скидка из aquarium-types.js. */
        const predators = stats.counts.predator;
        aq.satiety = Math.max(0, (Number(aq.satiety) || 0)
            - (1.5 + 0.3 * (count - predators) + 0.3 * predators * PREDATOR_SATIETY_FACTOR)
              * (1 - 0.08 * levels.filter) * elapsed);
        aq.lastTickAt = new Date(now).toISOString();
        return aq;
    }

    function demoRates(aq) {
        const channel = currentChannel();
        const fish = (channel && channel.aquarium) || [];
        const levels = demoLevels(aq);
        const factor = 0.25 + 0.75 * (Number(aq.satiety) || 0) / 100;
        return {
            planktonPerHour: demoPlanktonPerHour(fish, levels) * factor,
            pearlsPerHour: demoPearlsPerHour(fish, levels) * factor
        };
    }

    function upgradeInfo(aq) {
        if (!aq) return {};
        return state.demo ? demoUpgradeInfo(aq) : (aq.upgrades || {});
    }

    /* В демо состояние уже лежит в канале; в настоящем кабинете его приносит
       aquarium_cabinet_status вместе с загрузкой канала. */
    function ensureAqSettled() {
        const channel = currentChannel();
        if (!channel) return null;
        if (state.demo) demoSettle();
        return channel.aquariumState || null;
    }

    /* Предел рыб у своего канала: в базе его приносит my_channel
       (aquarium_state.limit), в демо — 10 + extraSlots канала. */
    function aquariumLimitOf(channel = currentChannel()) {
        const aq = channel && channel.aquariumState;
        if (state.demo && aq && aq.extraSlots != null) {
            return AQUARIUM_LIMIT_DEFAULT + Math.max(0, Number(aq.extraSlots) || 0);
        }
        const live = Number(aq && aq.limit);
        if (!state.demo && Number.isFinite(live) && live > 0) return live;
        return Number(state.aquariumLimit) || AQUARIUM_LIMIT_DEFAULT;
    }

    /* RPC действия аквариума возвращает готовое состояние: строки, состояние
       и (для переноса рыбы) обновлённый инвентарь. Перезагрузка канала не нужна. */
    function applyAquariumBundle(channel, data) {
        if (Array.isArray(data.aquarium)) channel.aquarium = data.aquarium;
        if (data.aquarium_state) {
            channel.aquariumState = data.aquarium_state;
            const limit = Number(data.aquarium_state.limit);
            if (Number.isFinite(limit) && limit > 0) state.aquariumLimit = limit;
        }
        if (Array.isArray(data.inventory)) channel.inventory = data.inventory.map(mapInventoryRow);
        if (data.balance != null) channel.player.balance = Number(data.balance) || 0;
    }

    function demoAquariumRows(channelIndex) {
        const now = Date.now();
        const mealsByIndex = [24, 8, 101, 3, 14, 0, 100, 44];
        const base = (DEMO_FISH || []).map((fish, index) => {
            const meals = mealsByIndex[index] == null ? 0 : mealsByIndex[index];
            return {
                id: `demo-aquarium-${channelIndex}-${index}`,
                itemId: fish.id,
                fishType: fish.fishType || DEMO_FISH_TYPES[fish.id] || null,
                price: 12 + index * 7,
                name: fish.name,
                rarity: fish.rarity,
                weight: 350 + index * 680,
                minWeight: 50 + index * 50,
                maxWeight: 1000 + index * 5000,
                caughtAt: new Date(now - (index + 1) * 37 * 60000).toISOString(),
                addedAt: index === 0 ? new Date(now).toISOString() : null,
                locked: index === 0,
                aq: { meals }
            };
        });
        if (channelIndex !== 0) return base.slice(0, 4);
        [0].forEach((sourceIndex) => {
            base.push({
                ...base[sourceIndex],
                id: `demo-aquarium-${channelIndex}-extra-${sourceIndex}`,
                weight: 900,
                minWeight: 100,
                maxWeight: 1000,
                caughtAt: new Date(now - (sourceIndex + 8) * 11 * 60000).toISOString()
            });
        });
        // Две одинаковые рыбы (окунь) с минимальным и максимальным весом вида —
        // для наглядного сравнения влияния веса на размер.
        base.push({
            id: `demo-aquarium-${channelIndex}-weight-min`,
            itemId: 'perch',
            fishType: 'predator',
            name: 'Окунь',
            rarity: 'common',
            weight: 100,
            minWeight: 100,
            maxWeight: 1000,
            price: 9,
            caughtAt: new Date(now - 3 * 60000).toISOString(),
            addedAt: null,
            locked: false,
            aq: { meals: 5 }
        });
        base.push({
            id: `demo-aquarium-${channelIndex}-weight-max`,
            itemId: 'perch',
            fishType: 'predator',
            name: 'Окунь',
            rarity: 'common',
            weight: 1000,
            minWeight: 100,
            maxWeight: 1000,
            price: 9,
            caughtAt: new Date(now - 4 * 60000).toISOString(),
            addedAt: null,
            locked: false,
            aq: { meals: 19 }
        });
        return base.slice(0, AQUARIUM_LIMIT_DEFAULT);
    }

    /* Стартовые ресурсы демо: хватает на кормление, улучшения и проверку
       новых стоков жемчуга (место в аквариуме и обмен на золото). */
    function demoAquariumState(channelIndex) {
        return {
            plankton: channelIndex === 0 ? 320 : 90,
            pearls: channelIndex === 0 ? 250000 : 25,
            satiety: 82,
            upgrades: channelIndex === 0
                ? { feeder: 1, filter: 0, light: 1, pump: 0 }
                : {},
            extraSlots: 0,
            exchangeDay: null,
            exchangeGold: 0,
            lastTickAt: new Date().toISOString()
        };
    }

    /* Рыбы, которые можно запустить: только вид fish, без мусора
       и сокровищ (у них отдельные UI-типы TRASH и TREASURE). */
    function aquariumBagFish(channel) {
        if (!channel) return [];
        return (channel.inventory || []).filter((item) => String(item.kind || item.item_type || '').toLowerCase() === 'fish' && !['trash', 'treasure'].includes(String(item.rarity || '').toLowerCase()));
    }

    function aquariumRowHtml(row, source, pearlMult = 1) {
        const fish = fishInfo(row, source);
        const rarityMeta = RARITY[fish.rarity] || RARITY.common;
        const action = source === 'aquarium' ? 'remove' : 'add';
        const aria = source === 'aquarium' ? 'Убрать рыбу в инвентарь' : 'Запустить рыбу в аквариум';

        const channel = currentChannel();
        const feedCost = feedCostFor(fish.rarity, hasMidwater(channel && channel.aquarium));
        const canFeed = source === 'aquarium'
            && Boolean(channel && channel.aquariumState)
            && Number(channel.aquariumState.plankton) >= feedCost;
        const aquariumFull = source === 'bag'
            && (channel && Array.isArray(channel.aquarium) ? channel.aquarium.length : 0) >= aquariumLimitOf(channel);
        const lockLevel = Number((upgradeInfo(channel && channel.aquariumState).lock || {}).level) || 0;
        const lockHours = Math.max(0, 12 - lockLevel);
        const lockedUntil = fish.locked && fish.addedAt
            ? new Date(new Date(fish.addedAt).getTime() + lockHours * 60 * 60 * 1000).toISOString()
            : null;
        const lockedText = lockedUntil
            ? `Заблокирована до ${formatDateTime(lockedUntil)}`
            : `Заблокирована на ${lockHours} часов после добавления в аквариум`;

        const phases = STAGE_NAMES.map((name, index) => {
            const limit = STAGE_LIMITS[index];
            const range = limit.to == null ? `${limit.from}+` : `${limit.from}–${limit.to}`;
            const cls = index < fish.stage ? ' is-done' : (index === fish.stage ? ' is-current' : '');
            return `<span class="aq-phase${cls}" title="${esc(name)}: ${range} кормлений">${esc(name)}<i>${range}</i></span>`;
        }).join('');

        /* Каждый стат — отдельная плашка: строки переносятся и не слипаются. */
        const facts = [];
        if (fish.weight && !fish.isTrophy) {
            const range = fish.minWeight && fish.maxWeight
                ? ` <i>· вид ${kg(fish.minWeight)}–${kg(fish.maxWeight)}</i>`
                : '';
            const stageHint = fish.weightStage > 0 ? ` · 📏 ${esc(STAGE_NAMES[fish.weightStage])}` : '';
            const weightTitle = fish.weightStage > 0
                ? `Вес этой рыбы и обычный вес вида; вес даёт стадию: ${STAGE_NAMES[fish.weightStage]}`
                : 'Вес этой рыбы и обычный вес вида';
            facts.push(`<span class="aq-fact" title="${esc(weightTitle)}">⚖️ ${esc(kg(fish.weight))}${range}${stageHint}</span>`);
        }
        if (fish.caughtAt) {
            facts.push(`<span class="aq-fact" title="Когда поймана">🎣 ${esc(relativeTime(fish.caughtAt))}</span>`);
        }
        if (fish.price && !fish.isTrophy) {
            facts.push(`<span class="aq-fact" title="${source === 'aquarium' ? 'Цена, за которую рыба была поймана' : 'Цена продажи'} ">💰 ${fmt(fish.price)}</span>`);
        }
        if (source === 'bag' && fish.quantity > 1) {
            facts.push(`<span class="aq-fact" title="Сколько таких рыб лежит в инвентаре">📦 ${fish.quantity} шт.</span>`);
        }
        if (source === 'aquarium' && fish.addedAt) {
            facts.push(`<span class="aq-fact" title="Когда рыба запущена в аквариум: ${esc(formatDateTime(fish.addedAt))}">📥 ${esc(relativeTime(fish.addedAt))}</span>`);
        }
        if (fish.unique) {
            facts.push('<span class="aq-fact" title="Такая рыба одна на канал">✨ уникальная</span>');
        }
        if (fish.fishType) {
            const typeKey = String(fish.fishType).toLowerCase();
            const effect = FISH_TYPE_EFFECTS[typeKey];
            const ambushInactive = typeKey === 'ambush' && Number(fish.stage) < 3;
            const title = ambushInactive
                ? 'Хранитель даёт бонус по видам только на стадии трофей. Сейчас рыба ещё не трофей, поэтому бонус не работает.'
                : 'Как рыба ведёт себя в аквариуме и что даёт аквариуму';
            facts.push(`<span class="aq-fact${ambushInactive ? ' is-disabled' : ''}" title="${esc(title)}">🌊 ${esc(FISH_TYPE_LABELS[fish.fishType] || fish.fishType)}${effect ? ` · ${esc(effect.label)}` : ''}${ambushInactive ? ' (не активен)' : ''}</span>`);
        }
        if (source === 'aquarium') {
            /* Жемчуг этой рыбы в час: база, свет, хранители и сытость. */
            const pearls = fishPearlUnits(fish, fish.stage) * pearlMult;
            const trophyRule = TYPE_RULES[fish.fishType] || TYPE_RULES.trophy_midwater;
            const title = fish.isTrophy
                ? `Трофей даёт ${trophyRule.pearlBase} 💎/ч; свет, хранители и сытость действуют как для всех`
                : (fish.stage >= 2
                    ? 'Жемчуг в час от этой рыбы: редкость, тип, трофей, свет, хранители и поправка на сытость'
                    : 'Жемчуг дают только взрослые рыбы');
            facts.push(`<span class="aq-fact" title="${title}">💎 ${rate(pearls)}/ч</span>`);
        }

        if (source === 'aquarium' && lockedUntil) {
            facts.push(`<span class="aq-fact aq-fish-lock" title="${esc(lockedText)}">🔒 до ${esc(formatDateTime(lockedUntil))} · ${esc(formatTimeLeft(lockedUntil))}</span>`);
        }

        /* Фора за вес видна в тексте, чтобы 5 кормлений и «взрослая» не спорили. */
        const weightBoost = STAGE_LIMITS[fish.weightStage]
            ? STAGE_LIMITS[fish.weightStage].from
            : 0;
        const mealsText = `${fish.meals} кормлений${weightBoost > 0 && fish.stage < 3 ? ` (+${weightBoost} за вес)` : ''} · ${fish.next > 0
            ? `ещё ${fish.next} до «${STAGE_NAMES[fish.stage + 1]}»`
            : 'максимальный размер'}`;

        return `<li class="aquarium-row aq-fish aq-fish-${source}${fish.locked ? ' is-locked' : ''}"
                draggable="${fish.locked ? 'false' : 'true'}"
                data-aquarium-id="${esc(fish.id)}"
                data-drag-kind="${action}"
                data-drag-id="${esc(fish.id)}"
                data-aquarium-locked="${fish.locked ? '1' : '0'}"
                tabindex="0">
            <div class="aq-fish-head">
                <img class="aquarium-thumb aq-fish-thumb" data-src="${esc(fishImageUrl({ id: fish.itemId }))}" alt="" loading="lazy" draggable="false">
                <div class="aq-fish-id">
                    <div class="aq-fish-top">
                        <span class="aq-fish-name" title="${esc(fish.name)}">${esc(fish.name)}</span>
                        <span class="aq-fish-rarity" style="--rarity-color:${rarityMeta.color}">${rarityMeta.icon} ${esc(RARITY_LABELS[fish.rarity] || fish.rarity)}</span>
                    </div>
                    <span class="aq-fish-code" title="Номер строки и id вида: #${esc(fish.id)} · ${esc(fish.itemId)}">#${esc(fish.id)} · ${esc(fish.itemId)}</span>
                </div>
                <span class="aq-fish-actions">
                    ${source === 'aquarium' && !fish.isTrophy ? `<button class="aquarium-row-action aquarium-feed" type="button"
                        data-aquarium-feed="${esc(fish.id)}"
                        title="${canFeed ? `Покормить за ${feedCost} планктона` : `Нужно ${feedCost} планктона`}"
                        aria-label="Покормить рыбу"
                        ${canFeed ? '' : 'disabled'}
                        draggable="false">🍤</button>` : ''}
                    ${source === 'bag' ? `<button class="aquarium-row-action aquarium-sell" type="button"
                        data-aquarium-sell="${esc(fish.id)}"
                        title="${fish.sellLocked ? 'Рыба заблокирована для продажи: снимите замок в инвентаре' : `Продать за ${fmt(fish.price)} золота`}"
                        aria-label="${fish.sellLocked ? 'Рыба заблокирована для продажи' : 'Продать рыбу'}"
                        ${fish.sellLocked ? 'disabled' : ''}
                        draggable="false">${fish.sellLocked ? '🔒' : '💰'}</button>` : ''}
                    <button class="aquarium-row-action" type="button"
                        data-aquarium-action="${action}"
                        data-aquarium-id="${esc(fish.id)}"
                        title="${fish.locked ? lockedText : (aquariumFull ? 'В аквариуме нет места' : aria)}"
                        aria-label="${fish.locked ? lockedText : (aquariumFull ? 'В аквариуме нет места' : aria)}"
                        ${fish.locked || aquariumFull ? 'disabled' : ''}
                        draggable="false">${action === 'add' ? (aquariumFull ? '⛔' : '+') : (fish.locked ? '🔒' : '×')}</button>
                </span>
            </div>
            <div class="aq-fish-body">
                <div class="aq-fish-facts">${facts.join('')}</div>
                ${fish.isTrophy ? '' : `<div class="aq-fish-growth">
                    <span class="aq-phases">${phases}</span>
                    <span class="aq-fish-meals">${esc(mealsText)}</span>
                </div>
                <span class="aq-fish-bar" title="Прогресс до следующего размера"><i style="width:${stageProgress(fish.meals, fish.stage, fish.weightStage)}%"></i></span>`}
            </div>
        </li>`;
    }

    /* Ресурсы и темп — полосой над сценой; улучшения — панелью под аквариумом.
       Цены и уровни в бою приходят из базы, в демо считаются теми же формулами. */
    function renderAquariumProgress() {
        const status = el('aquarium-status');
        const panel = el('aquarium-upgrades');
        const channel = currentChannel();
        const aq = channel && channel.aquariumState;
        const fishRows = (channel && Array.isArray(channel.aquarium)) ? channel.aquarium : [];

        if (!aq) {
            if (status) { status.hidden = true; status.innerHTML = ''; }
            if (panel) { panel.hidden = true; panel.innerHTML = ''; }
            return;
        }

        const info = upgradeInfo(aq);
        const rates = state.demo ? demoRates(aq) : (aq.rates || {});
        const pearls = Number(aq.pearls) || 0;
        const balance = Number(channel && channel.player && channel.player.balance) || 0;
        const slotsOwned = state.demo
            ? Math.max(0, Number(aq.extraSlots) || 0)
            : Math.max(0, Number(aq.slots && aq.slots.owned) || 0);
        const slotCost = state.demo
            ? slotCostFor(slotsOwned)
            : Number(aq.slots && aq.slots.cost) || slotCostFor(slotsOwned);
        const slotMax = state.demo ? SLOT_MAX : Number(aq.slots && aq.slots.max) || SLOT_MAX;
        const exchange = state.demo
            ? demoExchangeInfo(aq)
            : (aq.exchange || { rate: EXCHANGE_RATE, cap: EXCHANGE_CAP, gold: 0, left: EXCHANGE_CAP });
        const exchangeRate = Number(exchange.rate) || EXCHANGE_RATE;
        const exchangeCap = Number(exchange.cap) || EXCHANGE_CAP;
        const exchangeGold = Number(exchange.gold) || 0;
        const exchangeLeft = Number.isFinite(Number(exchange.left))
            ? Math.max(0, Number(exchange.left))
            : Math.max(0, exchangeCap - exchangeGold);
        const limit = aquariumLimitOf(channel);
        const satiety = Math.max(0, Math.min(100, Number(aq.satiety) || 0));
        const adults = fishRows.filter((row) => stageOf(row.aq && row.aq.meals, weightStageOf(row)) >= 2).length;

        /* Общие бонусы: редкость уже входит в темп, здесь — улучшения и все типы рыб. */
        const stats = typeStats(fishRows);
        const counts = stats.counts;
        const feederLevel = Number(info.feeder && info.feeder.level) || 0;
        const lightLevel = Number(info.light && info.light.level) || 0;
        const filterLevel = Number(info.filter && info.filter.level) || 0;
        const pumpLevel = Number(info.pump && info.pump.level) || 0;
        const basePlankton = planktonBaseFor(fishRows);
        const flatPlankton = stats.planktonFlat;
        const rarityCounts = {};
        fishRows.forEach((row) => {
            const rarity = String(row.rarity || 'common').toLowerCase();
            rarityCounts[rarity] = (rarityCounts[rarity] || 0) + 1;
        });
        const planktonBaseSource = Object.entries(rarityCounts)
            .map(([rarity, count]) => `${RARITY_LABELS[rarity] || rarity} ${count}×${planktonForFish(rarity)}`)
            .join(', ') || 'редкость рыб';
        const actualPlankton = Math.max(0,
            (basePlankton * (1 + 0.25 * feederLevel) + flatPlankton) * stats.eelMult
        ) * stats.jellyMult;
        const planktonPct = basePlankton > 0
            ? Math.round((actualPlankton / basePlankton - 1) * 100)
            : 0;
        const actualPearls = stats.pearlUnits * (1 + 0.20 * lightLevel)
            * stats.ambushMult;
        /* Процент считается от базы жемчуга, а не от числа рыб: трофей
           добавляет базу своего типа и не должен раздувать бонус света и хранителей. */
        const pearlsPct = stats.pearlUnits > 0
            ? Math.round((actualPearls / stats.pearlUnits - 1) * 100)
            : 0;
        const satietySavePct = Math.round(0.08 * filterLevel * 100);
        const productionPct = Math.round((0.25 + 0.75 * satiety / 100) * 100);
        const offlineHours = Math.min(24, 4 + pumpLevel + stats.offlineBonus);
        const planktonParts = [];
        if (feederLevel) planktonParts.push(`кормушка +${feederLevel * 25}% к планктону от редкости рыб`);
        if (counts.surface) planktonParts.push(`собиратели +${stats.planktonFlat} 🦠/ч (добавляются к базе)`);
        if (counts.eel) planktonParts.push(`энергетики +${Math.min(TYPE_RULES.eel.planktonCapPct, counts.eel * TYPE_RULES.eel.planktonPct)}% к планктону (после кормушки)`);
        if (counts.jelly) planktonParts.push(`экзоты +${counts.jelly * TYPE_RULES.jelly.planktonPct}% к планктону (после кормушки)`);
        const planktonBonusParts = planktonParts.filter((item) => !item.startsWith('собиратели'));
        const pearlParts = [];
        const pearlBaseParts = [];
        if (lightLevel) pearlParts.push(`свет: +${lightLevel * 20}% к жемчугу`);
        const shownPearlBases = new Set();
        TYPE_KEYS.forEach((key) => {
            const rule = TYPE_RULES[key];
            if (!counts[key]) return;
            if (rule.pearlBase != null) {
                const label = `${rule.role} ${rule.pearlBase} 💎/ч ×${counts[key]}`;
                if (shownPearlBases.has(label)) return;
                shownPearlBases.add(label);
                pearlBaseParts.push(label);
            } else if (rule.pearl !== 1) pearlBaseParts.push(`${rule.role}: ×${rule.pearl} к жемчугу за рыбу ×${counts[key]}`);
        });
        if (counts.ambush) pearlParts.push(`хранители: +${Math.round((stats.ambushMult - 1) * 100)}% за виды`);
        const pearlBaseSource = pearlBaseParts.length ? pearlBaseParts.join(', ') : 'редкость, тип, трофей, стадия';
        const satietyParts = [];
        if (filterLevel) satietyParts.push(`фильтр −${filterLevel * 8}% к расходу сытости`);
        if (counts.predator) satietyParts.push(`охотники: расход сытости −${TYPE_RULES.predator.satietySavePct}% на каждого`);
        /* Расход сытости в час: та же формула, что в demoSettle и в SQL. */
        const satietyDrain = (1.5
            + 0.3 * (fishRows.length - counts.predator)
            + 0.3 * counts.predator * PREDATOR_SATIETY_FACTOR)
            * (1 - 0.08 * filterLevel);
        const satietyDrainTitle = `Сколько процентов сытости уходит за час: ${fishRows.length} рыб`
            + (counts.predator ? `, из них охотников ${counts.predator}` : '')
            + (filterLevel ? `; фильтр −${filterLevel * 8}%` : '');
        const offlineParts = [];
        if (pumpLevel) offlineParts.push(`насос +${pumpLevel} ч`);
        if (counts.bottom && Math.floor(counts.bottom / TYPE_RULES.bottom.offlinePer) > 0) offlineParts.push(`донные +${Math.floor(counts.bottom / TYPE_RULES.bottom.offlinePer)} ч (по 1 за 3)`);
        if (counts.drift && Math.floor(counts.drift / TYPE_RULES.drift.offlinePer) > 0) offlineParts.push(`глубинные +${Math.floor(counts.drift / TYPE_RULES.drift.offlinePer)} ч (по 1 за 2)`);
        const signed = (value) => `${value > 0 ? '+' : ''}${value}%`;

        if (status) {
            status.hidden = false;
            status.innerHTML = `
                <div class="aq-hud-left">
                    <div class="aq-res-capsule">
                        <div class="aq-res-item" title="Еда для рыб: приходит сам со временем">🦠 <b>${fmt(aq.plankton)}</b> <span class="aq-res-rate aq-rate-plankton">+${rate(rates.planktonPerHour)}/ч</span></div>
                        <div class="aq-res-item" title="Валюта улучшений: дают взрослые рыбы">💎 <b>${fmt(pearls)}</b> <span class="aq-res-rate aq-rate-pearls">+${rate(rates.pearlsPerHour)}/ч</span></div>
                        <div class="aq-res-item" title="Золото игрока: им тоже платят за улучшения">💰 <b>${fmt(balance)}</b></div>
                    </div>
                    <div class="aq-mod-row">
                        <span class="aq-mod" title="Итоговый бонус к планктону: кормушка и типы рыб&#10;${planktonParts.join(' · ')}">🦠 Планктон ${signed(planktonPct)}</span>
                        <span class="aq-mod" title="Итоговый бонус к жемчугу: свет и типы рыб&#10;${pearlParts.join(' · ')}">💎 Жемчуг ${signed(pearlsPct)}</span>
                        <span class="aq-mod is-muted" title="Темп производства с поправкой на текущую сытость&#10;при сытости ${Math.round(satiety)}%">⏳ Темп ${productionPct}%</span>
                    </div>
                </div>
                <div class="aq-hud-center" title="Чем выше сытость, тем быстрее идёт производство\n${satietyParts.length ? satietyParts.join(' · ') : 'фильтр не влияет на расход'}">
                    <span class="aq-satiety-icon">🍽️</span>
                    <span class="aq-satiety-label">Сытость</span>
                    <span class="aq-satiety-bar"><i style="width:${satiety}%"></i></span>
                    <span class="aq-satiety-value">${Math.round(satiety)}%</span>
                    <span class="aq-satiety-drain" title="${esc(satietyDrainTitle)}">−${satietyDrain.toFixed(1)}%/ч</span>
                </div>
            `;


        }

        if (panel) {
            const upgrades = UPGRADE_ORDER.map((key) => {
                const item = info[key];
                if (!item) return '';
                const level = Number(item.level) || 0;
                const max = Number(item.max) || 0;
                const cost = Number(item.cost) || 0;
                const gold = Number(item.gold) || 0;
                const planktonCost = Number(item.plankton) || 0;
                const maxed = level >= max;
                const disabled = maxed || pearls < cost || balance < gold || (Number(aq.plankton) || 0) < planktonCost;
                return `<button type="button" class="aq-upgrade${maxed ? ' is-max' : ''}"
                    data-aquarium-upgrade="${esc(key)}"
                    title="${esc(item.effect || '')}"
                    ${disabled ? 'disabled' : ''}>
                    <span class="aq-upgrade-top">
                        <span class="aq-upgrade-name">${esc(item.title || key)}</span>
                        <span class="aq-upgrade-level">ур. ${level}${max ? ` / ${max}` : ''}</span>
                    </span>
                    <span class="aq-upgrade-gives">Даёт: ${esc(UPGRADE_GIVES[key] || '')}</span>
                    <span class="aq-upgrade-effect">${esc(item.effect || '')}</span>
                    <span class="aq-upgrade-current">${esc(upgradeEffectLabel(key, level))}</span>
                    <span class="aq-upgrade-track"><i style="width:${max ? Math.min(100, Math.round(level / max * 100)) : 0}%"></i></span>
                    <span class="aq-upgrade-price">${maxed ? 'максимум' : `Купить · ${fmt(cost)} 💎 + ${fmt(gold)} 💰${planktonCost > 0 ? ` + ${fmt(planktonCost)} 🦠` : ''}`}</span>
                </button>`;
            }).join('');

            const slotMaxed = slotsOwned >= slotMax;
            const slotDisabled = slotMaxed || pearls < slotCost;
            const maxPearlsByDay = Math.floor(exchangeLeft / exchangeRate);
            const maxPearls = Math.min(Math.floor(pearls), maxPearlsByDay);
            const canExchange = maxPearls >= 1;
            const exchangeDefault = canExchange ? Math.min(100, maxPearls) : 0;

            panel.hidden = false;
            panel.innerHTML = `
                <div class="aq-tabs">
                    <button type="button" class="aq-tab ${aquariumTab === 'upgrades' ? 'is-active' : ''}" data-aq-tab="upgrades">Улучшения</button>
                    <button type="button" class="aq-tab ${aquariumTab === 'bonuses' ? 'is-active' : ''}" data-aq-tab="bonuses">Бонусы</button>
                </div>
                <div class="aq-status-pill">
                    <span title="Сколько рыб уже дают жемчуг">👥 Взрослых ${adults}/${fishRows.length}</span>
                    <span title="Сколько часов оффлайна покрывает аквариум: база, насос, донные и глубинные рыбы\n${offlineParts.length ? offlineParts.join(' · ') : 'база 4 ч'}">🌙 Оффлайн ${offlineHours} ч</span>
                    <button type="button" class="aq-refresh-btn" data-action="refresh-all" title="Обновить данные">↻</button>
                </div>
                <div class="aq-tab-panel" data-aq-tab-panel="upgrades" ${aquariumTab === 'upgrades' ? '' : 'hidden'}>
                <div class="aq-panel-head">
                    <div class="panel-title"><span class="panel-icon">🛠️</span> Улучшения</div>
                    <span class="aq-group-caption">покупаются за жемчуг и золото</span>
                </div>
                <div class="aq-upgrades">${upgrades}</div>
                <div class="aq-divider" role="separator" aria-label="Стоки жемчуга"></div>
                <div class="aq-endgame">
                    <div class="aq-endgame-card">
                        <div class="aq-endgame-top">
                            <span class="aq-endgame-title">🐠 Места в аквариуме</span>
                            <span class="aq-endgame-value">${fmt(limit)} рыб</span>
                        </div>
                        <span class="aq-endgame-caption">докуплено ${slotsOwned} из ${slotMax}</span>
                        <button class="aq-endgame-btn" type="button" data-aq-buy-slot
                            title="${slotMaxed ? 'Все места уже куплены' : `Ещё одно место за ${fmt(slotCost)} жемчуга`}"
                            ${slotDisabled ? 'disabled' : ''}>${slotMaxed ? 'все места куплены' : `+1 место · ${fmt(slotCost)} 💎`}</button>
                    </div>
                    <div class="aq-endgame-card">
                        <div class="aq-endgame-top">
                            <span class="aq-endgame-title">💱 Обмен: жемчуг → золото</span>
                            <span class="aq-endgame-value">1 💎 = ${fmt(exchangeRate)} 💰</span>
                        </div>
                        <span class="aq-endgame-caption">сегодня обменяно на ${fmt(exchangeGold)} из ${fmt(exchangeCap)} 💰</span>
                        <div class="aq-endgame-row">
                            <input class="aq-endgame-input" id="aq-exchange-input" type="number" min="1" step="1"
                                value="${exchangeDefault}" aria-label="Сколько жемчуга обменять"
                                title="Сколько жемчуга обменять: 1 💎 = ${fmt(exchangeRate)} 💰"
                                ${canExchange ? '' : 'disabled'}>
                            <button class="aq-endgame-btn" type="button" data-aq-exchange
                                title="${canExchange ? 'Обменять жемчуг на золото' : 'Обменивать нечего или суточный лимит выбран'}"
                                ${canExchange ? '' : 'disabled'}>Обменять 💎</button>
                        </div>
                    </div>
                </div>
                </div>
                <div class="aq-tab-panel" data-aq-tab-panel="bonuses" ${aquariumTab === 'bonuses' ? '' : 'hidden'}>
                    <table class="aq-bonus-table">
                        <thead><tr><th>Бонус</th><th>Значение</th><th>Откуда</th></tr></thead>
                        <tbody>
                            <tr class="aq-bonus-section"><td colspan="3">База</td></tr>
                            <tr><td>Планктон/ч (база редкости)</td><td>${fmt(basePlankton)}</td><td>${planktonBaseSource}</td></tr>
                            <tr><td>Собиратели</td><td>+${fmt(flatPlankton)} 🦠/ч</td><td>собиратель: +5 🦠/ч за рыбу × ${counts.surface}</td></tr>
                            <tr class="aq-bonus-section"><td colspan="3">Бонусы (умножаются, а не складываются)</td></tr>
                            <tr><td>Прирост к базе редкости</td><td>+${planktonPct}%</td><td>${planktonParts.length ? planktonParts.join(', ') : 'база'}</td></tr>
                            <tr><td>Итого планктон/ч</td><td>${fmt(actualPlankton)}</td><td>база + собиратели + бонусы</td></tr>
                            <tr class="aq-bonus-section"><td colspan="3">База</td></tr>
                            <tr><td>Жемчуг/ч (база)</td><td>${rate(stats.pearlUnits)}</td><td>${pearlBaseSource}</td></tr>
                            <tr class="aq-bonus-section"><td colspan="3">Бонусы (умножаются, а не складываются)</td></tr>
                            <tr><td>Бонус жемчуга</td><td>+${pearlsPct}%</td><td>${pearlParts.length ? pearlParts.join(', ') : 'база'}</td></tr>
                            <tr><td>Сытость/ч</td><td>−${satietyDrain.toFixed(1)}%</td><td>${satietyParts.length ? satietyParts.join(', ') : 'база'}</td></tr>
                            <tr><td>Оффлайн</td><td>${offlineHours} ч</td><td>${offlineParts.length ? offlineParts.join(', ') : 'база 4 ч'}</td></tr>
                            <tr><td>Виды для хранителей</td><td>${stats.species}</td><td>лимит 20 на хранителя</td></tr>
                            <tr><td>Хранители-трофеи</td><td>${stats.ambushTrophyCount || 0}</td><td>множитель ×${stats.ambushMult.toFixed(2)}</td></tr>
                        </tbody>
                    </table>
                </div>
            `;

            panel.querySelectorAll('[data-aq-tab]').forEach((btn) => {
                btn.addEventListener('click', () => {
                    aquariumTab = btn.dataset.aqTab;
                    panel.querySelectorAll('[data-aq-tab]').forEach((item) => {
                        item.classList.toggle('is-active', item.dataset.aqTab === aquariumTab);
                    });
                    panel.querySelectorAll('[data-aq-tab-panel]').forEach((item) => {
                        item.hidden = item.dataset.aqTabPanel !== aquariumTab;
                    });
                });
            });
        }
    }

    /* Список рыб и передача тех же строк в Phaser: один aquarium.id — одна рыба. */
    function renderAquarium() {
        const list = el('aquarium-list');
        const counter = el('aquarium-counter');
        const empty = el('aquarium-empty');
        if (!list) return;

        const channel = currentChannel();
        /* В демо сначала начисляем производство, чтобы кнопки кормления и
           цифры в списке были такими же свежими, как в панели. */
        if (state.demo) ensureAqSettled();
        const rows = (channel && Array.isArray(channel.aquarium)) ? channel.aquarium : [];
        const bag = aquariumBagFish(channel);
        const limit = aquariumLimitOf(channel);
        if (counter) counter.textContent = `${rows.length} / ${limit}`;
        if (empty) empty.hidden = rows.length > 0 || !channel;

        /* Жемчуг одной рыбы в час: те же множители, что в полосе сверху. */
        const aqState = channel && channel.aquariumState;
        const lightLevel = Number((upgradeInfo(aqState).light || {}).level) || 0;
        const satietyNow = aqState
            ? Math.max(0, Math.min(100, Number(aqState.satiety) || 0))
            : 100;
        const pearlMult = (1 + 0.20 * lightLevel)
            * typeStats(rows).ambushMult
            * (0.25 + 0.75 * satietyNow / 100);

        list.innerHTML = rows.length
            ? rows.map((row) => aquariumRowHtml(row, 'aquarium', pearlMult)).join('')
            : '<li class="aquarium-empty-row">В аквариуме пока нет рыб — запустите кого-нибудь из инвентаря.</li>';

        const bagList = el('aquarium-bag-list');
        const bagCount = el('aquarium-bag-count');
        if (bagCount) bagCount.textContent = String(bag.length);
        if (bagList) {
            bagList.innerHTML = bag.length
                ? bag.map((item) => aquariumRowHtml(item, 'bag')).join('')
                : '<li class="aquarium-empty-row">В инвентаре нет рыб — поймайте кого-нибудь.</li>';
        }

        renderAquariumProgress();
        initAquariumImages();
        loadAquariumBg();

        if (window.Aquarium) {
            try {
                window.Aquarium.setFish(rows || [], limit);
            } catch (error) {
                console.warn('aquarium scene:', error);
            }
        }
    }

    /* Наведение на строку подсвечивает рыбу, наведение на рыбу — строку.
       Перетаскивание: из инвентаря на сцену — добавить, из аквариума в инвентарь — убрать. */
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

        /* Перенос между списками: в аквариум — из инвентаря, в инвентарь — из аквариума.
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
            const feed = event.target.closest('[data-aquarium-feed]');
            if (feed) {
                event.preventDefault();
                feedAquariumFish(feed.dataset.aquariumFeed);
                return;
            }
            const upgrade = event.target.closest('[data-aquarium-upgrade]');
            if (upgrade) {
                event.preventDefault();
                buyAquariumUpgrade(upgrade.dataset.aquariumUpgrade);
                return;
            }
            const buySlot = event.target.closest('[data-aq-buy-slot]');
            if (buySlot) {
                event.preventDefault();
                buyAquariumSlot();
                return;
            }
            const exchange = event.target.closest('[data-aq-exchange]');
            if (exchange) {
                event.preventDefault();
                const input = el('aq-exchange-input');
                exchangeAquariumPearls(input ? input.value : 0);
                return;
            }
            const sell = event.target.closest('[data-aquarium-sell]');
            if (sell) {
                event.preventDefault();
                sellAquariumBagFish(sell.dataset.aquariumSell);
                return;
            }
            const action = event.target.closest('[data-aquarium-action]');
            if (!action) return;
            event.preventDefault();
            if (action.dataset.aquariumAction === 'add') addAquariumFish(action.dataset.aquariumId);
            else if (action.dataset.aquariumLocked !== '1') removeAquariumFish(action.dataset.aquariumId);
        });

        list.addEventListener('click', (event) => {
            if (event.target.closest('[data-aquarium-action]') || event.target.closest('[data-aquarium-feed]') || event.target.closest('[data-aquarium-sell]')) return;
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

    /* Демо-кормление: те же траты и рост, что в SQL. */
    function demoFeed(aquariumId) {
        const channel = currentChannel();
        const aq = channel && channel.aquariumState;
        if (!aq) return { ok: false, code: 'no_state' };
        const fish = (channel.aquarium || []).find((row) => String(row.id) === String(aquariumId));
        if (!fish) return { ok: false, code: 'not_found' };
        /* Трофей не растёт: кормление только тратило бы планктон. */
        if (isTrophyFish(fish)) return { ok: false, code: 'not_feedable' };
        const cost = feedCostFor(fish.rarity, hasMidwater(channel.aquarium));
        if ((Number(aq.plankton) || 0) < cost) {
            return { ok: false, code: 'no_food', plankton: Number(aq.plankton) || 0, cost, rarity: fish.rarity };
        }

        const before = Math.max(0, Number(fish.aq && fish.aq.meals) || 0);
        const after = before + 1;
        const weightStage = weightStageOf(fish);
        const beforeStage = stageOf(before, weightStage);
        const afterStage = stageOf(after, weightStage);
        fish.aq = { meals: after };
        aq.plankton = (Number(aq.plankton) || 0) - cost;
        aq.satiety = Math.min(100, (Number(aq.satiety) || 0) + 25);

        return {
            ok: true,
            plankton: aq.plankton,
            cost,
            rarity: fish.rarity,
            fed: {
                name: fish.name,
                mealsToNext: mealsToNext(after, afterStage, weightStage),
                stageName: STAGE_NAMES[afterStage],
                levelUp: afterStage > beforeStage
            }
        };
    }

    /* Демо-улучшение: цена = base * growth^level, как в базе. */
    function demoUpgrade(key) {
        const channel = currentChannel();
        const aq = channel && channel.aquariumState;
        if (!aq) return { ok: false, code: 'no_state' };
        const info = demoUpgradeInfo(aq)[key];
        if (!info) return { ok: false, code: 'bad_upgrade' };
        if (info.level >= info.max) return { ok: false, code: 'max_level' };
        const player = channel.player || (channel.player = {});
        const balance = Number(player.balance) || 0;
        if ((Number(aq.pearls) || 0) < info.cost) {
            return { ok: false, code: 'no_pearls', cost: info.cost, pearls: Number(aq.pearls) || 0, gold: info.gold, balance };
        }
        if (balance < info.gold) {
            return { ok: false, code: 'no_gold', cost: info.cost, pearls: Number(aq.pearls) || 0, gold: info.gold, balance };
        }
        if ((Number(aq.plankton) || 0) < (Number(info.plankton) || 0)) {
            return { ok: false, code: 'no_plankton', cost: info.cost, pearls: Number(aq.pearls) || 0, gold: info.gold, balance, plankton: Number(aq.plankton) || 0 };
        }
        aq.pearls = (Number(aq.pearls) || 0) - info.cost;
        player.balance = balance - info.gold;
        aq.plankton = (Number(aq.plankton) || 0) - (Number(info.plankton) || 0);
        aq.upgrades = { ...demoLevels(aq), [key]: info.level + 1 };
        return {
            ok: true,
            pearls: aq.pearls,
            balance: player.balance,
            upgrades: demoUpgradeInfo(aq)
        };
    }

    /* Демо-покупка места: та же цена, что в SQL aquarium_aq_slot_cost. */
    function demoBuySlot() {
        const channel = currentChannel();
        const aq = channel && channel.aquariumState;
        if (!aq) return { ok: false, code: 'no_state' };
        const owned = Math.max(0, Number(aq.extraSlots) || 0);
        if (owned >= SLOT_MAX) return { ok: false, code: 'max_slots', slots: owned, max: SLOT_MAX };
        const cost = slotCostFor(owned);
        if ((Number(aq.pearls) || 0) < cost) {
            return { ok: false, code: 'no_pearls', cost, pearls: Number(aq.pearls) || 0 };
        }
        aq.pearls = (Number(aq.pearls) || 0) - cost;
        aq.extraSlots = owned + 1;
        state.aquariumLimit = AQUARIUM_LIMIT_DEFAULT + aq.extraSlots;
        return {
            ok: true,
            pearls: aq.pearls,
            slots: aq.extraSlots,
            limit: state.aquariumLimit,
            nextCost: slotCostFor(aq.extraSlots)
        };
    }

    /* Демо-обмен: курс 10:1 и суточный лимит из SQL. */
    function demoExchange(pearls) {
        const channel = currentChannel();
        const aq = channel && channel.aquariumState;
        if (!aq) return { ok: false, code: 'no_state' };
        const amount = Math.floor(Number(pearls));
        if (!Number.isFinite(amount) || amount <= 0) {
            return { ok: false, code: 'bad_amount', rate: EXCHANGE_RATE, cap: EXCHANGE_CAP };
        }
        const spent = aq.exchangeDay === todayKey() ? Number(aq.exchangeGold) || 0 : 0;
        const gold = amount * EXCHANGE_RATE;
        if (gold > EXCHANGE_CAP - spent) {
            return {
                ok: false, code: 'limit',
                rate: EXCHANGE_RATE, cap: EXCHANGE_CAP,
                spent, left: Math.max(0, EXCHANGE_CAP - spent),
                pearls: Number(aq.pearls) || 0
            };
        }
        if ((Number(aq.pearls) || 0) < amount) {
            return { ok: false, code: 'no_pearls', cost: amount, pearls: Number(aq.pearls) || 0 };
        }
        const player = channel.player || (channel.player = {});
        aq.pearls = (Number(aq.pearls) || 0) - amount;
        aq.exchangeDay = todayKey();
        aq.exchangeGold = spent + gold;
        player.balance = (Number(player.balance) || 0) + gold;
        return {
            ok: true,
            pearls: aq.pearls,
            balance: player.balance,
            gold,
            spent: aq.exchangeGold,
            left: Math.max(0, EXCHANGE_CAP - aq.exchangeGold)
        };
    }

    async function feedAquariumFish(aquariumId) {
        const channel = currentChannel();
        if (!channel || state.aquariumBusy) return;

        if (state.demo) {
            const result = demoFeed(aquariumId);
            if (!result.ok) {
                if (result.code === 'not_feedable') toast('Трофей не растёт: кормить его нельзя.');
                else if (result.code === 'no_food') toast(`Нужно ${fmt(result.cost)} планктона, а сейчас ${fmt(result.plankton)}.`);
                else toast('Эту рыбу не удалось покормить.');
                return;
            }
            renderAquarium();
            const fed = result.fed;
            toast(fed.levelUp
                ? `${fed.name} вырос: теперь ${fed.stageName}!`
                : `${fed.name} поел. Планктон: ${fmt(result.plankton)}.`);
            return;
        }

        if (!SUPABASE_READY || !client) return;
        state.aquariumBusy = true;
        try {
            const { data, error } = await client.rpc('aquarium_cabinet_feed', {
                p_channel_id: Number(channel.id),
                p_aquarium_id: Number(aquariumId)
            });
            if (error) throw error;
            if (!data || data.ok !== true) {
                if (data && data.code === 'not_feedable') {
                    toast('Трофей не растёт: кормить его нельзя.');
                } else if (data && data.code === 'no_food') {
                    toast(`Нужно ${fmt(data.cost || FEED_BASE_COST)} планктона, а сейчас ${fmt(data.plankton)}.`);
                } else if (data && data.code === 'not_found') {
                    toast('Рыбы уже нет в аквариуме.');
                } else {
                    toast('Эту рыбу не удалось покормить.');
                }
                return;
            }
            applyAquariumBundle(channel, data);
            renderAll();
            const fed = data.fed || {};
            toast(fed.levelUp
                ? `${fed.name || 'Рыба'} выросла: теперь ${fed.stageName || 'крупнее'}!`
                : `${fed.name || 'Рыба'} поел(а). Планктон: ${fmt(data.plankton)}.`);
        } catch (error) {
            console.warn('aquarium_cabinet_feed:', error && error.message);
            toast('Кормление пока недоступно в базе.');
        } finally {
            state.aquariumBusy = false;
        }
    }

    async function buyAquariumUpgrade(key) {
        const channel = currentChannel();
        if (!channel || state.aquariumBusy) return;

        if (state.demo) {
            const result = demoUpgrade(key);
            if (!result.ok) {
                if (result.code === 'no_pearls') toast(`Нужно ${fmt(result.cost)} жемчуга, а у вас ${fmt(result.pearls)}.`);
                else if (result.code === 'no_gold') toast(`Нужно ${fmt(result.gold)} золота, а у вас ${fmt(result.balance)}.`);
                else if (result.code === 'no_plankton') {
                    const need = (demoUpgradeInfo(channel.aquariumState || {})[key] || {}).plankton || 0;
                    toast(`Нужно ${fmt(need)} планктона.`);
                }
                else if (result.code === 'max_level') toast('Это улучшение уже максимальное.');
                else toast('Не удалось купить улучшение.');
                return;
            }
            renderAquarium();
            const info = result.upgrades[key];
            toast(`${info.title}: уровень ${info.level}. Жемчуг: ${fmt(result.pearls)}. Золото: ${fmt(result.balance)}.`);
            return;
        }

        if (!SUPABASE_READY || !client) return;
        state.aquariumBusy = true;
        try {
            const { data, error } = await client.rpc('aquarium_cabinet_upgrade', {
                p_channel_id: Number(channel.id),
                p_upgrade: key
            });
            if (error) throw error;
            if (!data || data.ok !== true) {
                if (data && data.code === 'no_pearls') {
                    toast(`Нужно ${fmt(data.cost)} жемчуга, а у вас ${fmt(data.pearls)}.`);
                } else if (data && data.code === 'no_gold') {
                    toast(`Нужно ${fmt(data.gold)} золота, а у вас ${fmt(data.balance)}.`);
                } else if (data && data.code === 'no_plankton') {
                    toast(`Нужно ${fmt(data.plankton || 0)} планктона.`);
                } else if (data && data.code === 'max_level') {
                    toast('Это улучшение уже максимальное.');
                } else {
                    toast('Не удалось купить улучшение.');
                }
                return;
            }
            applyAquariumBundle(channel, data);
            renderAll();
            const info = (data.upgrades && data.upgrades[key]) || {};
            const goldLeft = data.balance != null ? ` Золото: ${fmt(data.balance)}.` : '';
            toast(`${info.title || 'Улучшение'}: уровень ${Number(info.level) || 0}. Жемчуг: ${fmt(data.pearls)}.${goldLeft}`);
        } catch (error) {
            console.warn('aquarium_cabinet_upgrade:', error && error.message);
            toast('Улучшения пока недоступны в базе.');
        } finally {
            state.aquariumBusy = false;
        }
    }

    async function buyAquariumSlot() {
        const channel = currentChannel();
        if (!channel || state.aquariumBusy || !channel.aquariumState) return;

        if (state.demo) {
            const result = demoBuySlot();
            if (!result.ok) {
                if (result.code === 'no_pearls') toast(`Место стоит ${fmt(result.cost)} жемчуга, а у вас ${fmt(result.pearls)}.`);
                else if (result.code === 'max_slots') toast('Все дополнительные места уже куплены.');
                else toast('Не удалось купить место.');
                return;
            }
            renderAquarium();
            toast(`Новое место: в аквариуме теперь ${fmt(result.limit)} рыб. Жемчуг: ${fmt(result.pearls)}.`);
            return;
        }

        if (!SUPABASE_READY || !client) return;
        state.aquariumBusy = true;
        try {
            const { data, error } = await client.rpc('aquarium_cabinet_buy_slot', {
                p_channel_id: Number(channel.id)
            });
            if (error) throw error;
            if (!data || data.ok !== true) {
                if (data && data.code === 'no_pearls') {
                    toast(`Место стоит ${fmt(data.cost)} жемчуга, а у вас ${fmt(data.pearls)}.`);
                } else if (data && data.code === 'max_slots') {
                    toast('Все дополнительные места уже куплены.');
                } else {
                    toast('Не удалось купить место.');
                }
                return;
            }
            applyAquariumBundle(channel, data);
            renderAll();
            toast(`Новое место: в аквариуме теперь ${fmt(data.limit)} рыб. Жемчуг: ${fmt(data.pearls)}.`);
        } catch (error) {
            console.warn('aquarium_cabinet_buy_slot:', error && error.message);
            toast('Покупка места пока недоступна в базе.');
        } finally {
            state.aquariumBusy = false;
        }
    }

    async function exchangeAquariumPearls(pearls) {
        const channel = currentChannel();
        if (!channel || state.aquariumBusy || !channel.aquariumState) return;
        const amount = Math.floor(Number(pearls));
        if (!Number.isFinite(amount) || amount <= 0) {
            toast('Введите, сколько жемчуга обменять.');
            return;
        }

        if (state.demo) {
            const result = demoExchange(amount);
            if (!result.ok) {
                if (result.code === 'limit') {
                    toast(`За сутки можно обменять не больше ${fmt(result.cap)} золота: осталось ${fmt(result.left)}.`);
                } else if (result.code === 'no_pearls') {
                    toast(`Нужно ${fmt(result.cost)} жемчуга, а у вас ${fmt(result.pearls)}.`);
                } else {
                    toast('Не удалось обменять жемчуг.');
                }
                return;
            }
            renderAquarium();
            toast(`Обменяно ${fmt(amount)} 💎 на ${fmt(result.gold)} 💰. Золото: ${fmt(result.balance)}.`);
            return;
        }

        if (!SUPABASE_READY || !client) return;
        state.aquariumBusy = true;
        try {
            const { data, error } = await client.rpc('aquarium_cabinet_exchange', {
                p_channel_id: Number(channel.id),
                p_pearls: amount
            });
            if (error) throw error;
            if (!data || data.ok !== true) {
                if (data && data.code === 'limit') {
                    toast(`За сутки можно обменять не больше ${fmt(data.cap)} золота: осталось ${fmt(data.left)}.`);
                } else if (data && data.code === 'no_pearls') {
                    toast(`Нужно ${fmt(data.cost)} жемчуга, а у вас ${fmt(data.pearls)}.`);
                } else {
                    toast('Не удалось обменять жемчуг.');
                }
                return;
            }
            applyAquariumBundle(channel, data);
            renderAll();
            toast(`Обменяно ${fmt(amount)} 💎 на ${fmt(data.gold)} 💰. Золото: ${fmt(data.balance)}.`);
        } catch (error) {
            console.warn('aquarium_cabinet_exchange:', error && error.message);
            toast('Обмен пока недоступен в базе.');
        } finally {
            state.aquariumBusy = false;
        }
    }

    /* Перетаскивание в аквариум. В демо данные меняются локально, в базе —
       через RPC aquarium_add_item / aquarium_remove_item (миграция 74). */
    /* Продажа рыбы из инвентаря: вся логика (подтверждение, RPC, баланс,
       перезагрузка инвентаря) уже есть в модуле инвентаря, здесь только
       синхронизируем аквариум после неё. */
    async function sellAquariumBagFish(inventoryId) {
        const channel = currentChannel();
        if (!channel || state.aquariumBusy) return;
        if (!(channel.inventory || []).some((entry) => String(entry.id) === String(inventoryId))) return;
        state.aquariumBusy = true;
        try {
            await sellItem(inventoryId);
            renderAll();
        } finally {
            state.aquariumBusy = false;
        }
    }

    async function addAquariumFish(inventoryId) {
        const channel = currentChannel();
        if (!channel || state.aquariumBusy) return;
        const item = (channel.inventory || []).find((entry) => entry.id === String(inventoryId));
        if (!item) return;
        const current = Array.isArray(channel.aquarium) ? channel.aquarium : [];
        const limit = aquariumLimitOf(channel);
        if (current.length >= limit) {
            toast(`В аквариуме уже ${limit} рыб — сначала уберите кого-нибудь.`);
            return;
        }

        if (state.demo) {
            /* Сначала начисляем по старому составу, иначе новая рыба
               посчитается за прошедшее время, в котором её не было. */
            demoSettle();
            const weight = 600;
            current.push({
                id: `demo-aquarium-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
                itemId: item.item_id,
                fishType: fishTypeOf(item) || DEMO_FISH_TYPES[item.item_id] || null,
                name: item.name,
                rarity: item.rarity || 'common',
                weight,
                caughtAt: new Date().toISOString(),
                aq: item.aq || { meals: 0 }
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
            applyAquariumBundle(channel, data);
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
            /* Сначала начисляем по старому составу, иначе убранная рыба
               «исчезнет» из расчёта за прошедшее время. */
            demoSettle();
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
                /* Демо: прогресс рыбы переезжает вместе с ней, как meta.aq в базе. */
                aq: row.aq || null,
                meta: row.weight > 0 ? `Вес: ${(row.weight / 1000).toFixed(3)} кг` : ''
            });
            renderAll();
            toast(`${row.name} — обратно в инвентарь`);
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
                    toast('Рыба заблокирована после добавления в аквариум (до 12 часов, зависит от улучшения).');
                } else {
                    toast('Эту рыбу не удалось вернуть в инвентарь.');
                }
                return;
            }
            applyAquariumBundle(channel, data);
            renderAll();
            toast(`${data.name || row.name} — обратно в инвентарь`);
        } catch (error) {
            console.warn('aquarium_remove_item:', error && error.message);
            toast('Удаление из кабинета пока недоступно в базе.');
        } finally {
            state.aquariumBusy = false;
        }
    }

    return {
        demoAquariumRows,
        demoAquariumState,
        aquariumBagFish,
        aquariumRowHtml,
        renderAquarium,
        bindAquarium,
        feedAquariumFish,
        buyAquariumUpgrade,
        addAquariumFish,
        removeAquariumFish
    };
}
