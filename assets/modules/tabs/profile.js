// Вкладка «Профиль»: разметка, действия и обработчики.
// Модуль без сборки: получает общий app из core и возвращает свои функции.

export function createProfileTab(app) {
    const { MAX_CATCHES, RARITY, state, el, esc, currentChannel } = app;
    const renderShopBalance = (...args) => app.renderShopBalance(...args);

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


    return { catchHeightFrame, scheduleCatchesMinHeight, updateCatchesMinHeight, renderProfile };
}
