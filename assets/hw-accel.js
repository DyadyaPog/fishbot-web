(function () {
    function checkHwAccel() {
        let canvas = document.createElement('canvas');
        let gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
        if (!gl) return false;
        const swRe = /swiftshader|software|llvmpipe|mesa|basic render/i;
        let ext = gl.getExtension('WEBGL_debug_renderer_info');
        let renderer = '', vendor = '';
        if (ext) {
            renderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
            vendor = String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) || '');
        } else {
            renderer = String(gl.getParameter(gl.RENDERER) || '');
            vendor = String(gl.getParameter(gl.VENDOR) || '');
        }
        return !swRe.test(renderer) && !swRe.test(vendor);
    }

    window.checkHwAccel = checkHwAccel;

    async function showHwBanner() {
        if (checkHwAccel()) return;
        if (document.getElementById('hw-accel-banner')) return;

        const ua = navigator.userAgent;
        const isRu = (navigator.language || '').toLowerCase().startsWith('ru');
        let isBrave = false;
        try { if (navigator.brave) isBrave = await navigator.brave.isBrave(); } catch (e) { isBrave = false; }

        const configs = [
            { match: () => ua.includes('YaBrowser/'), display: isRu ? 'browser://settings/?search=ускорение' : 'browser://settings/system', copy: isRu ? 'browser://settings/?search=%D1%83%D1%81%D0%BA%D0%BE%D1%80%D0%B5%D0%BD%D0%B8%D0%B5' : 'browser://settings/system' },
            { match: () => ua.includes('Edg/'), display: isRu ? 'edge://settings/?search=ускорение' : 'edge://settings/?search=acceleration', copy: isRu ? 'edge://settings/?search=%D1%83%D1%81%D0%BA%D0%BE%D1%80%D0%B5%D0%BD%D0%B8%D0%B5' : 'edge://settings/?search=acceleration' },
            { match: () => ua.includes('OPR/') || ua.includes('Opera'), display: 'opera://settings/system', copy: 'opera://settings/system' },
            { match: () => isBrave || ua.includes('Brave'), display: isRu ? 'brave://settings/?search=ускорение' : 'brave://settings/?search=acceleration', copy: isRu ? 'brave://settings/?search=%D1%83%D1%81%D0%BA%D0%BE%D1%80%D0%B5%D0%BD%D0%B8%D0%B5' : 'brave://settings/?search=acceleration' },
            { match: () => ua.includes('Vivaldi/'), display: 'vivaldi://settings/webpages/', copy: 'vivaldi://settings/webpages/' },
            { match: () => ua.includes('Atom/'), display: 'atom://settings/system', copy: 'atom://settings/system' },
            { match: () => ua.includes('Firefox/'), display: 'about:preferences#general', copy: 'about:preferences#general' },
            { match: () => ua.includes('Safari/') && !ua.includes('Chrome/') && !ua.includes('Chromium/'), isSafari: true },
            { match: () => ua.includes('Chrome/') || ua.includes('Chromium/'), display: isRu ? 'chrome://settings/?search=ускорение' : 'chrome://settings/?search=acceleration', copy: isRu ? 'chrome://settings/?search=%D1%83%D1%81%D0%BA%D0%BE%D1%80%D0%B5%D0%BD%D0%B8%D0%B5' : 'chrome://settings/?search=acceleration' }
        ];

        const current = configs.find(item => item.match()) || { display: 'chrome://settings/system', copy: 'chrome://settings/system' };

        const banner = document.createElement('div');
        banner.id = 'hw-accel-banner';
        banner.style.cssText = 'position:fixed;top:0;left:0;right:0;background:#c23a3a;color:#fff;padding:10px 16px;text-align:center;z-index:9999;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;font-size:14px;line-height:1.4;display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:center;';

        const span1 = document.createElement('span');
        span1.textContent = 'Аппаратное ускорение: выключено — производительность снижена. ';
        banner.appendChild(span1);

        if (current.isSafari) {
            const span2 = document.createElement('span');
            span2.textContent = 'Откройте в меню браузера: Safari → Настройки → Дополнения.';
            banner.appendChild(span2);
        } else {
            const span2 = document.createElement('span');
            span2.textContent = 'Скопируйте ссылку и перейдите по ней:';
            banner.appendChild(span2);

            const link = document.createElement('span');
            link.textContent = current.display;
            link.title = 'Нажмите, чтобы скопировать';
            link.style.cssText = 'text-decoration:underline;cursor:pointer;font-weight:500;user-select:all;margin-left:4px;';
            link.addEventListener('click', () => {
                navigator.clipboard.writeText(current.copy).then(() => {
                    link.textContent = '✓ Скопировано! Вставьте в адресную строку';
                    setTimeout(() => { link.textContent = current.display; }, 2200);
                }).catch(() => {
                    const range = document.createRange();
                    range.selectNodeContents(link);
                    const sel = window.getSelection();
                    sel.removeAllRanges();
                    sel.addRange(range);
                });
            });
            banner.appendChild(link);
        }

        document.body.appendChild(banner);
    }

    if (document.readyState === 'loading') {
        window.addEventListener('DOMContentLoaded', () => { showHwBanner(); }, { once: true });
    } else {
        showHwBanner();
    }
})();