// Вкладка «Инвентарь, артефакты и экипировка»: разметка, действия и обработчики.
// Модуль без сборки: получает общий app из core и возвращает свои функции.

export function createInventoryTab(app) {
    const { SUPABASE_READY, client, shortError, inventoryLimitForLevel, RARITY, RARITY_EFFECT_ICONS, ARTIFACT_TYPES, LOOT_LABELS, RARITY_LABELS, ITEM_TYPES, state, el, esc, plural, currentChannel, currentInventory, toast, formatMoney, loadInventory, fishImageUrl, initInventoryImages } = app;
    const renderProfile = (...args) => app.renderProfile(...args);

    /* Активные баффы расходников. Данные — player_buffs, время считаем
       по ends_at в браузере; активирует баффы только бот в чате. */
    function buffRemaining(endsAt) {
        const end = endsAt ? new Date(endsAt).getTime() : 0;
        const left = Math.max(0, Math.ceil((end - Date.now()) / 1000));
        if (left >= 60) {
            const minutes = Math.floor(left / 60);
            const seconds = left % 60;
            return seconds ? `${minutes} мин ${seconds} с` : `${minutes} мин`;
        }
        return `${left} с`;
    }

    function renderBuffs() {
        const host = el('buffs-panel');
        if (!host) return;

        const channel = currentChannel();
        const buffs = (channel && Array.isArray(channel.buffs) ? channel.buffs : [])
            .filter((buff) => buff && new Date(buff.ends_at).getTime() > Date.now());

        const header = `
            <div class="panel-header">
                <div class="panel-title-group">
                    <div class="panel-title"><span class="panel-icon">⏳</span> Активные баффы</div>
                    <span class="chances-caption">кнопка «Использовать» в инвентаре или !использовать</span>
                </div>
            </div>
        `;

        if (!buffs.length) {
            host.innerHTML = `
                <div class="dashboard-panel">
                    ${header}
                    <div class="chances-body">
                        <div class="empty-state">Активных баффов нет</div>
                    </div>
                </div>
            `;
            return;
        }

        const rows = buffs.map((buff) => {
            const effects = Array.isArray(buff.effects) ? buff.effects : [];
            const chips = effects
                .map((effect) => `<span class="inv-effect-chip">${esc(formatArtifactEffect(effect))}</span>`)
                .join('');
            return `
                <div class="buff-row">
                    <span class="buff-name">${esc(buff.buff_name || buff.item_id || '')}</span>
                    <span class="buff-effects">${chips}</span>
                    <span class="buff-remaining">${esc(buffRemaining(buff.ends_at))}</span>
                </div>
            `;
        }).join('');

        host.innerHTML = `
            <div class="dashboard-panel">
                ${header}
                <div class="chances-body">${rows}</div>
            </div>
        `;
    }

    /* Остатки обновляем, только пока вкладка видима. */
    setInterval(() => {
        if (!document.hidden) renderBuffs();
    }, 30000);

    function renderLoadout() {
        const slots = ['ROD', 'LINE', 'HOOK', 'BAIT'];
        const inventory = currentInventory();

        const loadoutGrid = el('loadout-grid');
        if (loadoutGrid) {
            const equipmentItems = inventory.filter((item) => ITEM_TYPES[item.item_type] && ITEM_TYPES[item.item_type].equippable);
            loadoutGrid.innerHTML = equipmentItems.map(renderItemCard).join('');
        }

        renderBuffs();
        renderChances();

        el('slot-grid').innerHTML = slots.map((type) => {
            const meta = ITEM_TYPES[type];
            const item = inventory.find((entry) => entry.item_type === type && entry.is_equipped);
            const rarity = item ? (RARITY[item.rarity] || RARITY.empty) : null;

            if (!item) {
                return `
                    <div class="slot-card">
                        <div class="slot-type">${meta.icon} ${meta.label}</div>
                        <div class="slot-name">Пусто</div>
                    </div>
                `;
            }

            return `
                <div class="slot-card filled">
                    <div class="slot-type">${meta.icon} ${meta.label}</div>
                    <div class="slot-name">${esc(item.name)}</div>
                    <div class="slot-rarity" style="color:${rarity.color}">${esc(RARITY_LABELS[item.rarity] || item.rarity)}</div>
                </div>
            `;
        }).join('');
    }

    /* Шансы улова. Проценты приходят из player_chances: их считает бот
       (!шансы) с учётом экипировки, артефактов и ручных настроек канала,
       поэтому кабинет ничего не пересчитывает и не расходится с чатом. */
    function chancePercent(value) {
        const number = parseFloat(String(value == null ? '' : value).replace(/%/g, '').replace(/,/g, '.'));
        return Number.isFinite(number) ? number : 0;
    }

    function chanceRow(label, icon, color, value) {
        const percent = chancePercent(value);
        const width = Math.max(0, Math.min(100, percent));
        return `
            <div class="chance-row">
                <span class="chance-name"><span class="chance-icon">${icon}</span>${esc(label)}</span>
                <span class="chance-bar"><span class="chance-fill" style="width:${width.toFixed(2)}%;background:${color}"></span></span>
                <span class="chance-value">${percent.toFixed(2)}%</span>
            </div>
        `;
    }

    function renderChances() {
        const host = el('chances-panel');
        if (!host) return;

        const channel = currentChannel();
        const chances = channel && channel.chances;
        const types = chances && chances.types;
        const rarities = chances && chances.rarities_if_fish;

        const canRefresh = SUPABASE_READY && !state.demo && channel;
        const refreshButton = canRefresh
            ? `<button class="chances-refresh" data-action="refresh-chances" data-channel="${esc(channel.id)}" title="Попросить бота пересчитать шансы">↻ Обновить</button>`
            : '';
        const header = (caption) => `
            <div class="panel-header">
                <div class="panel-title-group">
                    <div class="panel-title"><span class="panel-icon">🎯</span> Шансы улова</div>
                    <span class="chances-caption">${esc(caption)}</span>
                </div>
                ${refreshButton}
            </div>
        `;

        if (!types || Object.keys(types).length === 0) {
            host.innerHTML = `
                <div class="dashboard-panel">
                    ${header('считает бот')}
                    <div class="chances-body">
                        <div class="empty-state">Шансы появятся после команды !шансы или первого заброса в чате</div>
                    </div>
                </div>
            `;
            return;
        }

        const typeRows = Object.keys(LOOT_LABELS)
            .filter((key) => types[key] !== undefined)
            .map((key) => {
                const info = LOOT_LABELS[key];
                return chanceRow(info.label, info.icon, info.color, types[key]);
            })
            .join('');

        const rarityRows = Object.keys(RARITY_LABELS)
            .filter((key) => !RARITY[key]?.hidden && rarities && rarities[key] !== undefined)
            .map((key) => {
                const info = RARITY[key] || RARITY.empty;
                return chanceRow(RARITY_LABELS[key], info.icon, info.color, rarities[key]);
            })
            .join('');

        host.innerHTML = `
            <div class="dashboard-panel">
                ${header('с учётом экипировки и артефактов')}
                <div class="chances-body">
                    <div class="chances-group">
                        <div class="chances-group-title">Тип улова</div>
                        ${typeRows}
                    </div>
                    <div class="chances-group">
                        <div class="chances-group-title">Редкость рыб и сокровищ</div>
                        ${rarityRows}
                    </div>
                </div>
            </div>
        `;
    }

    let chancesRefreshPending = false;
    let chancesRefreshTimer = null;

    function finishChancesRefresh() {
        chancesRefreshPending = false;
        if (chancesRefreshTimer) {
            clearTimeout(chancesRefreshTimer);
            chancesRefreshTimer = null;
        }
        const button = document.querySelector('[data-action="refresh-chances"]');
        if (button) button.disabled = false;
    }

    async function requestChancesRefresh(channelId) {
        if (!SUPABASE_READY || !client || state.demo || !channelId) return;
        const button = document.querySelector('[data-action="refresh-chances"]');
        if (button) button.disabled = true;
        try {
            const { error } = await client.rpc('request_chances_refresh', { p_channel_id: Number(channelId) });
            if (error) throw error;
            toast('Запрос отправлен. Бот пересчитает шансы в течение нескольких секунд.');
            chancesRefreshPending = true;
            if (chancesRefreshTimer) clearTimeout(chancesRefreshTimer);
            chancesRefreshTimer = setTimeout(finishChancesRefresh, 30000);
        } catch (error) {
            toast(`Не удалось запросить пересчёт: ${shortError(error)}`);
            if (button) button.disabled = false;
        }
    }

    /* Realtime: бот обновил player_chances — сразу показываем новые шансы без опроса. */
    function subscribeChances() {
        if (!SUPABASE_READY || !client || state.demo || !state.session || state.chancesChannel) return;
        try {
            state.chancesChannel = client
                .channel('player-chances')
                .on(
                    'postgres_changes',
                    { event: '*', schema: 'public', table: 'player_chances' },
                    (payload) => {
                        const row = payload.new && Object.keys(payload.new).length
                            ? payload.new
                            : payload.old;
                        if (!row || row.channel_id == null) return;
                        if (row.user_id != null && state.userId != null
                            && String(row.user_id) !== String(state.userId)) return;

                        const channel = state.channels.find((entry) => entry.id === String(row.channel_id));
                        if (!channel) return;

                        if (payload.eventType === 'DELETE') {
                            channel.chances = null;
                            channel.chancesUpdatedAt = null;
                        } else {
                            channel.chances = {
                                types: row.types,
                                rarities_if_fish: row.rarities_if_fish,
                                updated_at: row.updated_at
                            };
                            channel.chancesUpdatedAt = row.updated_at || null;
                        }

                        if (currentChannel() !== channel) return;
                        renderChances();
                        const wasPending = chancesRefreshPending;
                        finishChancesRefresh();
                        if (wasPending) toast('Шансы обновлены.');
                    }
                )
                .subscribe();
        } catch (error) {
            console.warn('player_chances realtime:', error.message);
        }
    }

    function unsubscribeChances() {
        if (state.chancesChannel && client) {
            try { client.removeChannel(state.chancesChannel); } catch (e) { /* приватный режим */ }
        }
        state.chancesChannel = null;
        finishChancesRefresh();
    }

    function filteredInventory() {
        const { type, rarity, q } = state.filters;
        const needle = q.trim().toLowerCase();

        return currentInventory().filter((item) => {
            if (type !== 'all' && item.item_type !== type) return false;
            if (rarity !== 'all' && item.rarity !== rarity) return false;
            if (needle && !String(item.name).toLowerCase().includes(needle)) return false;
            return true;
        });
    }

    function formatArtifactEffect(effect) {
        const value = Number(effect && effect.value);
        const percent = (v) => `${Math.round(Number(v) * 100)}%`;
        switch (effect && effect.type) {
            case 'type_modifier': {
                const emoji = { fish: '🐟', trash: '🟤', treasure: '🪎', empty: '💨' }[effect.target] || '';
                return `${emoji}×${percent(value)}`;
            }
            case 'rarity_modifier':
                return `${RARITY_EFFECT_ICONS[effect.target] || ''}×${percent(value)}`;
            case 'rarity_bonus':
                return `${RARITY_EFFECT_ICONS[effect.target] || ''}${value >= 0 ? '+' : ''}${value} к весу`;
            case 'gold_bonus':
                return `${value >= 0 ? '+' : ''}${value}💰/заброс`;
            case 'xp_multiplier':
                return `XP ×${percent(value)}`;
            case 'cooldown_modifier':
                return `кулдаун ×${percent(value)}`;
            case 'bait_save_chance':
                return `наживка цела: ${percent(value)}`;
            case 'double_catch_chance':
                return `двойной улов: ${percent(value)}`;
            case 'inventory_bonus':
                return `${value >= 0 ? '+' : ''}${value} слота`;
            default:
                return String(effect && effect.type || '');
        }
    }

    function formatArtifactEffects(effects) {
        if (!Array.isArray(effects) || effects.length === 0) return 'без эффектов';
        return effects.map(formatArtifactEffect).join(', ');
    }

    /* Диапазоны возможных статов артефакта до покупки (как !help у бота,
       но в процентном виде, чтобы совпадать с чипами купленных артефактов). */
    function formatArtifactEffectRange(effect) {
        const min = Number(effect && effect.min);
        const max = Number(effect && effect.max);
        const isRange = Number.isFinite(min) && Number.isFinite(max) && min !== max;
        const percent = (v) => `${Math.round(Number(v) * 100)}%`;
        const rangeOf = (fmt) => isRange ? `${fmt(min)}…${fmt(max)}` : fmt(min);
        switch (effect && effect.type) {
            case 'type_modifier': {
                const emoji = { fish: '🐟', trash: '🟤', treasure: '🪎', empty: '💨' }[effect.target] || '';
                return `${emoji}×${rangeOf(percent)}`;
            }
            case 'rarity_modifier': {
                const icon = RARITY_EFFECT_ICONS[effect.target] || '';
                return `${icon}×${rangeOf(percent)}`;
            }
            case 'rarity_bonus': {
                const icon = RARITY_EFFECT_ICONS[effect.target] || '';
                const fmt = (v) => `${v >= 0 ? '+' : ''}${v}`;
                return `${icon}${rangeOf(fmt)} к весу`;
            }
            case 'gold_bonus': {
                const fmt = (v) => `${v >= 0 ? '+' : ''}${v}`;
                return `${rangeOf(fmt)}💰/заброс`;
            }
            case 'xp_multiplier':
                return `XP ×${rangeOf(percent)}`;
            case 'cooldown_modifier':
                return `кулдаун ×${rangeOf(percent)}`;
            case 'bait_save_chance':
                return `наживка цела: ${rangeOf(percent)}`;
            case 'double_catch_chance':
                return `двойной улов: ${rangeOf(percent)}`;
            case 'inventory_bonus': {
                const fmt = (v) => `${v >= 0 ? '+' : ''}${v}`;
                return `${rangeOf(fmt)} слота`;
            }
            default:
                return String(effect && effect.type || '');
        }
    }

    /* Понятное описание стата для тултипа (русский). range=true — диапазон возможных значений. */
    function artifactEffectTooltip(effect, range) {
        const typeTarget = (t) => ({ fish: 'рыбы', trash: 'мусора', treasure: 'сокровищ', empty: 'пустоты' }[t] || t);
        const rarityTarget = (r) => RARITY_LABELS[r] || (LOOT_LABELS[r] && LOOT_LABELS[r].label) || r;
        const pct = (v) => `${Math.round(Number(v) * 100)}%`;
        const num = (v) => `${Number(v) >= 0 ? '+' : ''}${v}`;
        if (range) {
            const min = Number(effect.min), max = Number(effect.max);
            const rngPct = min !== max ? `от ${pct(min)} до ${pct(max)}` : pct(min);
            const rngNum = min !== max ? `от ${num(min)} до ${num(max)}` : num(min);
            switch (effect.type) {
                case 'type_modifier': return `Умножает шанс выпадения «${typeTarget(effect.target)}»: ${rngPct}`;
                case 'rarity_modifier': return `Умножает шанс редкости «${rarityTarget(effect.target)}»: ${rngPct}`;
                case 'rarity_bonus': return `Добавляет к весу редкости «${rarityTarget(effect.target)}»: ${rngNum}`;
                case 'gold_bonus': return `Золото за заброс: ${rngNum} 💰`;
                case 'xp_multiplier': return `Умножает получаемый опыт: ${rngPct}`;
                case 'cooldown_modifier': return `Умножает кулдаун заброса: ${rngPct}`;
                case 'bait_save_chance': return `Шанс не потратить наживку: ${rngPct}`;
                case 'double_catch_chance': return `Шанс поймать двойной улов: ${rngPct}`;
                case 'inventory_bonus': return `Слоты инвентаря: ${rngNum}`;
                default: return String(effect.type);
            }
        }
        const v = Number(effect.value);
        switch (effect.type) {
            case 'type_modifier': return `Умножает шанс выпадения «${typeTarget(effect.target)}» на ${pct(v)}`;
            case 'rarity_modifier': return `Умножает шанс редкости «${rarityTarget(effect.target)}» на ${pct(v)}`;
            case 'rarity_bonus': return `Добавляет ${num(v)} к весу редкости «${rarityTarget(effect.target)}»`;
            case 'gold_bonus': return `${num(v)} 💰 за каждый заброс`;
            case 'xp_multiplier': return `Умножает получаемый опыт на ${pct(v)}`;
            case 'cooldown_modifier': return `Умножает кулдаун заброса на ${pct(v)}`;
            case 'bait_save_chance': return `${pct(v)} шанс не потратить наживку`;
            case 'double_catch_chance': return `${pct(v)} шанс поймать двойной улов`;
            case 'inventory_bonus': return `${num(v)} слотов инвентаря`;
            default: return String(effect.type);
        }
    }

    function equipmentModChips(item) {
        const chips = [];
        const typeEmoji = { fish: '🐟', trash: '🟤', treasure: '🪎', empty: '💨' };
        for (const [key, value] of Object.entries(item.type_modifiers || {})) {
            const num = Number(value);
            if (!Number.isFinite(num) || num === 1) continue;
            chips.push(`<span class="inv-effect-chip" title="${esc('Множитель типа «' + key + '»: ' + Math.round(num * 100) + '%')}">${esc((typeEmoji[key] || key) + '×' + Math.round(num * 100) + '%')}</span>`);
        }
        for (const [key, value] of Object.entries(item.rarity_modifiers || {})) {
            const num = Number(value);
            if (!Number.isFinite(num) || num === 1) continue;
            const icon = RARITY_EFFECT_ICONS[key] || '';
            chips.push(`<span class="inv-effect-chip" title="${esc('Множитель редкости «' + key + '»: ' + Math.round(num * 100) + '%')}">${esc(icon + '×' + Math.round(num * 100) + '%')}</span>`);
        }
        return chips.length ? `<div class="inv-effects">${chips.join('')}</div>` : '';
    }

    function isCaughtFish(item) {
        return item.item_type === 'FISH';
    }

    function isCaughtTreasure(item) {
        return item.item_type === 'TREASURE';
    }

    function renderItemCard(item) {
        const meta = ITEM_TYPES[item.item_type] || { label: item.item_type, icon: '❔', equippable: false };
        const rarity = RARITY[item.rarity] || RARITY.empty;
        const rarityLabel = RARITY_LABELS[item.rarity] || item.rarity;
        const subtitle = String(rarityLabel).toLowerCase() === String(meta.label).toLowerCase()
            ? meta.label
            : `${rarityLabel} · ${meta.label}`;
        const isHidden = String(item.rarity || '').toLowerCase() === 'hidden';
        const id = String(item.id);

        const action = meta.equippable
            ? (item.is_equipped
                ? `<button class="btn-admin" data-action="unequip" data-id="${esc(id)}">Снять</button>`
                : `<button class="btn-admin primary" data-action="equip" data-id="${esc(id)}">Экипировать</button>`)
            : '';

        const sellTitle = isHidden
            ? 'Тайную рыбу продать нельзя'
            : (item.sell_locked
                ? 'Рыба заблокирована для продажи. Снимите замок.'
                : (item.is_equipped
                    ? 'Сначала снимите предмет'
                    : (item.cursed ? 'Проклятый артефакт продать нельзя' : 'Продать предмет')));
        const sellDisabled = item.is_equipped || item.cursed || isHidden || item.sell_locked;
        const sellButton = `<button class="btn-admin" data-action="sell" data-id="${esc(id)}"${sellDisabled ? ' disabled' : ''} title="${sellTitle}">Продать</button>`;
        const cleanseButton = item.item_type === 'ARTIFACT' && item.cursed
            ? `<button class="btn-admin primary" data-action="cleanse" data-id="${esc(id)}" title="Снять проклятие: свиток очищения или гадалка за монеты">Очистить</button>`
            : '';
        /* Расходники с баффами можно использовать прямо в кабинете;
           свиток очищения и другие особые предметы остаются для чата. */
        const consumeButton = item.item_type === 'CONSUMABLE'
            ? (item.usable
                ? `<button class="btn-admin primary" data-action="use-consumable" data-id="${esc(id)}" title="Активировать бафф: ${esc(item.name)}">Использовать</button>`
                : `<button class="btn-admin" disabled title="Этот расходник активируется в чате: !использовать ${esc(item.name)}">Использовать</button>`)
            : '';
        const secondary = item.item_type === 'CONSUMABLE'
            ? consumeButton + sellButton
            : cleanseButton + sellButton;
        const uniqueBadge = item.is_unique ? '<div class="inv-unique">⭐ Уникальный</div>' : '';

        /* Рыба: вместо эмодзи — маленькая картинка; если она не загрузится,
           останется эмодзи под ней. */
        const caughtFish = isCaughtFish(item);
        const fishUrl = caughtFish ? fishImageUrl({ id: item.item_id || item.id }) : '';
        const iconHtml = fishUrl
            ? `<div class="inv-icon inv-icon-fish"><span class="inv-icon-emoji">${meta.icon}</span><img class="inv-icon-img" data-src="${esc(fishUrl)}" alt="" loading="lazy" /></div>`
            : `<div class="inv-icon">${meta.icon}</div>`;
        const caughtTreasure = isCaughtTreasure(item);
        const collectionButton = caughtFish
            ? `<button class="btn-admin" data-action="open-collection-fish" data-fish-id="${esc(String(item.item_id || ''))}" data-fish-name="${esc(String(item.name || ''))}" data-fish-rarity="${esc(String(item.rarity || ''))}" title="Открыть карточку этой рыбы в коллекции">В коллекции</button>`
            : (caughtTreasure
                ? `<button class="btn-admin" data-action="open-collection-treasure" data-item-id="${esc(String(item.item_id || ''))}" data-item-name="${esc(String(item.name || ''))}" data-item-rarity="${esc(String(item.rarity || ''))}" title="Открыть карточку этого сокровища в коллекции">В коллекции</button>`
                : '');
        /* Замок продажи: открытый — рыбу можно продать, закрытый — нельзя.
           Подсказка при наведении объясняет, что значит значок. */
        const lockTitle = item.sell_locked
            ? 'Замок закрыт: рыба заблокирована для продажи и не продаётся, пока замок не снят. Нажмите, чтобы открыть замок.'
            : 'Замок открыт: рыба не заблокирована и её можно продать. Нажмите, чтобы закрыть замок и запретить продажу.';
        const lockButton = caughtFish && !isHidden
            ? `<button class="inv-lock${item.sell_locked ? ' is-locked' : ''}" type="button" data-action="toggle-sell-lock" data-id="${esc(id)}" aria-pressed="${item.sell_locked ? 'true' : 'false'}" aria-label="${esc(lockTitle)}" title="${esc(lockTitle)}">${item.sell_locked ? '🔒' : '🔓'}</button>`
            : '';

        /* Цена — из my_inventory, то есть ровно та, что выплатит sell_item. */
        const hasSellPrice = item.sell_price != null;
        const priceLabel = ['FISH', 'TRASH', 'TREASURE'].includes(item.item_type) ? 'Цена' : 'Цена продажи';
        const priceBlock = hasSellPrice
            ? `<div class="inv-info-block">${esc(`${priceLabel}: ${formatMoney(item.sell_price)}`)}</div>`
            : '';

        const artifactDetails = item.item_type === 'ARTIFACT' ? ARTIFACT_TYPES[item.artifactType] : null;
        const artifactTypeBlock = item.item_type === 'ARTIFACT' && item.artifactType
            ? `<div class="inv-info-block">${esc(`Тип: ${artifactDetails ? `${artifactDetails.emoji} ${artifactDetails.label}` : item.artifactType}`)}</div>`
            : '';

                    return `
                <div class="inv-item${item.is_equipped ? ' equipped' : ''}${item.sell_locked ? ' sell-locked' : ''}" style="--rarity-color:${rarity.color}; border-left-color:${rarity.color}">
                <div class="inv-head">
                    ${iconHtml}
                    <div class="inv-title">
                        <div class="inv-name">${esc(item.name)}</div>
                        <div class="inv-rarity" style="color:${rarity.color}">${esc(subtitle)}</div>
                    </div>
                    ${item.quantity > 1 ? `<div class="inv-qty">×${Number(item.quantity)}</div>` : ''}
                </div>
                ${((['FISH', 'TRASH', 'TREASURE'].includes(item.item_type) || (ITEM_TYPES[item.item_type] && ITEM_TYPES[item.item_type].equippable)) && item.meta)
                    ? item.meta.split(' · ').filter(Boolean).map((part) => `<div class="inv-info-block">${esc(part)}</div>`).join('')
                    : `<div class="inv-meta">${esc(item.meta || '')}</div>`}
                ${priceBlock}
                ${item.description ? `<div class="inv-description">${esc('📝 ' + item.description)}</div>` : ''}
                ${artifactTypeBlock}
                ${item.item_type === 'ARTIFACT' && Array.isArray(item.effects) && item.effects.length ? `<div class="inv-effects">${item.effects.map((effect) => `<span class="inv-effect-chip" title="${esc(artifactEffectTooltip(effect, false))}">${esc(formatArtifactEffect(effect))}</span>`).join('')}</div>` : ''}
                ${meta.equippable ? equipmentModChips(item) : ''}
                ${item.cursed ? '<div class="inv-cursed">☠️ проклят</div>' : ''}
                ${uniqueBadge}
                <div class="inv-actions">
                    ${lockButton}
                    ${action}
                    ${secondary}
                    ${collectionButton}
                </div>
            </div>
        `;
    }

    function renderInventory() {
        const grid = el('inventory-grid');
        const items = filteredInventory().filter((item) => item.item_type !== 'ARTIFACT');
        const occupied = currentInventory().filter((item) => item.item_type !== 'ARTIFACT').length;
        const channel = currentChannel();
        const limit = inventoryLimitForLevel(channel && channel.player ? channel.player.level : 1);

        updateSellAllButton();

        const counter = el('inventory-counter');
        if (counter) {
            counter.textContent = `занято ${occupied} из ${limit}`;
            counter.classList.toggle('full', occupied >= limit);
        }

        if (items.length === 0) {
            const message = channel && channel.loadError
                ? 'Не удалось загрузить инвентарь канала'
                : (occupied === 0 ? 'На этом канале инвентарь пуст' : 'По фильтрам ничего не найдено');
            grid.innerHTML = `<div class="empty-state">${message}</div>`;
            return;
        }

        grid.innerHTML = items.map(renderItemCard).join('');
        initInventoryImages();
    }

    /* Массовая продажа повторяет !продать без аргументов: только рыба и
       сокровища, без мусора, тайной рыбы, надетого и проклятого. */
    function sellableLoot() {
        return currentInventory().filter((item) =>
            (item.item_type === 'FISH' || item.item_type === 'TREASURE')
            && item.rarity !== 'hidden'
            && !item.is_equipped && !item.cursed && !item.sell_locked);
    }

    function updateSellAllButton(available = null) {
        const button = el('sell-all-loot');
        if (!button) return;
        if (state.sellAllInFlight) {
            button.disabled = true;
            return;
        }

        const items = available === null ? sellableLoot() : available;
        button.disabled = !currentChannel() || items.length === 0;
    }

    function renderArtifacts() {
        const grid = el('artifacts-grid');
        if (!grid) return;
        const items = currentInventory().filter((item) => item.item_type === 'ARTIFACT');
        const counter = el('artifacts-counter');
        if (counter) counter.textContent = `${items.length} ${plural(items.length, 'артефакт', 'артефакта', 'артефактов')}`;

        if (items.length === 0) {
            grid.innerHTML = `
                <div class="artifacts-empty">
                    <div class="artifacts-empty-icon">🔮</div>
                    <div class="artifacts-empty-title">Артефактов пока нет</div>
                    <div class="artifacts-empty-text">Купите артефакт в боте — он сразу появится здесь и начнёт действовать.</div>
                </div>
            `;
            return;
        }

        grid.innerHTML = items.map(renderItemCard).join('');
    }

    function setFilter(key, value) {
        state.filters[key] = value;
        renderInventory();
    }

    /* В демо — локальный флаг, на живой базе — RPC с проверкой владельца строки. */
    async function changeEquipment(action, rawId) {
        const channel = currentChannel();
        if (!channel) return;

        const item = channel.inventory.find((entry) => String(entry.id) === String(rawId));
        if (!item) return;

        if (!state.demo) {
            if (!client) return;
            const method = action === 'equip' ? 'equip_item' : 'unequip_item';
            const { error } = await client.rpc(method, { p_inventory_id: Number(item.id) });
            if (error) {
                console.error(error);
                toast(`Не удалось изменить экипировку: ${shortError(error)}`);
                return;
            }
        }

        if (action === 'equip') {
            channel.inventory.forEach((entry) => {
                if (entry.item_type === item.item_type) entry.is_equipped = false;
            });
            item.is_equipped = true;
            toast(`Экипировано: ${item.name}`);
        } else {
            item.is_equipped = false;
            toast(`Снято: ${item.name}`);
        }

        renderInventory();
        renderLoadout();
    }

    /* Замок продажи рыбы. В демо — локальный флаг, в базе — RPC
       set_sell_locked с проверкой владельца строки. */
    async function toggleSellLock(rawId) {
        const channel = currentChannel();
        if (!channel) return;

        const item = channel.inventory.find((entry) => String(entry.id) === String(rawId));
        if (!item || !isCaughtFish(item)) return;

        const next = !item.sell_locked;

        if (state.demo) {
            item.sell_locked = next;
            renderInventory();
            toast(next ? `Рыба заблокирована для продажи: ${item.name}` : `Замок снят: ${item.name}`);
            return;
        }
        if (!client) return;

        const { error } = await client.rpc('set_sell_locked', {
            p_inventory_id: Number(item.id),
            p_locked: next
        });
        if (error) {
            console.error(error);
            toast(`Не удалось переключить замок: ${shortError(error)}`);
            return;
        }

        item.sell_locked = next;
        /* Цена рыбы не меняется: замок только запрещает продажу. */
        renderInventory();
        toast(next ? `Рыба заблокирована для продажи: ${item.name}` : `Замок снят: ${item.name}`);
    }

    /* После продажи меняются только инвентарь и баланс: не тянем уловы,
       рейтинг и шансы повторно. */
    async function reloadInventory(channelId) {
        const channel = state.channels.find((entry) => entry.id === String(channelId));
        if (!channel || !SUPABASE_READY || !state.userId) return;
        try {
            channel.inventory = await loadInventory(channelId);
        } catch (error) {
            console.warn('my_inventory:', error.message);
        }
    }

    /* Очистка артефакта: свиток или гадалка. Всю механику и ролл
       выполняет RPC cleanse_artifact, браузер только показывает результат. */
    async function cleanseCursedArtifact(rawId) {
        const channel = currentChannel();
        if (!channel) return;

        const item = channel.inventory.find((entry) => String(entry.id) === String(rawId));
        if (!item || item.item_type !== 'ARTIFACT' || !item.cursed) return;

        if (state.demo) {
            toast('Демо-режим: очистка артефактов недоступна');
            return;
        }
        if (!client) return;

        const hasScroll = channel.inventory.some((entry) =>
            entry.item_id === 'scroll_of_cleansing' && Number(entry.quantity) > 0
        );
        const hint = hasScroll
            ? 'Будет использован свиток очищения.'
            : 'Свитка нет: гадалка возьмёт монеты, и есть риск усилить проклятие.';
        if (!window.confirm(`Снять проклятие с «${item.name}»? ${hint}`)) return;

        const { data, error } = await client.rpc('cleanse_artifact', {
            p_inventory_id: Number(item.id)
        });

        if (error) {
            console.error(error);
            toast(`Не удалось очистить: ${shortError(error)}`);
            return;
        }
        if (!data || data.ok !== true) {
            toast((data && data.error) || 'Не удалось очистить артефакт');
            return;
        }

        if (data.balance != null) channel.player.balance = Number(data.balance) || 0;

        await reloadInventory(channel.id);
        renderProfile();
        renderInventory();
        renderArtifacts();
        renderLoadout();

        if (data.method === 'failed') {
            toast(`Гадалка не справилась: проклятие «${item.name}» усилено, потрачено ${formatMoney(data.cost)}`);
        } else if (data.method === 'scroll') {
            toast(`Свиток очищения сжёг проклятие: ${item.name}`);
        } else {
            toast(`Гадалка сняла проклятие с «${item.name}» за ${formatMoney(data.cost)}`);
        }
    }

    async function useConsumable(rawId) {
        const channel = currentChannel();
        if (!channel) return;

        const item = channel.inventory.find((entry) => String(entry.id) === String(rawId));
        if (!item || item.item_type !== 'CONSUMABLE' || !item.usable) return;

        if (state.demo) {
            toast('Демо-режим: использование расходников недоступно');
            return;
        }
        if (!client) return;

        const { data, error } = await client.rpc('use_consumable', {
            p_inventory_id: Number(item.id)
        });

        if (error) {
            console.error(error);
            toast(`Не удалось использовать: ${shortError(error)}`);
            return;
        }
        if (!data || data.ok !== true) {
            toast((data && data.error) || 'Не удалось использовать расходник');
            return;
        }

        try {
            await app.loadChannel(channel.id);
        } catch (reloadError) {
            console.error(reloadError);
        }

        renderProfile();
        renderInventory();
        renderLoadout();

        const name = Array.isArray(data.buffs) && data.buffs.length
            ? data.buffs.map((buff) => buff.buff_name).join(', ')
            : item.name;
        toast(`Использовано: ${name}`);
    }

    /* Продажа: владельца строки и цену проверяет и считает только база (RPC sell_item). */
    async function sellItem(rawId) {
        const channel = currentChannel();
        if (!channel) return;

        const item = channel.inventory.find((entry) => String(entry.id) === String(rawId));
        if (!item) return;

        if (item.is_equipped) {
            toast('Сначала снимите предмет');
            return;
        }
        if (item.cursed) {
            toast('Проклятый артефакт продать нельзя');
            return;
        }
        if (String(item.rarity || '').toLowerCase() === 'hidden') {
            toast('Тайную рыбу продать нельзя');
            return;
        }
        if (item.sell_locked) {
            toast('Рыба заблокирована для продажи. Снимите замок.');
            return;
        }

        const priceLabel = item.sell_price != null ? ` за ${formatMoney(item.sell_price)}` : '';
        if (!window.confirm(`Продать «${item.name}»${priceLabel}?`)) return;

        if (state.demo) {
            toast(`Демо-режим: ${item.name} не продаётся`);
            return;
        }
        if (!client) return;

        /* Количество не передаём: sell_item с null продаёт всю строку. */
        const { data, error } = await client.rpc('sell_item', {
            p_inventory_id: Number(item.id),
            p_quantity: null
        });
        if (error) {
            console.error(error);
            toast(`Не удалось продать: ${shortError(error)}`);
            return;
        }

        if (data && data.balance != null) channel.player.balance = Number(data.balance) || 0;

        await reloadInventory(channel.id);
        renderProfile();
        renderInventory();
        renderArtifacts();
        renderLoadout();
        toast(`Продано: ${item.name} (+${formatMoney(data && data.gold)})`);
    }

    /* Массовая продажа одним RPC sell_all_loot: цена, владелец, запреты и
       начисление считает база; инвентарь обновляется по списку проданных строк. */
    async function sellAllLoot() {
        if (state.sellAllInFlight) return;

        const channel = currentChannel();
        if (!channel) return;

        const items = sellableLoot();
        if (items.length === 0) {
            toast('Нет рыбы или сокровищ для продажи');
            return;
        }

        if (state.demo) {
            toast('Демо-режим: продажа недоступна');
            return;
        }
        if (!client) return;

        const count = items.reduce((sum, item) => sum + (Number(item.quantity) || 1), 0);
        const priced = items.every((item) => item.sell_price != null && Number.isFinite(Number(item.sell_price)));
        const total = items.reduce((sum, item) => sum + (Number(item.sell_price) || 0), 0);
        const priceLabel = priced ? ` на ${formatMoney(total)}` : '';
        if (!window.confirm(`Продать всю рыбу и сокровища (${count} ${plural(count, 'предмет', 'предмета', 'предметов')})${priceLabel}?`)) return;

        state.sellAllInFlight = true;
        const button = el('sell-all-loot');
        if (button) button.disabled = true;

        let result = null;
        let failure = null;
        try {
            const { data, error } = await client.rpc('sell_all_loot', {
                p_channel_id: Number(channel.id)
            });

            if (error) {
                failure = shortError(error);
            } else if (!data || data.ok !== true) {
                failure = (data && data.error) || (data && data.message) || 'не удалось продать предметы';
            } else {
                result = data;
            }
        } catch (error) {
            console.error(error);
            failure = shortError(error);
        } finally {
            state.sellAllInFlight = false;
        }

        if (result) {
            const soldIds = new Set((result.items || []).map((entry) => String(entry.inventoryId)));
            channel.inventory = channel.inventory.filter((entry) => !soldIds.has(String(entry.id)));
            if (result.balance != null) channel.player.balance = Number(result.balance) || 0;
        }

        renderProfile();
        renderInventory();
        renderArtifacts();
        renderLoadout();
        updateSellAllButton();

        if (!result) {
            toast(`Не удалось продать: ${failure || 'неизвестная ошибка'}`);
            return;
        }

        const soldCount = Number(result.sold) || 0;
        const soldGold = Number(result.gold) || 0;
        if (soldCount > 0) {
            toast(`Продано ${soldCount} ${plural(soldCount, 'предмет', 'предмета', 'предметов')} на ${formatMoney(soldGold)}`);
            return;
        }
        const skipped = result.skipped || {};
        const skippedCount = (Number(skipped.unique) || 0) + (Number(skipped.hidden) || 0);
        toast(skippedCount > 0
            ? 'Обычной рыбы и сокровищ для продажи нет: уникальные и тайные не продаются'
            : 'Нет рыбы или сокровищ для продажи');
    }

    /* Демо-аквариум: те же рыбы, что в коллекции, плюс повторы — видно стаю. */

    return { buffRemaining, renderBuffs, renderLoadout, chancePercent, chanceRow, renderChances, requestChancesRefresh, subscribeChances, unsubscribeChances, filteredInventory, formatArtifactEffect, formatArtifactEffects, formatArtifactEffectRange, artifactEffectTooltip, equipmentModChips, renderItemCard, renderInventory, sellableLoot, updateSellAllButton, renderArtifacts, setFilter, changeEquipment, toggleSellLock, reloadInventory, cleanseCursedArtifact, useConsumable, sellItem, sellAllLoot };
}
