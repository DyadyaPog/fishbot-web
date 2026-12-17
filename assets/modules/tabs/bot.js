// Вкладка «Бот на канале»: разметка, действия и обработчики.
// Модуль без сборки: получает общий app из core и возвращает свои функции.

export function createBotTab(app) {
    const { SUPABASE_READY, TWITCH_BADGE_URL, BOT_LOGIN, client, shortError, state, el, esc, toast, formatDateTime } = app;

    /* ---------------------------------------------------------------------
       Бот на канале: стример сам ставит заявку и отключает бота.
       Владельца проверяет база (шаг 46): строка channels берётся по Twitch ID
       вошедшего, поэтому чужой канал через эти RPC не меняется.
       --------------------------------------------------------------------- */

    const BOT_STATUS = {
        active: { text: 'Бот работает', icon: '🟢' },
        pending: { text: 'Заявка отправлена', icon: '🕒' },
        disabled: { text: 'Бот отключён', icon: '⚪️' }
    };

    /* ---------------------------------------------------------------------
       Авторизация бота: Twitch показывает значок чат-бота только сообщениям,
       отправленным приложением с app access token, если канал выдал
       разрешение channel:bot (или бот — модератор). Вход через Supabase
       такого права не даёт, поэтому стример проходит отдельную авторизацию
       Twitch. Альтернатива — выдать боту модератора канала.
       --------------------------------------------------------------------- */

    /** Уводит на Edge Function: она начнёт OAuth и сама обработает возврат. */
    function startBadgeAuthorization() {
        if (!TWITCH_BADGE_URL) {
            toast('Авторизация бота временно недоступна.');
            return;
        }
        location.assign(TWITCH_BADGE_URL);
    }

    /* Коды, с которыми Edge Function возвращает стримера в кабинет. */
    const BADGE_RESULTS = {
        ok: 'Бот авторизован: значок бота проверится на ближайшем сообщении.',
        denied: 'Вы не авторизовали бота — значок чат-бота не включится.',
        scope: 'Twitch не подтвердил channel:bot. Попробуйте снова.',
        state: 'Ответ Twitch не совпал с запросом. Попробуйте авторизовать бота ещё раз.',
        nochannel: 'Сначала подключите бота к каналу — без этого авторизация не сохранится.',
        expired: 'Ссылка авторизации устарела. Нажмите «Авторизовать бота» ещё раз.',
        ratelimited: 'Слишком много попыток авторизации. Подождите несколько минут.',
        error: 'Не удалось завершить авторизацию. Попробуйте позже.'
    };

    /**
     * Возврат с Edge Function: ?badge=ok|denied|... В адресе только код
     * результата — токен и code обмена сюда не доходят, поэтому его можно
     * показать и сразу убрать из адреса.
     */
    async function finishBadgeAuthorization() {
        const params = new URLSearchParams(location.search);
        const result = params.get('badge');
        if (!result) return;

        params.delete('badge');
        const query = params.toString();
        try {
            history.replaceState(null, '', `${location.pathname}${query ? `?${query}` : ''}${location.hash}`);
        } catch (error) { /* адресная строка не критична */ }

        if (result === 'ok') {
            if (!client || !state.session) {
                toast('Авторизация получена.');
                return;
            }
            await refreshBotChannel();
        }

        toast(BADGE_RESULTS[result] || BADGE_RESULTS.error);
    }

    async function loadBotChannel() {
        if (!SUPABASE_READY || !state.session || state.demo) {
            state.botChannel = null;
            return;
        }

        try {
            const { data, error } = await client.rpc('my_bot_channel');
            if (error) throw error;
            const row = Array.isArray(data) ? data[0] : data;
            state.botChannel = row ? {
                id: String(row.channel_id),
                login: row.login || '',
                displayName: row.display_name || row.login || '',
                status: row.bot_status || 'disabled',
                banned: Boolean(row.banned),
                requestedAt: row.requested_at || null,
                joinedAt: row.joined_at || null,
                badgeRequestedAt: row.badge_requested_at || null,
                badgeAt: row.badge_at || null
            } : null;
        } catch (error) {
            console.warn('my_bot_channel:', shortError(error));
            state.botChannel = null;
        }
    }

    async function loadBotStatus() {
        if (!SUPABASE_READY || state.demo) {
            state.botSeenAt = null;
            return;
        }

        try {
            const { data, error } = await client.rpc('bot_heartbeat');
            if (error) throw error;
            const row = Array.isArray(data) ? data[0] : data;
            state.botSeenAt = row && row.seen_at ? row.seen_at : null;
        } catch (error) {
            console.warn('bot_heartbeat:', shortError(error));
            state.botSeenAt = null;
        }
    }

    function renderBotStatus() {
        const host = el('bot-heartbeat');
        if (!host) return;

        const seen = state.botSeenAt ? new Date(state.botSeenAt).getTime() : 0;
        const online = Boolean(seen) && (Date.now() - seen < 5 * 60 * 1000);

        host.className = `bot-heartbeat ${online ? 'online' : 'offline'}`;
        host.textContent = online
            ? '🟢 Бот на связи'
            : (seen ? `⚪️ Бот не запущен · последний сигнал ${formatDateTime(state.botSeenAt)}` : '⚪️ Бот не запущен');
    }

    async function refreshBotChannel() {
        await Promise.all([loadBotChannel(), loadBotStatus()]);
        renderBotChannel();
        renderBotStatus();
    }

    function renderBotChannel() {
        const host = el('bot-channel-body');
        const caption = el('bot-status-caption');
        if (!host) return;

        if (caption) caption.textContent = '';

        /* Демо проверяем первым: он работает и без сессии, и с ней. */
        if (state.demo) {
            if (caption) caption.textContent = 'демо';
            host.innerHTML = `
                <p class="bot-channel-text">Демо-режим: здесь появится подключение бота.
                В реальном кабинете заявка уходит в базу, а бот сам входит в чат вашего канала.</p>`;
            return;
        }

        if (!state.session) {
            if (caption) caption.textContent = 'нужен вход через Twitch';
            host.innerHTML = `
                <p class="bot-channel-text">Войдите через Twitch, чтобы подключить бота к своему каналу.
                Право на канал проверяется по вашему Twitch ID — чужой канал подключить нельзя.</p>`;
            return;
        }

        const channel = state.botChannel;
        const status = channel ? channel.status : null;
        /* Блокировка важнее статуса: бот вышел из чата и заявку не примет. */
        const banned = Boolean(channel && channel.banned);
        const meta = banned
            ? { text: 'Подключение заблокировано', icon: '🚫' }
            : (BOT_STATUS[status] || { text: 'Бот не подключён', icon: '⚪️' });
        const isConnected = !banned && (status === 'active' || status === 'pending');
        const badgeActive = Boolean(channel && channel.badgeAt);
        const badgeRequested = Boolean(channel && channel.badgeRequestedAt);

        const details = [];
        if (channel) {
            details.push(`@${esc(BOT_LOGIN || channel.login)}`);
            if (status === 'active' && channel.joinedAt) {
                details.push(`в чате с ${esc(formatDateTime(channel.joinedAt))}`);
            } else if (status === 'pending' && channel.requestedAt) {
                details.push(`заявка от ${esc(formatDateTime(channel.requestedAt))}`);
            }
        }

        const text = banned
            ? 'Владелец бота заблокировал подключение для этого канала. Обратитесь к администратору бота: сам кабинет блокировку снять не может.'
            : (status === 'active'
                ? 'Бот входит в чат вашего канала и отвечает на команды игры.'
                : (status === 'pending'
                    ? 'Заявка в очереди: бот подключится сам в течение минуты.'
                    : 'Бот не подключён к вашему каналу. Подключите его — и он начнёт отвечать на команды в чате.'));

        const button = banned
            ? ''
            : (isConnected
                ? `<button class="btn-ghost" data-action="bot-disconnect">${status === 'pending' ? 'Отменить заявку' : 'Отключить бота'}</button>`
                : '<button class="btn-twitch" data-action="bot-connect"><span>🤖</span><span>Подключить бота</span></button>');

        const badgeTitle = badgeActive
            ? '✅ Бот авторизован для значка'
            : (badgeRequested ? '🕒 Проверяем авторизацию для значка' : '⚪️ Бот не авторизован для значка');
        const badgeText = badgeActive
            ? `Twitch подтвердил авторизацию ${formatDateTime(channel.badgeAt)}.`
            : (badgeRequested
                ? 'Бот проверит авторизацию на ближайшем сообщении после синхронизации (до минуты). Если значка нет, свяжитесь с владельцем бота.'
                : 'Авторизация даёт боту разрешение channel:bot — с ним Twitch показывает значок чат-бота. Обычный вход через Twitch такого права не даёт. Если бот уже модератор канала, отдельная авторизация не нужна.');
        const badgeButton = badgeActive
            ? ''
            : (TWITCH_BADGE_URL
                ? '<button class="btn-ghost" data-action="bot-badge">Авторизовать бота</button>'
                : '<span class="bot-channel-login">Авторизация бота недоступна</span>');
        const badgeBlock = channel && !banned && isConnected
            ? `<div class="bot-badge-block">
                <div class="bot-badge-title">${esc(badgeTitle)}</div>
                <p class="bot-channel-text">${esc(badgeText)}</p>
                <div class="bot-channel-actions">${badgeButton}</div>
            </div>`
            : '';

        host.innerHTML = `
            <div class="bot-channel-head">
                <span class="bot-channel-badge ${esc(banned ? 'disabled' : (status || 'disabled'))}">${meta.icon} ${esc(meta.text)}</span>
                <span id="bot-heartbeat" class="bot-heartbeat"></span>
                ${details.length ? `<span class="bot-channel-login">${details.join(' · ')}</span>` : ''}
            </div>
            <p class="bot-channel-text">${esc(text)}</p>
            <div class="bot-channel-actions">${button}</div>
            ${badgeBlock}
            <ul class="bot-channel-hints">
                <li>Отключение тоже действует в течение минуты. Баланс, инвентарь и уловы остаются на месте.</li>
                <li>Значок можно включить и без авторизации: выдайте боту модератора канала —
                    Twitch показывает значок чат-бота модераторам.</li>
            </ul>`;
        renderBotStatus();
    }

    async function botChannelAction(method) {
        if (!SUPABASE_READY) {
            toast('Кабинет временно недоступен. Попробуйте позже.');
            return;
        }
        if (!client || state.demo) return;

        const button = document.querySelector('[data-action="bot-connect"], [data-action="bot-disconnect"]');
        if (button) button.disabled = true;

        try {
            const { data, error } = await client.rpc(method);
            if (error) throw error;

            const status = data && typeof data === 'object' ? String(data.status || '') : '';
            await refreshBotChannel();

            if (method === 'disable_bot_channel') {
                toast('Бот отключён от канала. Он выйдет из чата в течение минуты.');
            } else if (status === 'active') {
                toast('Бот уже работает на вашем канале.');
            } else {
                toast('Заявка отправлена: бот подключится к каналу в течение минуты.');
            }
        } catch (error) {
            console.error(error);
            toast(`Не удалось изменить подключение: ${shortError(error)}`);
            if (button) button.disabled = false;
        }
    }


    function subscribeBotChannel() {
        if (!SUPABASE_READY || !client || state.demo || !state.session || state.botChannelChannel) return;
        if (!state.userId) return;
        try {
            state.botChannelChannel = client
                .channel('bot-channel')
                .on('postgres_changes', { event: '*', schema: 'public', table: 'channels', filter: `id=eq.${state.userId}` }, () => {
                    loadBotChannel().then(renderBotChannel);
                })
                .subscribe();
        } catch (error) {
            console.warn('bot channel realtime:', shortError(error));
        }
    }

    function unsubscribeBotChannel() {
        if (state.botChannelChannel && client) {
            try { client.removeChannel(state.botChannelChannel); } catch (e) { /* приватный режим */ }
        }
        state.botChannelChannel = null;
    }

    function subscribeBotHeartbeat() {
        if (!SUPABASE_READY || !client || state.demo || !state.session || state.botHeartbeatChannel) return;
        try {
            state.botHeartbeatChannel = client
                .channel('bot-heartbeat')
                .on('postgres_changes', { event: '*', schema: 'public', table: 'bot_heartbeat' }, () => {
                    loadBotStatus().then(renderBotStatus);
                })
                .subscribe();
        } catch (error) {
            console.warn('bot heartbeat realtime:', shortError(error));
        }
    }

    function unsubscribeBotHeartbeat() {
        if (state.botHeartbeatChannel && client) {
            try { client.removeChannel(state.botHeartbeatChannel); } catch (e) { /* приватный режим */ }
        }
        state.botHeartbeatChannel = null;
    }

    return { BOT_STATUS, startBadgeAuthorization, BADGE_RESULTS, finishBadgeAuthorization, loadBotChannel, loadBotStatus, renderBotStatus, refreshBotChannel, renderBotChannel, botChannelAction, subscribeBotChannel, unsubscribeBotChannel, subscribeBotHeartbeat, unsubscribeBotHeartbeat };
}
