// Вкладка «Аквариум»: разметка, действия и обработчики.
// Модуль без сборки: получает общий app из core и возвращает свои функции.

export function createAquariumTab(app) {
    const { SUPABASE_READY, client, AQUARIUM_LIMIT_DEFAULT, RARITY, RARITY_LABELS, DEMO_FISH, state, el, esc, currentChannel, itemMeta, toast, relativeTime, formatDateTime, formatTimeLeft, loadChannel, fishImageUrl, initAquariumImages, loadAquariumBg, renderAll } = app;

    function demoAquariumRows(channelIndex) {
        const now = Date.now();
        const base = (DEMO_FISH || []).map((fish, index) => ({
            id: `demo-aquarium-${channelIndex}-${index}`,
            itemId: fish.id,
            fishType: null,
            name: fish.name,
            rarity: fish.rarity,
            weight: 350 + index * 680,
            caughtAt: new Date(now - (index + 1) * 37 * 60000).toISOString(),
            addedAt: index === 0 ? new Date(now).toISOString() : null,
            locked: index === 0
        }));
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
            fishType: null,
            name: 'Окунь',
            rarity: 'common',
            weight: 100,
            minWeight: 100,
            maxWeight: 1000,
            caughtAt: new Date(now - 3 * 60000).toISOString(),
            addedAt: null,
            locked: false
        });
        base.push({
            id: `demo-aquarium-${channelIndex}-weight-max`,
            itemId: 'perch',
            fishType: null,
            name: 'Окунь',
            rarity: 'common',
            weight: 1000,
            minWeight: 100,
            maxWeight: 1000,
            caughtAt: new Date(now - 4 * 60000).toISOString(),
            addedAt: null,
            locked: false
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
        const lockedUntil = source === 'aquarium' && row.locked && row.addedAt
            ? new Date(new Date(row.addedAt).getTime() + 12 * 60 * 60 * 1000)
            : null;
        const lockInfo = lockedUntil
            ? `🔒 до ${formatDateTime(lockedUntil.toISOString())} (осталось ${formatTimeLeft(lockedUntil.toISOString())})`
            : '';
        const meta = [weight, when, lockInfo].filter(Boolean).join(' · ');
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


    return { demoAquariumRows, aquariumBagFish, aquariumRowHtml, renderAquarium, bindAquarium, addAquariumFish, removeAquariumFish };
}
