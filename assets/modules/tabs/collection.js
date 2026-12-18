// Вкладки «Коллекция рыб» и «Коллекция сокровищ»: карточки по редкостям, звёзды за уловы.
// Модуль без сборки: получает общий app из core и возвращает свои функции.

/* Русские подписи типов — общий список с аквариумом. */
const MODULE_VERSION = new URL(import.meta.url).search;
const { FISH_TYPE_LABELS, typeEffectLabel } = await import(`../aquarium-types.js${MODULE_VERSION}`);

/* Звёзды вида: сколько раз предмет поймали. */
const STAR_THRESHOLDS = [1, 5, 15, 40, 100];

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

/* Поля карточки: демо-предмет и строка my_collection несут одни и те же поля. */
function itemFields(item) {
    return {
        minWeight: Number(item.minWeight) || 0,
        maxWeight: Number(item.maxWeight) || 0,
        minPrice: Number(item.minPrice) || 0,
        maxPrice: Number(item.maxPrice) || 0,
        fishType: String(item.fishType || '')
    };
}

export function createCollectionTab(app) {
    const { RARITY, RARITY_LABELS, DEMO_FISH, DEMO_TREASURES, state, el, esc, currentChannel, RARITY_ORDER, ensureImageCacheVersion, fishImageUrl, treasureImageUrl, initCollectionImages } = app;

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

    /* Статы карточки: цена, вес, тип. У сокровищ есть только цена. */
    function detailsHtml(item) {
        const fields = itemFields(item);
        const rows = [];

        const low = fields.minPrice || fields.maxPrice;
        const high = fields.maxPrice || fields.minPrice;
        if (low > 0 && high > 0) {
            const price = low === high
                ? `${formatMoney(low)} 💰`
                : `${formatMoney(low)}–${formatMoney(high)} 💰`;
            rows.push(detailRow('Цена', esc(price)));
        }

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

    /* Раскрыть все свёрнутые родительские блоки карточки. */
    function expandCollectionAncestors(card, framesSelector) {
        let node = card;
        while (node && node !== document.body) {
            if (node.hasAttribute && node.hasAttribute('data-collection-body') && node.hidden) {
                node.hidden = false;
                const button = document.querySelector(`${framesSelector} [data-collection-toggle="${CSS.escape(node.dataset.collectionBody)}"]`);
                if (button) {
                    button.setAttribute('aria-expanded', 'true');
                    button.classList.remove('collapsed');
                }
            }
            node = node.parentElement;
        }
    }

    /* Сворачивание блоков: заголовок-кнопка меняет только свой блок. */
    function bindCollectionToggles(frames) {
        if (!frames || frames.dataset.togglesBound === '1') return;
        frames.dataset.togglesBound = '1';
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

    /* Общая отрисовка коллекции: рыба и сокровища отличаются только данными. */
    function renderFrames(options) {
        ensureImageCacheVersion().catch(() => {});
        const framesContainer = el(options.framesId);
        const progress = el(options.progressId);
        if (!framesContainer) return;

        const channel = currentChannel();
        if (!channel) return;
        if (!state.demo && channel.loadError) {
            if (progress) progress.textContent = '—';
            framesContainer.innerHTML = '<div class="empty-state">Не удалось загрузить коллекцию. Обновите страницу.</div>';
            return;
        }
        const caught = channel[options.caughtField];
        const details = channel[options.detailsField];

        /* В демо все виды известны. В кабинете — только пойманные: закрытые
           виды приходят числом, без имён, редкости и картинок. */
        let list = [];
        let total = 0;
        if (state.demo) {
            list = options.demo || [];
            total = list.length;
        } else {
            list = [...details.values()];
            total = Math.max(0, Number(options.totalOf(channel)) || list.length);
        }

        // Группировка по редкости.
        const groups = new Map();
        RARITY_ORDER.forEach((r) => groups.set(r, []));
        list.forEach((entry) => {
            const r = String(entry.rarity || 'common').toLowerCase();
            if (!groups.has(r)) groups.set(r, []);
            groups.get(r).push(entry);
        });

        const caughtCount = list.filter((entry) => caught.has(String(entry.id))).length;
        if (progress) progress.textContent = `${caughtCount} / ${total} ${options.progressLabel}`;

        const lockedCard = (color) => `
            <div class="collection-card locked" style="--rarity-color:${color}; border-left-color:${color}">
                <div class="collection-img-wrap silhouette">
                    <span class="collection-q">????</span>
                </div>
                <div class="collection-name">????</div>
            </div>
        `;

        const rarityTotals = channel[options.rarityTotalsField];
        const framesHtml = RARITY_ORDER
            .filter((r) => (groups.get(r) || []).length > 0 || (rarityTotals.get(r) || 0) > 0)
            .map((rarityKey) => {
                const items = groups.get(rarityKey) || [];
                const rarityTotal = Math.max(items.length, Number(rarityTotals.get(rarityKey)) || 0);
                const rarityCaught = items.filter((entry) => caught.has(String(entry.id))).length;
                const rarityInfo = RARITY[rarityKey] || RARITY.common;
                const label = RARITY_LABELS[rarityKey] || rarityKey;
                const caughtCards = items.map((entry) => {
                    const count = Math.max(0, Number(caught.get(String(entry.id))) || 0);
                    const isCaught = count > 0;
                    if (isCaught) {
                        const url = options.imageUrl(entry);
                        const description = entry.description || '';
                        const desc = description
                            ? `<div class="collection-desc"><div class="item-meta">${esc(description)}</div></div>`
                            : '';
                        return `
                            <div class="collection-card caught" data-item-id="${esc(String(entry.id ?? ''))}" data-fish-id="${esc(String(entry.id ?? ''))}" data-fish-name="${esc(String(entry.name || ''))}" data-fish-rarity="${esc(String(entry.rarity || ''))}" style="--rarity-color:${rarityInfo.color}; border-left-color:${rarityInfo.color}">
                                <div class="collection-img-wrap">
                                    <img class="collection-img" data-src="${esc(url)}" alt="" loading="lazy" />
                                </div>
                                <div class="collection-card-head">
                                    <div class="collection-name">${esc(entry.name || 'Название недоступно')}</div>
                                    ${starsHtml(count)}
                                </div>
                                ${detailsHtml(entry)}
                                ${desc}
                            </div>
                        `;
                    }
                    return lockedCard(rarityInfo.color);
                }).join('');
                /* Не пойманные виды этой редкости — среди пойманных, с вопросиками. */
                const uncaughtHere = Math.max(0, rarityTotal - items.length);
                const lockedCards = Array.from({ length: uncaughtHere }, () => lockedCard(rarityInfo.color)).join('');
                const cards = caughtCards + lockedCards;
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

        framesContainer.innerHTML = framesHtml || '<div class="empty-state">Коллекция пуста</div>';
        bindCollectionToggles(framesContainer);
        initCollectionImages();
    }

    function renderCollection() {
        renderFrames({
            framesId: 'collection-frames',
            progressId: 'collection-progress',
            caughtField: 'caughtFish',
            detailsField: 'fishDetails',
            rarityTotalsField: 'fishRarityTotals',
            totalOf: (channel) => Number(channel.fishTotal) || 0,
            demo: DEMO_FISH,
            imageUrl: fishImageUrl,
            progressLabel: 'поймано'
        });
    }

    function renderTreasures() {
        renderFrames({
            framesId: 'treasure-frames',
            progressId: 'treasure-progress',
            caughtField: 'caughtTreasure',
            detailsField: 'treasureDetails',
            rarityTotalsField: 'treasureRarityTotals',
            totalOf: (channel) => Number(channel.treasureTotal) || 0,
            demo: DEMO_TREASURES,
            imageUrl: treasureImageUrl,
            progressLabel: 'собрано'
        });
    }

    /* Переход из инвентаря: прокручиваем к карточке и мигаем ею.
       Ищем по id вида, затем по имени — в демо id инвентаря и коллекции
       могут не совпадать. Возвращает false, если карточки в коллекции нет. */
    function focusCard(framesSelector, itemId, itemName, itemRarity) {
        const cards = Array.from(document.querySelectorAll(`${framesSelector} .collection-card.caught`));
        const id = String(itemId || '');
        const name = String(itemName || '').toLowerCase();
        const rarity = String(itemRarity || '').toLowerCase();
        const card = cards.find((entry) => id && (entry.dataset.itemId === id || entry.dataset.fishId === id))
            || cards.find((entry) => name && String(entry.dataset.fishName || '').toLowerCase() === name)
            /* Демо: id инвентаря и коллекции разные — ищем по редкости. */
            || cards.find((entry) => rarity && String(entry.dataset.fishRarity || '').toLowerCase() === rarity);
        if (!card) return false;

        /* Карточка в свёрнутом блоке скрыта: сначала раскрываем блоки. */
        expandCollectionAncestors(card, framesSelector);
        card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        card.classList.remove('fish-flash');
        /* Перезапуск анимации, если по этой же карточке нажали снова. */
        void card.offsetWidth;
        card.classList.add('fish-flash');
        setTimeout(() => card.classList.remove('fish-flash'), 2400);
        return true;
    }

    function focusFish(fishId, fishName, fishRarity) {
        return focusCard('#collection-frames', fishId, fishName, fishRarity);
    }

    function focusTreasure(itemId, itemName, itemRarity) {
        return focusCard('#treasure-frames', itemId, itemName, itemRarity);
    }

    return { renderCollection, renderTreasures, focusFish, focusTreasure };
}
