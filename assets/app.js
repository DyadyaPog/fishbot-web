// Точка входа кабинета: модули без сборки, порядок задаёт core.
//
// Версия из URL (?v=) переходит в адрес каждого импорта. После обновления
// браузер запрашивает новый граф модулей и не смешивает старые и новые файлы.

const version = new URL(import.meta.url).search;

const loadCore = (query) => import(`./modules/core.js${query}`);

function isStaleModuleError(error) {
    /* Только сбой загрузки модуля или пропавший экспорт. Обычная ошибка
       синтаксиса в коде не лечится повтором и не должна запускать его. */
    const message = String(error && error.message || '');
    return /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed|does not provide an export/i
        .test(message);
}

try {
    await loadCore(version);
} catch (error) {
    let failure = error;
    if (isStaleModuleError(error)) {
        // Старый кэш мог отдать часть модулей прежней версии. Повторяем с новым
        // ключом: все файлы загрузятся заново и согласованно.
        console.warn('Повторная загрузка модулей без старого кэша:', error.message);
        try {
            await loadCore(`?v=${Date.now()}`);
            failure = null;
        } catch (retryError) {
            failure = retryError;
        }
    }
    if (failure) {
        console.error('Кабинет не загрузился:', failure);
        document.body.classList.remove('auth-pending');
        const main = document.querySelector('main');
        if (main) {
            const notice = document.createElement('div');
            notice.className = 'notice';
            notice.textContent = 'Не удалось загрузить кабинет. Обновите страницу.';
            main.prepend(notice);
        }
    }
}
