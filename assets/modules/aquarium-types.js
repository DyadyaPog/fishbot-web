// Вклад типов рыб в аквариум — один список чисел на весь сайт.
// Те же числа живут в SQL: aquarium_aq_type_mods() и aquarium_aq_pearl_coef().
// Меняешь число здесь — поменяй его там и в fishBot/docs/systems/aquarium.md.

export const TYPE_RULES = {
    surface:  { role: 'Собиратель', pearl: 0.8, planktonFlat: 5 },
    midwater: { role: 'Труженик',   pearl: 1,   feedDiscountPct: 10 },
    bottom:   { role: 'Фильтратор', pearl: 1.2, offlinePer: 3 },
    predator: { role: 'Охотник',    pearl: 0.9, satietySavePct: 15 },
    ambush:   { role: 'Хранитель',  pearl: 1.3, speciesPct: 1, speciesCapPct: 20 },
    eel:      { role: 'Энергетик',  pearl: 1,   planktonPct: 5, planktonCapPct: 25 },
    drift:    { role: 'Глубинный',  pearl: 1.1, offlinePer: 2 },
    jelly:    { role: 'Экзот',      pearl: 1.2, planktonPct: 10 },
    /* Трофей — тайная рыба: своя база жемчуга без своих множителей.
       Ключ trophy_midwater: трофей держится в толще воды, поведение своё. */
    trophy_midwater: { role: 'Трофей', pearlBase: 30 }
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

/* Тип рыбы: тайная или уникальная рыба — всегда трофей, иначе метка из meta.
   То же правило в SQL aquarium_aq_fish_type и в сцене аквариума. */
export function fishTypeOf(row) {
    const rarity = String(row && row.rarity || '').toLowerCase();
    const unique = Boolean(row && (row.unique || row.is_unique));
    if (unique || rarity === 'hidden') return 'trophy_midwater';
    return String(row && (row.fishType || row.fish_type) || '').toLowerCase();
}

export function pearlCoef(type) {
    const rule = TYPE_RULES[String(type || '').toLowerCase()];
    return rule && rule.pearl != null ? rule.pearl : 1;
}

/* База жемчуга одной рыбы до общих бонусов аквариума.
   Трофей даёт 30 всегда, остальные — от редкости, типа и стадии. */
export function fishPearlUnits(row, stage = 2) {
    const type = fishTypeOf(row);
    if (type === 'trophy_midwater') return TYPE_RULES.trophy_midwater.pearlBase;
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
export function typeMods(counts, species) {
    const eel = TYPE_RULES.eel;
    const jelly = TYPE_RULES.jelly;
    const ambush = TYPE_RULES.ambush;
    return {
        planktonFlat: TYPE_RULES.surface.planktonFlat * (counts.surface || 0),
        eelMult: 1 + Math.min(eel.planktonPct / 100 * (counts.eel || 0), eel.planktonCapPct / 100),
        jellyMult: 1 + jelly.planktonPct / 100 * (counts.jelly || 0),
        ambushMult: (counts.ambush || 0) > 0
            ? 1 + Math.min(ambush.speciesPct / 100 * (species || 0), ambush.speciesCapPct / 100)
            : 1,
        offlineBonus: Math.floor((counts.bottom || 0) / TYPE_RULES.bottom.offlinePer)
            + Math.floor((counts.drift || 0) / TYPE_RULES.drift.offlinePer)
    };
}
