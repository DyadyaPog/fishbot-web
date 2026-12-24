// Вклад типов рыб в аквариум — один список чисел на весь сайт.
// Те же числа живут в SQL: aquarium_aq_type_mods() и aquarium_aq_pearl_coef().
// Меняешь число здесь — поменяй его там и в fishBot/docs/systems/aquarium.md.

const MODULE_VERSION = new URL(import.meta.url).search;
const { TROPHY_TYPES } = await import(`./aquarium-trophy-types.js${MODULE_VERSION}`);

/* Трофейные типы (role и pearlBase) приходят из сгенерированного модуля:
   источник правды — fishBot/src/config/aquarium-trophy-types.js. */
const TROPHY_RULES = Object.fromEntries(
    Object.entries(TROPHY_TYPES).map(([key, rule]) => [key, { role: rule.role, pearlBase: rule.pearlBase }])
);

export const TYPE_RULES = {
    surface:  { role: 'Собиратель', pearl: 0.8, planktonFlat: 5 },
    midwater: { role: 'Труженик',   pearl: 1,   feedDiscountPct: 10 },
    bottom:   { role: 'Фильтратор', pearl: 1.2, offlinePer: 3 },
    predator: { role: 'Охотник',    pearl: 0.9, satietySavePct: 15 },
    ambush:   { role: 'Хранитель',  pearl: 0.5, speciesPct: 0.5, speciesCapPct: 20 },
    eel:      { role: 'Энергетик',  pearl: 1,   planktonPct: 5, planktonCapPct: 25 },
    drift:    { role: 'Глубинный',  pearl: 1.1, offlinePer: 2 },
    jelly:    { role: 'Экзот',      pearl: 1.2, planktonPct: 10 },
    ...TROPHY_RULES
};

export const TYPE_KEYS = Object.keys(TYPE_RULES);

/* Русские подписи типов — один список для аквариума и коллекции. */
export const FISH_TYPE_LABELS = Object.fromEntries(
    TYPE_KEYS.map((key) => [key, TYPE_RULES[key].role])
);
export const TROPHY_PEARL_MULT = 1.5;

/* База жемчуга от редкости: столько 💎/ч даёт взрослая рыба до поправки
   на тип, трофей, свет и сытость. Те же числа в SQL aquarium_aq_pearl_rarity. */
export const RARITY_PEARL = {
    common: 1,
    uncommon: 1.5,
    rare: 2,
    epic: 3,
    legendary: 5,
    mythic: 8,
    hidden: 12
};

export function rarityPearl(rarity) {
    return RARITY_PEARL[String(rarity || 'common').toLowerCase()] || RARITY_PEARL.common;
}

/* Цена кормления с тружеником и доля расхода сытости у охотника. */
export const FEED_PRICE_FACTOR = 1 - TYPE_RULES.midwater.feedDiscountPct / 100;
export const PREDATOR_SATIETY_FACTOR = 1 - TYPE_RULES.predator.satietySavePct / 100;

/* Признак трофея: тайная или уникальная рыба. То же правило в SQL
   aquarium_aq_is_trophy. */
export function isTrophyFish(row) {
    const rarity = String(row && row.rarity || '').toLowerCase();
    const unique = Boolean(row && (row.unique || row.is_unique));
    return unique || rarity === 'hidden';
}

/* Тип рыбы: у трофея сохраняется его трофейный тип из реестра TROPHY_TYPES,
   если он там есть; иначе — общий trophy_midwater. У остальных рыб —
   fish_type из meta. То же правило в SQL aquarium_aq_fish_type. */
export function fishTypeOf(row) {
    const stored = String(row && (row.fishType || row.fish_type) || '').toLowerCase();
    if (isTrophyFish(row)) {
        const rule = TYPE_RULES[stored];
        if (rule && rule.pearlBase != null) return stored;
        return 'trophy_midwater';
    }
    return stored;
}

export function pearlCoef(type) {
    const rule = TYPE_RULES[String(type || '').toLowerCase()];
    return rule && rule.pearl != null ? rule.pearl : 1;
}

/* База жемчуга одной рыбы до общих бонусов аквариума.
   Трофей даёт pearlBase своего типа, остальные — от редкости, типа и стадии. */
export function fishPearlUnits(row, stage = 2) {
    const type = fishTypeOf(row);
    const rule = TYPE_RULES[type];
    if (rule && rule.pearlBase != null) return rule.pearlBase;
    if (Number(stage) < 2) return 0;
    return rarityPearl(row && row.rarity)
        * pearlCoef(type)
        * (Number(stage) >= 3 ? TROPHY_PEARL_MULT : 1);
}

/* Подпись «что даёт тип» собирается из чисел, чтобы текст не расходился с расчётом. */
export function typeEffectLabel(type) {
    const rule = TYPE_RULES[String(type || '').toLowerCase()];
    if (!rule) return '';
    const pearl = rule.pearlBase != null
        ? `💎 ${rule.pearlBase}/ч`
        : `💎 ×${rule.pearl.toFixed(1)}`;
    const parts = [pearl];
    if (rule.planktonFlat) parts.push(`+${rule.planktonFlat} 🦠/ч`);
    if (rule.feedDiscountPct) parts.push(`кормление −${rule.feedDiscountPct}%`);
    /* Не «сытость −15%», а расход: сытость падает медленнее. */
    if (rule.satietySavePct) parts.push(`расход сытости −${rule.satietySavePct}%`);
    if (rule.speciesPct) parts.push(`+${rule.speciesPct}% за вид (до +${rule.speciesCapPct}%)`);
    if (rule.planktonPct) {
        parts.push(rule.planktonCapPct
            ? `+${rule.planktonPct}% 🦠 (до +${rule.planktonCapPct}%)`
            : `+${rule.planktonPct}% 🦠`);
    }
    if (rule.offlinePer) parts.push(`+1 ч оффлайна за ${rule.offlinePer}`);
    return parts.join(', ');
}

/* Общие множители от типов: те же формулы, что в SQL aquarium_aq_type_mods. */
export function typeMods(counts, species, ambushTrophyCount = 0) {
    const eel = TYPE_RULES.eel;
    const jelly = TYPE_RULES.jelly;
    const ambush = TYPE_RULES.ambush;
    const trophyKeepers = Math.max(0, Math.floor(Number(ambushTrophyCount) || 0));
    const decaySum = trophyKeepers > 0
        ? (1 - Math.pow(0.75, trophyKeepers)) / 0.25
        : 0;
    const speciesBonus = trophyKeepers > 0
        ? ambush.speciesPct / 100 * Math.min(ambush.speciesCapPct, species || 0) * decaySum
        : 0;
    return {
        planktonFlat: TYPE_RULES.surface.planktonFlat * (counts.surface || 0),
        eelMult: 1 + Math.min(eel.planktonPct / 100 * (counts.eel || 0), eel.planktonCapPct / 100),
        jellyMult: 1 + jelly.planktonPct / 100 * (counts.jelly || 0),
        ambushMult: 1 + speciesBonus,
        offlineBonus: Math.floor((counts.bottom || 0) / TYPE_RULES.bottom.offlinePer)
            + Math.floor((counts.drift || 0) / TYPE_RULES.drift.offlinePer)
    };
}
