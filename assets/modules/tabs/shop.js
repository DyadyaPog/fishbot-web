// Вкладка «Магазин»: разметка, действия и обработчики.
// Модуль без сборки: получает общий app из core и возвращает свои функции.

export function createShopTab(app) {
    const { SUPABASE_READY, client, shortError, RARITY, RARITY_EFFECT_ICONS, ARTIFACT_TYPES, RARITY_LABELS, state, RARITY_PAGE_KEYS, SHOP_KIND_DETAILS, DEMO_SHOP, el, esc, plural, currentChannel, currentInventory, toast, formatMoney, formatDateTime, formatTimeLeft } = app;
    const renderProfile = (...args) => app.renderProfile(...args);
    const renderLoadout = (...args) => app.renderLoadout(...args);
    const formatArtifactEffectRange = (...args) => app.formatArtifactEffectRange(...args);
    const artifactEffectTooltip = (...args) => app.artifactEffectTooltip(...args);
    const equipmentModChips = (...args) => app.equipmentModChips(...args);
    const renderInventory = (...args) => app.renderInventory(...args);
    const renderArtifacts = (...args) => app.renderArtifacts(...args);
    const reloadInventory = (...args) => app.reloadInventory(...args);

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

    /* Метка «уже есть» для снаряжения из инвентаря текущего канала.
       id в инвентаре бывает с суффиксом экземпляра (_1), а в витрине — базовый. */
    function shopOwnedEquipment(item) {
        if (!item || item.kind === 'artifact') return '';
        const shopId = String(item.id || '');
        if (!shopId) return '';
        let quantity = 0;
        let equipped = false;
        for (const owned of currentInventory()) {
            const ownedId = String(owned.item_id || owned.id || '');
            if (ownedId !== shopId && ownedId.replace(/_\d+$/, '') !== shopId) continue;
            quantity += Math.max(0, Number(owned.quantity) || 0);
            if (owned.is_equipped) equipped = true;
        }
        if (!quantity) return '';
        const parts = ['✓ Уже есть'];
        if (equipped) parts.push('надето');
        if (quantity > 1) parts.push(`×${quantity}`);
        return parts.join(' · ');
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
        const ownedLabel = shopOwnedEquipment(item);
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
                    ${ownedLabel ? `<div class="shop-owned">${esc(ownedLabel)}</div>` : ''}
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

        const ownedLabel = shopOwnedEquipment(item);
        const ownedNote = ownedLabel ? ' Этот предмет уже есть в инвентаре.' : '';
        if (!window.confirm(`Купить «${item.name}» за ${formatMoney(item.price)}?${ownedNote}`)) return;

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


    return { artifactShopUntil, isArtifactShopOpen, shopMinutesLeft, applyShopState, loadShopState, subscribeShopState, unsubscribeShopState, isAnnouncementActive, loadAnnouncements, subscribeAnnouncements, unsubscribeAnnouncements, startAnnouncementTimer, stopAnnouncementTimer, renderAnnouncements, handleShopStateChange, renderShopNav, renderShopAlert, shopItemsFor, shopKindDetails, ownedArtifactTypes, shopOwnedEquipment, shopBlockReason, renderShopCard, renderShopPages, renderShopBalance, renderShop, renderArtifactShop, loadShopItems, shopRequestInFlight, ensureShopItems, openShopTab, buyShopItem, shopTicker, shopPollAt, startShopTicker };
}
