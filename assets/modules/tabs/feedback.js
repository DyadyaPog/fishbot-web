// Вкладка «Отзыв»: разметка, действия и обработчики.
// Модуль без сборки: получает общий app из core и возвращает свои функции.

export function createFeedbackTab(app) {
    const { SUPABASE_READY, client, FEEDBACK_MIN_CHARS, FEEDBACK_MAX_CHARS, FEEDBACK_MIN_WORDS, shortError, state, el, currentChannel, toast } = app;

    function feedbackWordCount(text) {
        return String(text || '').trim().split(/\s+/).filter(Boolean).length;
    }

    function updateFeedbackCounter() {
        const input = el('feedback-message');
        const counter = el('feedback-counter');
        if (!input || !counter) return;
        const length = input.value.length;
        counter.textContent = `${length} / ${FEEDBACK_MAX_CHARS}`;
        counter.classList.toggle('limit', length >= FEEDBACK_MAX_CHARS);
    }

    function renderFeedback() {
        const channel = currentChannel();
        const form = el('feedback-form');
        const unavailable = el('feedback-unavailable');
        const caption = el('feedback-channel-caption');
        const allowed = Boolean(state.session && !state.demo && channel && SUPABASE_READY && client);

        if (caption) caption.textContent = channel ? `Канал: ${channel.displayName}` : 'Канал не выбран';
        if (form) form.hidden = !allowed;
        if (unavailable) {
            unavailable.hidden = allowed;
            if (!allowed) {
                unavailable.textContent = !state.session
                    ? 'Отзыв можно оставить только после входа через Twitch.'
                    : (!channel ? 'Сначала выберите канал, на котором играете.' : 'Отзыв сейчас недоступен.');
            }
        }
        updateFeedbackCounter();
    }

    async function submitFeedback() {
        const channel = currentChannel();
        const input = el('feedback-message');
        const status = el('feedback-status');
        const button = el('btn-feedback-submit');
        const message = String(input ? input.value : '').trim();

        if (!state.session || state.demo) {
            toast('Отзыв можно оставить только после входа через Twitch');
            return;
        }
        if (!channel) {
            toast('Сначала выберите канал');
            return;
        }
        if (!message) {
            toast('Напишите отзыв');
            return;
        }
        if (message.length < FEEDBACK_MIN_CHARS) {
            toast(`Отзыв слишком короткий: минимум ${FEEDBACK_MIN_CHARS} символов`);
            return;
        }
        if (feedbackWordCount(message) < FEEDBACK_MIN_WORDS) {
            toast(`Отзыв слишком короткий: нужно минимум ${FEEDBACK_MIN_WORDS} слова`);
            return;
        }
        if (!SUPABASE_READY || !client) {
            toast('Отзыв временно недоступен. Попробуйте позже.');
            return;
        }

        if (button) button.disabled = true;
        if (status) {
            status.textContent = 'Отправляем…';
            status.className = 'status-msg';
        }

        try {
            const { error } = await client.rpc('submit_player_feedback', {
                p_channel_id: Number(channel.id),
                p_message: message
            });
            if (error) throw error;

            if (input) input.value = '';
            updateFeedbackCounter();
            if (status) {
                status.textContent = 'Отзыв отправлен. Спасибо!';
                status.className = 'status-msg success';
            }
            toast('Спасибо! Отзыв отправлен.');
        } catch (error) {
            console.error(error);
            if (status) {
                status.textContent = shortError(error);
                status.className = 'status-msg error';
            }
            toast(`Не удалось отправить отзыв: ${shortError(error)}`);
        } finally {
            if (button) button.disabled = false;
        }
    }


    return { feedbackWordCount, updateFeedbackCounter, renderFeedback, submitFeedback };
}
