// Вкладка «Коллекция»: разметка, действия и обработчики.
// Модуль без сборки: получает общий app из core и возвращает свои функции.

export function createCollectionTab(app) {
    const { RARITY, RARITY_LABELS, DEMO_FISH, state, el, esc, currentChannel, RARITY_ORDER, ensureImageCacheVersion, fishImageUrl, initCollectionImages } = app;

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


    return { renderCollection };
}
