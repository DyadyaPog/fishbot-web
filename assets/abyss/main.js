/* Бездна: запуск и внешнее API (window.Abyss).
   Модули сцены лежат рядом и подключаются в index.html по порядку:
     audio.js   — звук (Kit.audio, Kit.AbyssAudio);
     textures.js — процедурные текстуры и модели (Kit.createTextures и др.);
     postfx.js  — эффекты камеры (Kit.AbyssCameraPostFX);
     scene.js   — сама сцена (Kit.HorrorAbyssScene, после старта — Kit.scene);
     main.js    — этот файл: Phaser.Game, вкладки, цикл кадров, window.Abyss.
   window.Abyss: setActive(bool), setMuted(bool), __debug(). */
(function () {
    'use strict';

    const Kit = window.AbyssKit;
    const audio = Kit.audio;

    const canvas = document.getElementById('abyss-canvas');
    let game = null;
    let active = false;
    let enabled = true;

    function currentScene() {
        return Kit.scene || null;
    }

    // Разблокировка Web Audio при первом клике, касании или нажатии клавиши
    function handleFirstGesture() {
        if (active) audio.unlockAndPlay();
    }
    window.addEventListener('pointerdown', handleFirstGesture, { passive: true });
    window.addEventListener('keydown', handleFirstGesture, { passive: true });

    /* ------------------------------------------------------------------ */
    /* Инициализация и API                                                 */
    /* ------------------------------------------------------------------ */

    function ensureGame() {
        if (game || !canvas || !window.Phaser) return;
        let webgl = false;
        try {
            const probe = document.createElement('canvas');
            webgl = Boolean(probe.getContext('webgl') || probe.getContext('experimental-webgl'));
        } catch (error) {
            webgl = false;
        }
        try {
            game = new window.Phaser.Game({
                type: webgl ? window.Phaser.WEBGL : window.Phaser.CANVAS,
                canvas,
                width: Math.max(320, window.innerWidth || 1280),
                height: Math.max(240, window.innerHeight || 720),
                backgroundColor: '#000000',
                pixelArt: false,
                pipeline: { AbyssCameraPostFX: Kit.AbyssCameraPostFX },
                scale: {
                    mode: window.Phaser.Scale.NONE,
                    autoCenter: window.Phaser.Scale.NO_CENTER
                },
                fps: {
                    limit: 60,
                    target: 60,
                    min: 5,
                    forceSetTimeOut: false,
                    deltaHistory: 10
                },
                render: {
                    antialias: true,
                    antialiasGL: true,
                    roundPixels: false,
                    powerPreference: 'low-power'
                },
                scene: [Kit.HorrorAbyssScene]
            });
        } catch (error) {
            console.warn('[Бездна] Phaser не запустился:', error && error.message);
            game = null;
        }
    }

    function resizeGame() {
        if (!game) return;
        const width = Math.max(320, window.innerWidth || 1280);
        const height = Math.max(240, window.innerHeight || 720);
        if (Math.abs(game.scale.width - width) > 1 || Math.abs(game.scale.height - height) > 1) {
            game.scale.resize(width, height);
        }
    }

    // Единая точка управления циклом кадров: сцена работает только когда
    // вкладка «Бездна» активна и вкладка браузера видима.
    function syncLoop() {
        if (!game || !game.loop) return;
        const shouldRun = active && document.visibilityState !== 'hidden';
        if (shouldRun) {
            if (!game.loop.running) game.loop.wake();
        } else {
            game.loop.sleep();
        }
    }

    // Сторож цикла кадров: если вкладка видима и активна, а кадры не идут
    // (цикл уснул из-за гонки событий видимости или оборвался после ошибки),
    // перезапускает его. Без этого сцена могла зависнуть навсегда, а звук продолжал играть.
    let watchdogTimer = null;
    let lastFrame = -1;
    let stalledChecks = 0;

    function startWatchdog() {
        if (watchdogTimer) return;
        watchdogTimer = window.setInterval(() => {
            if (!game || !game.loop) return;
            if (!active || document.visibilityState === 'hidden') {
                lastFrame = -1;
                stalledChecks = 0;
                return;
            }
            const frame = game.loop.frame;
            if (frame === lastFrame) {
                stalledChecks++;
                if (stalledChecks >= 3) {
                    stalledChecks = 0;
                    try {
                        game.loop.sleep();
                        game.loop.wake();
                    } catch (error) {
                        console.warn('[Бездна] не удалось перезапустить цикл кадров:', error);
                    }
                }
            } else {
                lastFrame = frame;
                stalledChecks = 0;
            }
        }, 1000);
    }

    const api = {
        available: Boolean(window.Phaser),
        setEnabled(value) {
            enabled = Boolean(value);
            if (!enabled) {
                active = false;
                audio.setActive(false);
                if (game && game.loop) game.loop.sleep();
                if (canvas) canvas.style.display = 'none';
            } else {
                if (canvas) canvas.style.display = '';
            }
        },
        setActive(value) {
            if (!enabled && value) return;
            active = Boolean(value);
            audio.setActive(active);
            // Баннер аппаратного ускорения скрываем на вкладке «Бездна»
            const banner = document.getElementById('hw-accel-banner');
            if (banner) banner.style.display = active ? 'none' : '';
            if (active) {
                ensureGame();
                resizeGame();
                // Дисклеймер может появиться только после создания сцены Phaser,
                // поэтому ждём её готовности (с ограничением попыток).
                let disclaimerTries = 0;
                const tryResetDisclaimer = () => {
                    if (Kit.scene && typeof Kit.scene.resetDisclaimer === 'function') {
                        Kit.scene.resetDisclaimer();
                    } else if (disclaimerTries < 20) {
                        disclaimerTries++;
                        setTimeout(tryResetDisclaimer, 50);
                    }
                };
                tryResetDisclaimer();
                audio.unlockAndPlay();
                startWatchdog();
                syncLoop();
                // Сцена сразу забирает фокус: кнопка меню теряет фокус,
                // и меню скрывается само, без движения мыши.
                const focused = document.activeElement;
                if (focused && typeof focused.blur === 'function') focused.blur();
                if (canvas && typeof canvas.focus === 'function') {
                    try { canvas.focus({ preventScroll: true }); } catch (error) { /* старые браузеры */ }
                }
            } else {
                if (game && game.loop) game.loop.sleep();
            }
        },
        setMuted(value) {
            audio.setMuted(value);
        },
        __debug() {
            const scene = currentScene();
            return {
                available: Boolean(window.Phaser),
                game: Boolean(game),
                active,
                audioState: audio.ctx ? audio.ctx.state : 'uninitialized',
                muted: audio.muted,
                volume: audio.volume,
                scene: Boolean(scene),
                renderer: game ? game.renderer.type : null,
                postFx: scene ? Boolean(scene.camFX) : null,
                size: scene ? [scene.scale.width, scene.scale.height] : null,
                depth: scene ? scene.lastDepth : null,
                horrors: scene ? scene.horrors.length : null,
                midObjects: scene && scene.midObjects ? scene.midObjects.length : null,

                lineJitter: scene && scene.camFX ? scene.camFX.lineJitter : null,
                loopRunning: game && game.loop ? game.loop.running : null,
                frame: game && game.loop ? game.loop.frame : null,
                updateErrors: scene ? scene.updateErrors : null
            };
        }
    };

    window.Abyss = api;

    document.addEventListener('visibilitychange', () => {
        audio.updateVolumeState();
        syncLoop();
    });

    window.addEventListener('focus', syncLoop);
    window.addEventListener('pageshow', syncLoop);
    document.addEventListener('resume', syncLoop);

    window.addEventListener('resize', () => {
        if (active) resizeGame();
    });
})();
