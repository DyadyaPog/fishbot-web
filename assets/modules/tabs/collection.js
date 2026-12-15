// Вкладка «Коллекция»: разметка, действия и обработчики.
// Модуль без сборки: получает общий app из core и возвращает свои функции.

/* Русские подписи типов — общий список с аквариумом. */
const MODULE_VERSION = new URL(import.meta.url).search;
const { FISH_TYPE_LABELS, typeEffectLabel } = await import(`../aquarium-types.js${MODULE_VERSION}`);

/* Звёзды вида: сколько раз рыбу поймали. */
const STAR_THRESHOLDS = [1, 5, 15, 40, 100];

function positiveNumber(...values) {
    for (const value of values) {
        const number = Number(value);
        if (Number.isFinite(number) && number > 0) return number;
    }
    return 0;
}

function formatWeight(grams) {
    const value = Number(grams) || 0;
    if (value <= 0) return '';
    if (value < 1000) return `${Math.round(value)} г`;
    const kg = value / 1000;
    const rounded = kg >= 100 ? Math.round(kg) : Math.round(kg * 10) / 10;
    return `${rounded.toLocaleString('ru-RU')} кг`;
}

function formatMoney(value) {
    return Number(value || 0).toLocaleString('ru-RU');
}

function catchStars(count) {
    let stars = 0;
    STAR_THRESHOLDS.forEach((need, index) => {
        if (count >= need) stars = index + 1;
    });
    return stars;
}

/* Поля карточки: демо-рыба несёт их сама, настоящая — из my_caught_fish_stats. */
function fishFields(fish) {
    return {
        minWeight: positiveNumber(fish.minWeight, fish.min_weight),
        maxWeight: positiveNumber(fish.maxWeight, fish.max_weight),
        minPrice: positiveNumber(fish.minPrice, fish.min_price),
        maxPrice: positiveNumber(fish.maxPrice, fish.max_price),
        price: positiveNumber(fish.price),
        fishType: String(fish.fishType || fish.fish_type || '')
    };
}

export function createCollectionTab(app) {
    const { RARITY, RARITY_LABELS, DEMO_FISH, state, el, esc, currentChannel, RARITY_ORDER, ensureImageCacheVersion, fishImageUrl, initCollectionImages } = app;

    /* Счётчики уловов: карта id → число уловов. */
    function caughtCountsOf(channel) {
        return channel && channel.caughtFish instanceof Map ? channel.caughtFish : new Map();
    }

    /* Вес, цена и тип — только для пойманных видов, из ответа RPC. */
    function caughtDetailsOf(channel) {
        return channel && channel.fishDetails instanceof Map ? channel.fishDetails : new Map();
    }

    /* Строка под названием: звёзды и число уловов. */
    function starsHtml(count) {
        const stars = catchStars(count);
        return `
            <div class="collection-stars-row" title="Поймано: ${count}. Звёзд: ${stars} из 5" aria-label="Поймано: ${count}, звёзд: ${stars} из 5">
                <div class="collection-stars">
                    <span class="collection-stars-on">${'★'.repeat(stars)}</span><span class="collection-stars-off">${'☆'.repeat(5 - stars)}</span>
                </div>
                <div class="collection-count"><strong>${count}</strong> поймано</div>
            </div>
        `;
    }

    /* hint: всплывающая подсказка на строке — так же, как в аквариуме. */
    function detailRow(label, value, hint) {
        if (!value) return '';
        const hintAttr = hint ? ` title="${esc(hint)}"` : '';
        return `
            <div class="collection-detail${hint ? ' has-hint' : ''}"${hintAttr}>
                <span class="collection-detail-label">${label}</span>
                <span class="collection-detail-value">${value}</span>
            </div>
        `;
    }

    /* Статы карточки: цена, вес, тип. */
    function detailsHtml(fish) {
        const fields = fishFields(fish);
        const rows = [];

        /* В демо есть диапазон, из базы приходит одна каталожная цена. */
        let price = '';
        if (fields.minPrice > 0 && fields.maxPrice > 0) {
            price = fields.minPrice === fields.maxPrice
                ? `${formatMoney(fields.minPrice)} 💰`
                : `${formatMoney(fields.minPrice)}–${formatMoney(fields.maxPrice)} 💰`;
        } else if (fields.maxPrice > 0) {
            price = `${formatMoney(fields.maxPrice)} 💰`;
        } else if (fields.price > 0) {
            price = `${formatMoney(fields.price)} 💰`;
        }
        if (price) rows.push(detailRow('Цена', esc(price)));

        const minWeight = formatWeight(fields.minWeight);
        const maxWeight = formatWeight(fields.maxWeight);
        if (maxWeight) {
            const range = minWeight && minWeight !== maxWeight
                ? `${minWeight} – ${maxWeight}`
                : maxWeight;
            rows.push(detailRow('Вес', esc(range)));
        }

        if (fields.fishType) {
            const label = FISH_TYPE_LABELS[fields.fishType] || fields.fishType;
            const effect = typeEffectLabel(fields.fishType);
            /* Подсказка: только числа бонусов, без лишнего текста. */
            rows.push(detailRow('Тип', esc(label), effect));
        }

        return rows.length ? `<div class="collection-details">${rows.join('')}</div>` : '';
    }

    /* Закрытые виды: API отдаёт только число по редкостям. */
    function lockedGroupsHtml(channel, groups, lockedCount) {
        if (lockedCount <= 0) return '';

        const totals = channel && channel.fishRarityTotals instanceof Map
            ? channel.fishRarityTotals
            : null;
        const ordered = [];
        let remaining = lockedCount;

        if (totals && totals.size) {
            RARITY_ORDER.forEach((rarityKey) => {
                if (remaining <= 0 || !totals.has(rarityKey)) return;
                const total = Math.max(0, Number(totals.get(rarityKey)) || 0);
                const caughtHere = (groups.get(rarityKey) || []).length;
                const uncaught = Math.min(remaining, Math.max(0, total - caughtHere));
                if (uncaught > 0) {
                    ordered.push({ rarityKey, count: uncaught });
                    remaining -= uncaught;
                }
            });
        }

        /* Редкость без счётчика или неизвестная: показываем остаток без подписи. */
        if (remaining > 0) ordered.push({ rarityKey: null, count: remaining });

        return ordered.map(({ rarityKey, count }) => {
            const info = rarityKey ? (RARITY[rarityKey] || RARITY.common) : null;
            const label = rarityKey ? (RARITY_LABELS[rarityKey] || rarityKey) : 'Другие';
            const color = info ? info.color : 'var(--text-dim)';
            const cards = Array.from({ length: count }, () => `
                <div class="collection-card locked" style="--rarity-color:${color}; border-left-color:${color}">
                    <div class="collection-img-wrap silhouette">
                        <span class="collection-q">????</span>
                    </div>
                    <div class="collection-name">????</div>
                </div>
            `).join('');

            return `
                <div class="collection-locked-group">
                    <button type="button" class="collection-locked-head collection-toggle" data-collection-toggle="locked-${esc(rarityKey || 'other')}" aria-expanded="true" title="Свернуть / развернуть">
                        <span class="collection-locked-title-block">
                            <span class="collection-locked-title" style="color:${color}">${esc(label)}</span>
                            <span class="collection-toggle-arrow" aria-hidden="true">▾</span>
                        </span>
                        <span class="collection-frame-count">${count}</span>
                    </button>
                    <div class="collection-grid" data-collection-body="locked-${esc(rarityKey || 'other')}">${cards}</div>
                </div>
            `;
        }).join('');
    }

    let collectionTogglesBound = false;

    /* Раскрыть все свёрнутые родительские блоки карточки. */
    function expandCollectionAncestors(card) {
        let node = card;
        while (node && node !== document.body) {
            if (node.hasAttribute && node.hasAttribute('data-collection-body') && node.hidden) {
                node.hidden = false;
                const button = document.querySelector(`#collection-frames [data-collection-toggle="${CSS.escape(node.dataset.collectionBody)}"]`);
                if (button) {
                    button.setAttribute('aria-expanded', 'true');
                    button.classList.remove('collapsed');
                }
            }
            node = node.parentElement;
        }
    }

    /* Сворачивание блоков: заголовок-кнопка меняет только свой блок. */
    function bindCollectionToggles() {
        if (collectionTogglesBound) return;
        collectionTogglesBound = true;
        const frames = el('collection-frames');
        if (!frames) return;
        frames.addEventListener('click', (event) => {
            const button = event.target.closest('[data-collection-toggle]');
            if (!button) return;
            const key = button.dataset.collectionToggle;
            const body = frames.querySelector(`[data-collection-body="${CSS.escape(key)}"]`);
            if (!body) return;
            const hidden = body.hidden;
            body.hidden = !hidden;
            button.setAttribute('aria-expanded', String(hidden));
            button.classList.toggle('collapsed', hidden);
        });
    }

    function renderCollection() {
        ensureImageCacheVersion().catch(() => {});
        const framesContainer = el('collection-frames');
        const progress = el('collection-progress');
        if (!framesContainer) return;

        const channel = currentChannel();
        const caught = caughtCountsOf(channel);
        const details = caughtDetailsOf(channel);

        /* Без списка пойманных видов нельзя показать коллекцию: иначе имена
           рыб пришлось бы заменить их id или показать все виды закрытыми. */
        if (!state.demo && channel && channel.fishStatsError) {
            if (progress) progress.textContent = '—';
            framesContainer.innerHTML = '<div class="empty-state">Не удалось загрузить коллекцию. Обновите страницу.</div>';
            return;
        }

        /* В демо все виды известны. В кабинете — только пойманные: закрытые
           виды приходят числом, без имён, редкости и картинок. */
        let fishList = [];
        let total = 0;
        let lockedCount = 0;
        if (state.demo) {
            fishList = DEMO_FISH || [];
            total = fishList.length;
        } else {
            fishList = [...details.values()];
            total = Math.max(0, Number(channel && channel.fishTotal) || fishList.length);
            lockedCount = Math.max(0, total - fishList.length);
        }

        // Группировка по редкости.
        const groups = new Map();
        RARITY_ORDER.forEach((r) => groups.set(r, []));
        fishList.forEach((fish) => {
            const r = String(fish.rarity || 'common').toLowerCase();
            if (!groups.has(r)) groups.set(r, []);
            groups.get(r).push(fish);
        });

        const caughtCount = state.demo
            ? fishList.filter((f) => caught.has(String(f.id))).length
            : fishList.length;
        const totalKnown = state.demo || !(channel && channel.fishTotalError);
        if (progress) {
            progress.textContent = totalKnown
                ? `${caughtCount} / ${total} поймано`
                : `${caughtCount} поймано`;
        }

        const rarityTotals = channel && channel.fishRarityTotals instanceof Map
            ? channel.fishRarityTotals
            : new Map();
        const framesHtml = RARITY_ORDER
            .filter((r) => (groups.get(r) || []).length > 0 || (rarityTotals.get(r) || 0) > 0)
            .map((rarityKey) => {
                const items = groups.get(rarityKey) || [];
                const rarityTotal = Math.max(items.length, Number(rarityTotals.get(rarityKey)) || 0);
                const rarityCaught = state.demo
                    ? items.filter((f) => caught.has(String(f.id))).length
                    : items.length;
                const rarityInfo = RARITY[rarityKey] || RARITY.common;
                const label = RARITY_LABELS[rarityKey] || rarityKey;
                const cards = items.map((fish) => {
                    const count = Math.max(0, Number(caught.get(String(fish.id))) || 0);
                    const isCaught = count > 0;
                    if (isCaught) {
                        const url = fishImageUrl(fish);
                        const description = fish.description || '';
                        const desc = description
                            ? `<div class="collection-desc"><div class="item-meta">${esc(description)}</div></div>`
                            : '';
                        return `
                            <div class="collection-card caught" data-fish-id="${esc(String(fish.id ?? ''))}" data-fish-name="${esc(String(fish.name || ''))}" data-fish-rarity="${esc(String(fish.rarity || ''))}" style="--rarity-color:${rarityInfo.color}; border-left-color:${rarityInfo.color}">
                                <div class="collection-img-wrap">
                                    <img class="collection-img" data-src="${esc(url)}" alt="" loading="lazy" />
                                </div>
                                <div class="collection-card-head">
                                    <div class="collection-name">${esc(fish.name || 'Название недоступно')}</div>
                                    ${starsHtml(count)}
                                </div>
                                ${detailsHtml(fish)}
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
                        <button type="button" class="collection-frame-header collection-toggle" data-collection-toggle="rarity-${esc(rarityKey)}" aria-expanded="true" title="Свернуть / развернуть">
                            <span class="collection-frame-title-wrap">
                                <span class="collection-frame-title" style="color:${rarityInfo.color}">${esc(label)}</span>
                                <span class="collection-toggle-arrow" aria-hidden="true">▾</span>
                            </span>
                            <span class="collection-frame-count">${rarityCaught} / ${rarityTotal}</span>
                        </button>
                        <div class="collection-grid" data-collection-body="rarity-${esc(rarityKey)}">${cards}</div>
                    </div>
                `;
            }).join('');

        /* Закрытые виды: карточки без имён и картинок, но по редкостям. */
        const lockedGroups = lockedGroupsHtml(channel, groups, lockedCount);
        const lockedHtml = lockedGroups
            ? `
                <div class="collection-frame">
                    <button type="button" class="collection-frame-header collection-toggle" data-collection-toggle="uncaught" aria-expanded="true" title="Свернуть / развернуть">
                        <span class="collection-frame-title-wrap">
                            <span class="collection-frame-title">Не поймано</span>
                            <span class="collection-toggle-arrow" aria-hidden="true">▾</span>
                        </span>
                        <span class="collection-frame-count">${lockedCount}</span>
                    </button>
                    <div data-collection-body="uncaught">${lockedGroups}</div>
                </div>
            `
            : '';

        framesContainer.innerHTML = framesHtml + lockedHtml || '<div class="empty-state">Коллекция пуста</div>';
        bindCollectionToggles();
        initCollectionImages();
    }


    /* Переход из инвентаря: прокручиваем к карточке рыбы и мигаем ею.
       Ищем по id вида, затем по имени — в демо id инвентаря и коллекции
       не совпадают. Возвращает false, если рыбы в коллекции нет. */
    function focusFish(fishId, fishName, fishRarity) {
        const cards = Array.from(document.querySelectorAll('#collection-frames .collection-card.caught'));
        const id = String(fishId || '');
        const name = String(fishName || '').toLowerCase();
        const rarity = String(fishRarity || '').toLowerCase();
        const card = cards.find((entry) => id && entry.dataset.fishId === id)
            || cards.find((entry) => name && String(entry.dataset.fishName || '').toLowerCase() === name)
            /* Демо: id инвентаря и коллекции разные — ищем по редкости. */
            || cards.find((entry) => rarity && String(entry.dataset.fishRarity || '').toLowerCase() === rarity);
        if (!card) return false;

        /* Карточка в свёрнутом блоке скрыта: сначала раскрываем блоки. */
        expandCollectionAncestors(card);
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        card.classList.remove('fish-flash');
        /* Перезапуск анимации, если по этой же карточке нажали снова. */
        void card.offsetWidth;
        card.classList.add('fish-flash');
        setTimeout(() => card.classList.remove('fish-flash'), 2400);
        return true;
    }

    return { renderCollection, focusFish };
}
