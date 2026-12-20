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

    function shopStateFor(channelId) {
        const entry = state.shopState.get(String(channelId));
        return entry && typeof entry === 'object' ? entry : { until: 0, nextOpenAt: 0 };
    }

    function artifactShopUntil(channelId) {
        return Number(shopStateFor(channelId).until || 0);
    }

    function artifactShopNextOpen(channelId) {
        return Number(shopStateFor(channelId).nextOpenAt || 0);
    }

    function isArtifactShopOpen(channelId) {
        return artifactShopUntil(channelId) > Date.now();
    }

    function shopMinutesLeft(channelId) {
        return Math.max(1, Math.ceil((artifactShopUntil(channelId) - Date.now()) / 60000));
    }

    /* Время до открытия простыми словами: «2 ч 15 мин», «45 сек». */
    function formatShopCountdown(ms) {
        const totalSec = Math.max(1, Math.ceil((Number(ms) || 0) / 1000));
        if (totalSec < 60) return `${totalSec} сек`;
        const totalMin = Math.ceil(totalSec / 60);
        if (totalMin < 60) return `${totalMin} мин`;
        const totalHours = Math.floor(totalMin / 60);
        const remMin = totalMin % 60;
        if (totalHours < 24) return remMin ? `${totalHours} ч ${remMin} мин` : `${totalHours} ч`;
        const days = Math.floor(totalHours / 24);
        const remHours = totalHours % 24;
        return remHours ? `${days} д ${remHours} ч` : `${days} д`;
    }

    /* Окно магазина и ближайшее открытие считает база и отдаёт в my_shop. */
    function applyShopState(rows) {
        const next = new Map();
        for (const row of rows || []) {
            const until = row.artifact_open_until ? new Date(row.artifact_open_until).getTime() : 0;
            const nextOpen = row.artifact_next_open_at ? new Date(row.artifact_next_open_at).getTime() : 0;
            next.set(String(row.channel_id), {
                until: Number.isFinite(until) ? until : 0,
                nextOpenAt: Number.isFinite(nextOpen) ? nextOpen : 0
            });
        }
        state.shopState = next;

        const channel = currentChannel();
        state.shopWasOpen = Boolean(channel && isArtifactShopOpen(channel.id));
        state.shopMinutes = channel && state.shopWasOpen ? shopMinutesLeft(channel.id) : 0;

        renderShopNav();
        renderShopAlert();
        renderArtifactShop();
    }

    /* Витрина приходит целиком одним ответом: раскладываем предметы по страницам редкости. */
    function applyShopItems(items) {
        const grouped = new Map();
        for (const key of RARITY_PAGE_KEYS) grouped.set(String(key), []);
        for (const item of items || []) {
            const key = String(item.rarity || '');
            if (!key) continue;
            if (!grouped.has(key)) grouped.set(key, []);
            grouped.get(key).push(item);
        }
        state.shopItemsByRarity = grouped;
    }

    /* Окно магазина и весь каталог приходят из my_shop одним запросом.
       Повторный запрос — только с force: открытие вкладки берёт готовые данные. */
    async function loadShopState(options = {}) {
        const force = Boolean(options && options.force);
        if (!SUPABASE_READY || !client || state.demo || !state.session) return;
        if (!force && state.shopStateLoaded) return;
        try {
            const { data, error } = await client.rpc('my_shop', { p_rarity: null });
            if (error) throw error;
            applyShopItems(data.items);
            state.shopStateLoaded = true;
            applyShopState(data.shop_state);
            renderShop();
        } catch (error) {
            console.warn('my_shop:', error.message);
            /* Страницы остаются пустыми, а не «Загрузка…»: иначе renderShop
               снова вызовет ensureShopItems и запрос уйдёт по кругу. */
            if (!state.shopItemsByRarity.size) applyShopItems([]);
            renderShop();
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
                            loadShopState({ force: true });
                            return;
                        }

                        const id = String(row.channel_id);
                        if (!state.channels.some((channel) => channel.id === id)) return;

                        const until = payload.eventType === 'DELETE' || !row.artifact_open_until
                            ? 0
                            : new Date(row.artifact_open_until).getTime();
                        const prev = shopStateFor(id);
                        state.shopState.set(id, { ...prev, until: Number.isFinite(until) ? until : 0 });
                        handleShopStateChange(id);
                        // Ближайшее открытие по расписанию пересчитывает база.
                        loadShopState({ force: true }).catch(() => {});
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

    /* Витрина страницы редкости уже разложена из общего ответа my_shop. */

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
        const isConsumable = item.kind === 'consumable';
        const effectsBlock = isArtifact && Array.isArray(item.effects) && item.effects.length
            ? `<div class="inv-effects">${item.effects.map((effect) => `<span class="inv-effect-chip" title="${esc(artifactEffectTooltip(effect, true))}">${esc(formatArtifactEffectRange(effect))}</span>`).join('')}</div>`
            : (isConsumable
                ? (item.description ? `<div class="inv-info-block">${esc(item.description)}</div>` : '')
                : equipmentModChips(item));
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
        const nextOpenAt = channel ? artifactShopNextOpen(channel.id) : 0;
        const openWaitMs = nextOpenAt - Date.now();
        panel.classList.toggle('shop-open', open);

        if (status) {
            status.textContent = open
                ? `закрывается через ${shopMinutesLeft(channel.id)} мин`
                : (openWaitMs > 0 ? `откроется через ${formatShopCountdown(openWaitMs)}` : 'закрыт');
        }

        if (!open) {
            grid.innerHTML = openWaitMs > 0
                ? `<div class="empty-state">Магазин закрыт. Откроется через ${esc(formatShopCountdown(openWaitMs))}. Когда он откроется, пункт «Магазин» подсветится, а здесь появятся артефакты.</div>`
                : '<div class="empty-state">Магазин закрыт: расписание открытия не задано. Когда он откроется, пункт «Магазин» подсветится, а здесь появятся артефакты.</div>';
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

    /* Защита от параллельных запросов витрины. */
    let shopRequestInFlight = false;

    /* Весь каталог загружается вместе с окном магазина; force — только после покупки. */
    async function ensureShopItems(force) {
        if (shopRequestInFlight || state.demo || !SUPABASE_READY || !client || !state.session || !state.channels.length) return;
        if (!force && state.shopStateLoaded) return;

        shopRequestInFlight = true;
        try {
            await loadShopState({ force: Boolean(force) });
        } finally {
            shopRequestInFlight = false;
            renderShop();
        }
    }

    async function openShopTab(options = {}) {
        renderShop();
        await ensureShopItems(false);
        renderShop();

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
            if (data && data.code === 'shop_closed') await loadShopState({ force: true });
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
       Опрос базы убран: окно приходит по Realtime, при возврате на вкладку —
       через visibilitychange. */
    let shopTicker = null;
    let shopNextOpenFetchAt = 0;

    function startShopTicker() {
        if (shopTicker) return;

        shopTicker = setInterval(() => {
            const channel = currentChannel();
            if (!channel || state.demo || !state.channels.length) return;

            const open = isArtifactShopOpen(channel.id);
            const minutes = open ? shopMinutesLeft(channel.id) : 0;
            const nextOpenAt = artifactShopNextOpen(channel.id);

            if (open !== state.shopWasOpen) {
                handleShopStateChange(channel.id);
            } else if (open && minutes !== state.shopMinutes) {
                state.shopMinutes = minutes;
                renderShopAlert();
                renderArtifactShop();
            } else if (!open && nextOpenAt) {
                if (nextOpenAt <= Date.now()) {
                    // Время открытия наступило — перечитываем статус из базы.
                    if (Date.now() - shopNextOpenFetchAt > 5000) {
                        shopNextOpenFetchAt = Date.now();
                        loadShopState({ force: true })
                            .then(() => handleShopStateChange(channel.id))
                            .catch(() => {});
                    }
                } else {
                    renderArtifactShop();
                }
            }

        }, 1000);
    }

    function stopShopTicker() {
        if (shopTicker) {
            clearInterval(shopTicker);
            shopTicker = null;
        }
    }

    return { artifactShopUntil, artifactShopNextOpen, isArtifactShopOpen, shopMinutesLeft, formatShopCountdown, applyShopState, loadShopState, subscribeShopState, unsubscribeShopState, isAnnouncementActive, loadAnnouncements, subscribeAnnouncements, unsubscribeAnnouncements, startAnnouncementTimer, stopAnnouncementTimer, renderAnnouncements, handleShopStateChange, renderShopNav, renderShopAlert, shopItemsFor, shopKindDetails, ownedArtifactTypes, shopOwnedEquipment, shopBlockReason, renderShopCard, renderShopPages, renderShopBalance, renderShop, renderArtifactShop, applyShopItems, shopRequestInFlight, ensureShopItems, openShopTab, buyShopItem, stopShopTicker, startShopTicker };
}
