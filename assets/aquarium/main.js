/* Аквариум кабинета: рыбы фоном за интерфейсом и интерактивная сцена на вкладке.
 *
 * Модуль ничего не знает о Supabase: app.js передаёт готовые строки через
 * Aquarium.setFish(), а сюда приходит только то, что нужно для отрисовки.
 * Картинок пока нет — тело рыбы рисуется процедурной заглушкой и тонируется
 * по редкости. Позже её место займёт rope-спрайт из assets/fish-sprites.
 */
(function () {
    'use strict';

    const STORAGE_BASE = 'https://early-river-7421.a.tuna.free/storage/v1/object/public';
    function imagesVersion() {
        try {
            const cfg = (typeof window !== 'undefined') ? window.FISHBOT_CONFIG : null;
            const v = cfg && Number(cfg.imagesVersion);
            return Number.isFinite(v) && v > 0 ? v : 6;
        } catch (e) { return 6; }
    }
    function toStorageUrl(path) {
        const v = imagesVersion();
        if (!path) return null;
        const s = String(path).trim();
        if (/^https?:\/\//i.test(s)) {
            // Уже полный URL — оставляем как есть (с версией, если её нет).
            return /\?v=/i.test(s) ? s : `${s}?v=${v}`;
        }
        /* Локальный путь из репозитория (демо): отдаём как есть, без Storage. */
        if (/^assets\//i.test(s)) return s + (/[?]v=/.test(s) ? '' : '?v=' + v);
        const m = /(?:^|[\/])fish-sprites[\/]([^\/]+)$/i.exec(s);
        if (m) return `${STORAGE_BASE}/fish-sprites/${m[1]}?v=${v}`;
        // Неизвестный относительный путь — не тянем из гита.
        return null;
    }

    // IndexedDB cache for fish sprites (общий с кабинетом: FishImageCache/images).
    const FISH_IMAGE_DB = 'FishImageCache';
    const FISH_IMAGE_STORE = 'images';
    function openFishImageDB() {
        return new Promise((resolve) => {
            if (typeof indexedDB === 'undefined') { resolve(null); return; }
            const req = indexedDB.open(FISH_IMAGE_DB, 1);
            req.onupgradeneeded = () => {
                const db = req.result;
                if (!db.objectStoreNames.contains(FISH_IMAGE_STORE)) db.createObjectStore(FISH_IMAGE_STORE);
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => resolve(null);
        });
    }
    async function getCachedImage(url) {
        try {
            const db = await openFishImageDB();
            if (!db) return null;
            return await new Promise((resolve) => {
                const tx = db.transaction(FISH_IMAGE_STORE, 'readonly');
                const store = tx.objectStore(FISH_IMAGE_STORE);
                const r = store.get(url);
                r.onsuccess = () => resolve(r.result || null);
                r.onerror = () => resolve(null);
            });
        } catch (e) { return null; }
    }
    function setCachedImage(url, blob) {
        try {
            openFishImageDB().then((db) => {
                if (!db) return;
                const tx = db.transaction(FISH_IMAGE_STORE, 'readwrite');
                tx.objectStore(FISH_IMAGE_STORE).put(blob, url);
            });
        } catch (e) { /* ignore */ }
    }
    async function getCachedSpriteUrl(url) {
        if (!url) return null;
        let blob = await getCachedImage(url);
        if (!blob) {
            try {
                const res = await fetch(url);
                if (!res.ok) throw new Error('sprite');
                blob = await res.blob();
                setCachedImage(url, blob);
            } catch (e) { return null; }
        }
        try { return URL.createObjectURL(blob); }
        catch (e) { return url; }
    }

    /* Защитный потолок сцены: реальный предел приходит из базы через setFish. */
    const MAX_FISH = 100;
    const SEGMENTS = 12;

    const RARITY_COLORS = {
        common: 0x94a3b8,
        uncommon: 0x22c55e,
        rare: 0x3b82f6,
        epic: 0xa855f7,
        legendary: 0xeab308,
        mythic: 0xf472b6,
        hidden: 0xe2e8f0,
        trash: 0x475569,
        treasure: 0xfbbf24
    };

    const RARITY_NAMES = {
        common: 'обычная', uncommon: 'необычная', rare: 'редкая',
        epic: 'эпическая', legendary: 'легендарная', mythic: 'мифическая',
        hidden: 'тайная', trash: 'мусор', treasure: 'сокровище'
    };

    /* Профили поведения. fish_type из базы — id профиля; пока колонка пуста,
       тип выводится из item_id и редкости (см. inferProfile). */
    const PROFILES = {
        surface: {
            depth: [0.04, 0.26], cruise: 78, burst: 310, turn: 2.8,
            wander: 0.75, curiosity: 100, fear: 155, schooling: 0.55,
            tailHz: 2.0, amp: 0.05
        },
        midwater: {
            depth: [0.25, 0.7], cruise: 58, burst: 240, turn: 2.1,
            wander: 0.65, curiosity: 115, fear: 135, schooling: 0.7,
            tailHz: 1.25, amp: 0.055
        },
        bottom: {
            depth: [0.68, 0.94], cruise: 38, burst: 180, turn: 1.5,
            wander: 0.5, curiosity: 75, fear: 120, schooling: 0.3,
            tailHz: 0.85, amp: 0.05
        },
        predator: {
            depth: [0.2, 0.82], cruise: 100, burst: 560, turn: 1.9,
            wander: 0.5, curiosity: 150, fear: 90, schooling: 0,
            tailHz: 1.0, amp: 0.06
        },
        ambush: {
            depth: [0.55, 0.9], cruise: 28, burst: 440, turn: 1.4,
            wander: 0.35, curiosity: 120, fear: 80, schooling: 0,
            tailHz: 0.7, amp: 0.045
        },
        eel: {
            depth: [0.45, 0.95], cruise: 46, burst: 220, turn: 2.0,
            wander: 0.6, curiosity: 90, fear: 150, schooling: 0.15,
            tailHz: 1.4, amp: 0.09
        },
        drift: {
            depth: [0.3, 0.9], cruise: 19, burst: 100, turn: 0.9,
            wander: 0.45, curiosity: 55, fear: 70, schooling: 0.1,
            tailHz: 0.55, amp: 0.04
        },
        /* Медузоподобные: голова сверху, щупальца снизу; спрайт не
           поворачивается по курсу, а медленно пульсирует. */
        jelly: {
            depth: [0.18, 0.86], cruise: 22, burst: 85, turn: 0.8,
            wander: 0.4, curiosity: 60, fear: 85, schooling: 0.25,
            tailHz: 0.5, amp: 0.05
        }
    };

    /* Трофейные профили приходят из contract.js (сгенерирован из
       fishBot/src/config/aquarium-trophy-types.js). Новый trophy_* тип
       не требует правок этого файла. */
    function trophyRule(type) {
        const contract = (typeof window !== 'undefined') && window.FISHBOT_CONTRACT;
        const types = contract && contract.aquariumTrophyTypes;
        const rule = types && typeof types === 'object' ? types[type] : null;
        return rule && rule.profile ? rule.profile : null;
    }

    function profileOf(type) {
        if (!type) return null;
        return PROFILES[type] || trophyRule(type);
    }

    const PREDATOR_WORDS = /(pike|zander|asp|garfish|barracuda|tuna|shark|perch)/;
    const EEL_WORDS = /(eel)/;
    const BOTTOM_WORDS = /(catfish|burbot|sturgeon|flounder|blobfish|crab|lobster)/;
    const SURFACE_WORDS = /(bleak|roach|chub|vendace|smelt|sabrefish)/;
    const JELLY_WORDS = /(jelly|medusa|медуз)/;
    const DRIFT_WORDS = /(abyss|leviathan|octopus|walker|celestial)/;

    const state = {
        mode: 'background',
        /* Пауза, пока открыта вкладка «Бездна»: цикл Phaser спит. */
        paused: false,
        rows: [],
        limit: MAX_FISH,
        highlightId: null,
        onHover: null
    };

    const canvas = document.getElementById('aquarium-canvas');
    const stage = document.getElementById('aquarium-stage');
    let game = null;
    let scene = null;
    let booted = false;

    function normalizeRow(row) {
        const id = String(row && row.id != null ? row.id : '');
        const itemId = String((row && row.itemId) || (row && row.item_id) || '');
        const rarity = String((row && row.rarity) || 'common').toLowerCase();
        return {
            id: id || `${itemId}-${Math.random().toString(36).slice(2, 8)}`,
            itemId,
            fishType: (row && (row.fishType || row.fish_type)) || null,
            unique: Boolean(row && (row.unique || row.is_unique)),
            spritePath: (row && (row.spritePath || row.sprite_path)) || null,
            name: String((row && row.name) || itemId || 'Рыба'),
            rarity,
            weight: Number(row && row.weight) || 0,
            minWeight: Number(row && (row.minWeight || row.min_weight)) || 0,
            maxWeight: Number(row && (row.maxWeight || row.max_weight)) || 0,
            caughtAt: (row && (row.caughtAt || row.created_at)) || null
        };
    }

    function inferProfile(row) {
        const type = String(row.fishType || '').trim().toLowerCase();
        const id = String(row.itemId || '').toLowerCase();
        /* Трофейный тип со своим профилем важнее проверки hidden/unique:
           иначе новый trophy_* перехватывался бы общим trophy_midwater. */
        if (type.startsWith('trophy') && profileOf(type)) return type;
        /* Старый донный трофей без fish_type в meta — по item_id. */
        if (type === 'trophy_bottom' || /(purrca|orca_cat|cat_whale)/.test(id)) return 'trophy_bottom';
        /* Тайная или уникальная рыба — трофей, даже если в meta старый тип. */
        if (row.unique || String(row.rarity || '').toLowerCase() === 'hidden') return 'trophy_midwater';
        if (profileOf(type)) return type;
        if (JELLY_WORDS.test(id) || /^(jelly|medusa)/.test(type)) return 'jelly';
        if (EEL_WORDS.test(id)) return 'eel';
        if (PREDATOR_WORDS.test(id)) return 'predator';
        if (BOTTOM_WORDS.test(id)) return 'bottom';
        if (SURFACE_WORDS.test(id)) return 'surface';
        if (DRIFT_WORDS.test(id)) return 'drift';
        if (row.rarity === 'mythic' || row.rarity === 'legendary') return 'ambush';
        if (row.rarity === 'common') return 'midwater';
        return 'midwater';
    }

    function weightRatio(row) {
        const weight = Math.max(0, Number(row && row.weight) || 0);
        const minWeight = Math.max(0, Number(row && (row.minWeight || row.min_weight)) || 0);
        const maxWeight = Math.max(0, Number(row && (row.maxWeight || row.max_weight)) || 0);
        if (maxWeight > minWeight) {
            const t = Math.max(0, Math.min(1, (weight - minWeight) / (maxWeight - minWeight)));
            return Math.sqrt(t);
        }
        if (maxWeight > 0) return Math.max(0, Math.min(1, weight / maxWeight));
        return Math.sqrt(Math.max(0, Math.min(1, weight / 5000)));
    }

    function fishLength(row) {
        const bonus = { common: 0, uncommon: 6, rare: 12, epic: 20, legendary: 28, mythic: 36 }[row.rarity] || 0;
        const weight = Math.max(0, Number(row.weight) || 0);
        return Math.max(58, Math.min(148, 66 + bonus + Math.min(20, weight / 500)));
    }

    /* ------------------------------------------------------------------ */
    /* Мост для app.js                                                     */
    /* ------------------------------------------------------------------ */

    function ensureStageCanvas() {
        if (!canvas) return;
        if (state.mode === 'stage' && stage) {
            if (canvas.parentElement !== stage) stage.appendChild(canvas);
            canvas.classList.add('in-stage');
        } else {
            if (canvas.parentElement !== document.body) document.body.appendChild(canvas);
            canvas.classList.remove('in-stage');
        }
    }

    /* Scale.RESIZE сам следит только за окном: при переезде canvas в сцену
       размер задаём вручную, иначе сцена остаётся шире видимой области. */
    function resizeGameToHost() {
        if (!game) return;
        const host = state.mode === 'stage' && stage ? stage : document.body;
        const width = Math.max(320, Math.floor(host.clientWidth || window.innerWidth));
        const height = Math.max(240, Math.floor(host.clientHeight || window.innerHeight));
        const dpr = Math.max(1, window.devicePixelRatio || 1);
        const renderWidth = Math.floor(width * dpr);
        const renderHeight = Math.floor(height * dpr);
        if (Math.abs(game.scale.width - renderWidth) > 1 || Math.abs(game.scale.height - renderHeight) > 1) {
            game.scale.resize(renderWidth, renderHeight);
        }
    }

    function applyFpsLimit(mode) {
        if (!game || !game.loop) return;
        const stage = (mode == null ? state.mode : mode) === 'stage';
        const limit = stage ? 90 : 60;
        if (game.loop.raf) game.loop.raf.destroy();
        game.loop.stop();
        window.Phaser.Core.TimeStep.call(game.loop, game, {
            limit,
            target: limit,
            min: 5,
            forceSetTimeOut: false,
            deltaHistory: 10
        });
        game.loop.start(game.step.bind(game));
    }

    function ensureGame() {
        ensureStageCanvas();
        if (game || !canvas || !window.Phaser) return;
        const width = Math.max(320, canvas.clientWidth || window.innerWidth);
        const height = Math.max(240, canvas.clientHeight || window.innerHeight);
        /* AUTO не умеет определить окружение в некоторых встроенных браузерах,
           поэтому тип выбираем сами: rope требует WebGL, остальным хватает Canvas. */
        let webgl = false;
        try {
            const probe = document.createElement('canvas');
            webgl = Boolean(probe.getContext('webgl') || probe.getContext('experimental-webgl'));
        } catch (e) { webgl = false; }
        const dpr = Math.max(1, window.devicePixelRatio || 1);
        try {
            game = new window.Phaser.Game({
                type: webgl ? window.Phaser.WEBGL : window.Phaser.CANVAS,
                canvas,
                /* Рендерим в физических пикселях, а CSS-размер оставляем
                   логическим: иначе на DPR > 1 спрайты мылятся и дают лесенки. */
                width: Math.floor(width * dpr),
                height: Math.floor(height * dpr),
                transparent: true,
                pixelArt: false,
                mipmapFilter: 'LINEAR_MIPMAP_LINEAR',
                /* Размером управляем сами: canvas переезжает из body в сцену,
                   и ScaleManager с родителем из body оставил бы чужую ширину. */
                scale: {
                    mode: window.Phaser.Scale.NONE,
                    autoCenter: window.Phaser.Scale.NO_CENTER,
                    zoom: 1 / dpr
                },
                fps: {
                    limit: state.mode === 'stage' ? 90 : 60,
                    target: state.mode === 'stage' ? 90 : 60,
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
                scene: [AquariumScene]
            });
        } catch (error) {
            console.warn('[Аквариум] Phaser не запустился:', error && error.message);
            game = null;
        }
        if (game) requestAnimationFrame(resizeGameToHost);
        applyFpsLimit(state.mode);
    }

    function applyModeToScene() {
        if (!scene || !game) return;
        scene.setMode(state.mode);
        resizeGameToHost();
    }

    let enabled = true;
    const api = {
        available: Boolean(window.Phaser),
        setEnabled(value) {
            enabled = Boolean(value);
            if (!enabled) {
                state.paused = true;
                if (game && game.loop) game.loop.sleep();
                if (canvas) canvas.style.display = 'none';
            } else {
                if (canvas) canvas.style.display = '';
                state.paused = false;
                ensureGame();
                if (game && game.loop) {
                    try { game.loop.wake(); } catch (e) { console.warn('wake err', e); }
                }
            }
        },
        setFish(rows, limit) {
            if (!enabled) return;
            const value = Number(limit);
            state.limit = Number.isFinite(value) && value > 0
                ? Math.min(MAX_FISH, Math.floor(value))
                : MAX_FISH;
            const list = (Array.isArray(rows) ? rows : []).slice(0, state.limit).map(normalizeRow);
            state.rows = list;
            if (!list.length) {
                if (scene) scene.applyRows([]);
                return;
            }
            ensureGame();
            if (scene && booted) {
                scene.applyRows(list);
                applyModeToScene();
            }
        },
        setMode(mode) {
            state.mode = mode === 'stage' ? 'stage' : 'background';
            ensureStageCanvas();
            resizeGameToHost();
            applyModeToScene();
        },
        setPaused(paused) {
            state.paused = Boolean(paused);
            if (!game || !game.loop) return;
            if (state.paused || document.visibilityState === 'hidden') game.loop.sleep();
            else game.loop.wake();
        },
        highlight(id) {
            state.highlightId = id == null ? null : String(id);
            if (scene) scene.setListHighlight(state.highlightId);
        },
        focus(id) {
            if (scene) scene.focusFish(id == null ? null : String(id));
        },
        onHover(fn) {
            state.onHover = typeof fn === 'function' ? fn : null;
        },
        /* Ручной кадр для превью: скрытая вкладка ставит Phaser-цикл на паузу. */
        step(ms = 16) {
            if (game && game.loop && !game.loop.running) game.loop.step(performance.now(), ms);
            return Boolean(game);
        },
        __debug() {
            return {
                game: Boolean(game),
                booted,
                mode: state.mode,
                renderer: game ? game.renderer.type : null,
                scene: Boolean(scene),
                fish: scene ? scene.fish.length : 0,
                wakes: scene && scene.wakes ? scene.wakes.length : 0,
                highlight: state.highlightId,
                size: scene ? [scene.scale.width, scene.scale.height] : null,
                tank: scene ? scene.tank : null,
                positions: scene ? scene.fish.map((fish) => ({
                    id: fish.id, x: Math.round(fish.x), y: Math.round(fish.y),
                    cx: Math.round(fish.container.x), cy: Math.round(fish.container.y),
                    vx: Math.round(fish.vx), vy: Math.round(fish.vy),
                    trail: fish.trailPts ? fish.trailPts.length : 0,
                    visible: fish.container.visible,
                    bodyVisible: fish.body.visible,
                    bodyAlpha: fish.body.alpha,
                    bodySize: [Math.round(fish.body.width), Math.round(fish.body.height)],
                    bodyBounds: fish.body.getBounds ? (() => { const r = fish.body.getBounds(); return [Math.round(r.left - fish.container.x), Math.round(r.right - fish.container.x), Math.round(r.top - fish.container.y), Math.round(r.bottom - fish.container.y)]; })() : null,
                    scaleX: fish.container.scaleX,
                    rotation: Number(fish.container.rotation.toFixed(2)),
                    p0: fish.points && fish.points[0] ? [Math.round(fish.points[0].x), Math.round(fish.points[0].y)] : null,
                    pN: fish.points && fish.points[fish.points.length - 1] ? [Math.round(fish.points[fish.points.length - 1].x), Math.round(fish.points[fish.points.length - 1].y)] : null,
                    glow: fish.glow ? fish.glow.visible : null,
                    depth: Math.round(fish.container.depth)
                })) : []
            };
        }
    };

    window.Aquarium = api;

    /* ------------------------------------------------------------------ */
    /* Сцена                                                               */
    /* ------------------------------------------------------------------ */

    class AquariumScene extends window.Phaser.Scene {
        constructor() {
            super('aquarium');
            this.fish = [];
            this.byId = new Map();
            this.pairCooldown = new Map();
            this.hovered = null;
            this.listHighlight = null;
            this.draggingFish = null;
            this.lastPointerClient = null;
            this.mode = 'background';
            this.interactive = false;
            this.tank = { x: 0, y: 0, w: 800, h: 600 };
            this.pendingRows = null;
            this.failedSprites = new Set();
            this.reduced = window.matchMedia
                && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        }

        create() {
            scene = this;
            booted = true;
            this.makeTextures();
            this.makeAmbience();
            /* Общий слой для следов скорости: рисуем поверх воды, но под
               рыбами, чтобы линии уходили за хвост, а не поверх тела. */
            this.speedFx = this.add.graphics();
            this.speedFx.setDepth(1);
            this.speedFx.setBlendMode(window.Phaser.BlendModes.ADD);
            /* Размер сцены до создания рыб: иначе спавн идёт по дефолтным 800×600. */
            this.resizeTank();
            this.tooltip = document.getElementById('aquarium-tooltip');
            /* Страховка: если флаг завис в true из-за сбоя загрузки спрайтов,
               сбрасываем его, чтобы рыбы гарантированно отрисовались. */
            this._loadingSprites = false;
            this._pendingRows = null;
            this.applyRows(state.rows);
            this.setMode(state.mode);
            this.scale.on('resize', () => this.resizeTank());
            console.info('[Аквариум] сцена готова:', this.fish.length, 'рыб');

            this.input.on('pointermove', (pointer) => {
                this.lastPointerClient = { x: pointer.clientX, y: pointer.clientY };
                if (!this.interactive) return;
                this.fish.forEach((fish) => {
                    if (fish.dragging) {
                        fish.dragX = pointer.worldX;
                        fish.dragY = pointer.worldY;
                    }
                });
            });
            window.addEventListener('pointermove', (event) => {
                this.lastPointerClient = { x: event.clientX, y: event.clientY };
            });
            this.input.on('pointerup', () => this.endDrag());
            /* Не завершаем drag на gameout: курсор может выйти за canvas
               и вернуться, пока кнопка мыши всё ещё зажата. Завершение —
               только по отпусканию кнопки в любом месте окна. */
            const stopDrag = () => this.endDrag();
            window.addEventListener('pointerup', stopDrag);
            window.addEventListener('pointercancel', stopDrag);
            window.addEventListener('blur', stopDrag);

            document.addEventListener('visibilitychange', () => {
                if (!game) return;
                if (document.visibilityState === 'hidden' || state.paused) game.loop.sleep();
                else game.loop.wake();
            });
            if (state.paused) game.loop.sleep();
        }

        setMode(mode) {
            this.mode = mode === 'stage' ? 'stage' : 'background';
            this.interactive = this.mode === 'stage';
            applyFpsLimit(this.mode);
            this.fish.forEach((fish) => {
                if (!fish.zone) return;
                if (this.interactive) fish.zone.setInteractive({ useHandCursor: true });
                else fish.zone.disableInteractive();
            });
            if (!this.interactive) {
                this.endDrag();
                this.setHover(null);
                this.setListHighlight(null);
            }
            this.resizeTank();
        }

        resizeTank() {
            const w = Math.max(320, this.scale.width || 800);
            const h = Math.max(240, this.scale.height || 600);
            this.tank = { x: 8, y: 8, w: w - 16, h: h - 16 };
            this.fish.forEach((fish) => {
                fish.x = window.Phaser.Math.Clamp(fish.x, this.tank.x + 10, this.tank.x + this.tank.w - 10);
                fish.y = window.Phaser.Math.Clamp(fish.y, this.tank.y + 10, this.tank.y + this.tank.h - 10);
            });
        }

        setListHighlight(id) {
            this.listHighlight = id == null ? null : String(id);
        }

        focusFish(id) {
            const fish = id == null ? null : this.byId.get(String(id));
            if (!fish) return;
            fish.focusUntil = this.time.now + 1600;
        }

        async applyRows(rows) {
            /* Спрайты рыб грузятся лениво: если текстуры ещё нет, запускаем
               загрузчик и повторяем applyRows после complete. */
            /* Если спрайты ещё грузятся, не теряем новые строки: запоминаем
               последние и применим их после завершения загрузки. */
            if (this._loadingSprites) {
                this._pendingRows = rows;
                return;
            }
            this._loadingSprites = true;
            try {
                const toLoad = [];
                for (const row of (rows || [])) {
                    const itemId = String((row && (row.itemId || row.item_id)) || '');
                    const rawSprite = (row && (row.spritePath || row.sprite_path)) || (itemId ? `fish-sprites/${itemId}.webp` : null);
                    const spritePath = rawSprite ? toStorageUrl(rawSprite) : null;
                    const key = itemId ? `aqua-sprite-${itemId}` : null;
                    if (key && spritePath && !this.textures.exists(key) && !this.failedSprites.has(key)) {
                        let cachedUrl = null;
                        try { cachedUrl = await getCachedSpriteUrl(spritePath); } catch (e) { cachedUrl = null; }
                        if (cachedUrl) toLoad.push({ key, url: cachedUrl });
                    }
                }
                const unique = [...new Map(toLoad.map((item) => [item.key, item])).values()];
                if (!unique.length) {
                    this._loadingSprites = false;
                } else {
                    unique.forEach((item) => this.load.image(item.key, item.url));
                    this._pendingRows = rows;
                    const revokeUrls = unique.map((i) => i.url).filter((u) => /^blob:/i.test(u));
                    this.load.on('loaderror', (file) => { this.failedSprites.add(file.key); }, this);
                    this.load.once('complete', () => {
                        revokeUrls.forEach((u) => { try { URL.revokeObjectURL(u); } catch (e) {} });
                        const pending = this._pendingRows;
                        this._pendingRows = null;
                        this._loadingSprites = false;
                        if (pending) this.applyRows(pending);
                    });
                    this.load.start();
                    return;
                }
            } catch (error) {
                console.warn('[Аквариум] applyRows:', error && error.message);
                this._loadingSprites = false;
            }

            const incoming = new Map((rows || []).map((row) => [String(row.id), row]));
            const kept = [];
            this.fish.forEach((fish) => {
                const row = incoming.get(fish.id);
                if (!row || row.itemId !== fish.itemId) {
                    fish.container.destroy(true);
                    if (fish.id === this.listHighlight) this.listHighlight = null;
                    return;
                }
                fish.name = row.name;
                fish.rarity = row.rarity;
                fish.fishType = row.fishType;
                fish.profile = profileOf(inferProfile(row)) || PROFILES.midwater;
                kept.push(fish);
            });
            this.fish = kept;
            this.byId = new Map(kept.map((fish) => [fish.id, fish]));

            incoming.forEach((row, id) => {
                if (this.byId.has(id)) return;
                this.fish.push(this.createFish(row));
            });
            this.resizeTank();
        }

        createFish(row) {
            /* Размер зависит от веса: чем тяжелее рыба и чем ближе её вес к
               максимальному для вида, тем больше L.*/
            const L = fishLength(row) * 0.8 * (0.8 + 0.5 * weightRatio(row));
            const profileName = inferProfile(row);
            const jelly = profileName === 'jelly';
            const profile = profileOf(profileName) || PROFILES.midwater;
            const trophy = profile.reactive === true;
            const walker = profile.isWalker === true;
            const radius = jelly ? L * 0.2 : L * 0.15;
            const x = window.Phaser.Math.Between(this.tank.x + 40, this.tank.x + this.tank.w - 40);
            /* Донный трофей сразу стоит на дне, а не падает сверху. */
            const y = walker
                ? this.tank.y + this.tank.h - L * 0.35 - 8
                : this.tank.y + this.tank.h * (profile.depth[0] + Math.random() * (profile.depth[1] - profile.depth[0]));
            const container = this.add.container(x, y);
            const rarity = RARITY_COLORS[row.rarity] ? row.rarity : 'common';
            const textureKey = jelly ? `aqua-jelly-${rarity}` : `aqua-fish-${rarity}`;
            const itemId = String(row.itemId || row.item_id || '');
            const rawSprite = (row && (row.spritePath || row.sprite_path)) || (itemId ? `fish-sprites/${itemId}.webp` : null);
            const spritePath = rawSprite ? toStorageUrl(rawSprite) : null;
            const spriteKey = itemId ? `aqua-sprite-${itemId}` : null;
            const hasSprite = Boolean(spriteKey && this.textures.exists(spriteKey));
            const webgl = this.game && this.game.renderer && this.game.renderer.type === window.Phaser.WEBGL;
            let body;
            let baseScaleX = 1;
            let baseScaleY = 1;
            let useRope = false;
            let useSprite = hasSprite;
            if (jelly) {
                if (hasSprite) {
                    body = this.add.image(0, 0, spriteKey).setOrigin(0.5, 0.5);
                    const scale = Math.max(0.05, (L * 1.35) / Math.max(1, body.height));
                    body.setScale(scale);
                    body.setAlpha(0.96);
                    container.add(body);
                    baseScaleX = body.scaleX;
                    baseScaleY = body.scaleY;
                } else {
                    body = this.add.image(0, 0, textureKey).setOrigin(0.5, 0);
                    body.setDisplaySize(L * 0.85, L * 1.55);
                    body.setAlpha(0.94);
                    container.add(body);
                    baseScaleX = body.scaleX;
                    baseScaleY = body.scaleY;
                }
            } else if (walker && hasSprite && webgl && this.add.rope) {
                /* Донный трофей: rope, чтобы задняя часть тела и хвост
                   изгибались независимо от передних лап. */
                body = this.add.rope(0, 0, spriteKey, null, SEGMENTS, true);
                const tex = this.textures.get(spriteKey).getSourceImage();
                const scale = Math.max(0.02, (L * 1.15) / Math.max(1, tex.width));
                body.setScale(scale);
                useRope = true;
                container.add(body);
            } else if (walker && hasSprite) {
                /* Canvas без WebGL: опора внизу у лап, чтобы существо не
                   проваливалось под дно и не отрывалось при наклоне. */
                body = this.add.image(0, 0, spriteKey).setOrigin(0.5, 0.9);
                const scale = Math.max(0.02, (L * 1.15) / Math.max(1, body.width));
                body.setScale(scale);
                baseScaleX = body.scaleX;
                baseScaleY = body.scaleY;
                container.add(body);
            } else if (hasSprite && webgl && this.add.rope) {
                /* Спрайт головой влево: rope растягивает текстуру по точкам
                   от головы слева к хвосту справа, поэтому изгиб непрерывный. */
                body = this.add.rope(0, 0, spriteKey, null, SEGMENTS, true);
                const tex = this.textures.get(spriteKey).getSourceImage();
                const scale = Math.max(0.02, L / Math.max(1, tex.width));
                body.setScale(scale);
                useRope = true;
                container.add(body);
            } else if (hasSprite) {
                body = this.add.image(0, 0, spriteKey).setOrigin(0.5, 0.5);
                const scale = Math.max(0.02, L / Math.max(1, body.width));
                body.setScale(scale);
                container.add(body);
            } else {
                /* Обычная рыба рисуется кривой линией тела, поэтому видно,
                   что она плывёт и гнётся, а не просто сдвигается картинка. */
                body = this.add.graphics();
                container.add(body);
            }

            let glow = null;
            if (jelly) {
                if (hasSprite) {
                    glow = this.add.image(0, 0, spriteKey).setOrigin(0.5, 0.5);
                    const scale = Math.max(0.05, (L * 1.35) / Math.max(1, glow.height));
                    glow.setScale(scale);
                    glow.setBlendMode(window.Phaser.BlendModes.ADD);
                    glow.setAlpha(0.2);
                    glow.setVisible(false);
                    container.add(glow);
                } else {
                    glow = this.add.image(0, 0, textureKey).setOrigin(0.5, 0);
                    glow.setDisplaySize(L * 0.85, L * 1.55);
                    glow.setBlendMode(window.Phaser.BlendModes.ADD);
                    glow.setAlpha(0.2);
                    glow.setVisible(false);
                    container.add(glow);
                }
            } else if (trophy && hasSprite) {
                /* Свечение трофея включается только на касание другой рыбы. */
                glow = this.add.image(0, 0, spriteKey).setOrigin(0.5, 0.5);
                const scale = Math.max(0.02, L / Math.max(1, glow.width));
                glow.setScale(scale);
                glow.setBlendMode(window.Phaser.BlendModes.ADD);
                glow.setAlpha(0);
                glow.setVisible(false);
                container.add(glow);
            } else {
                /* Свечение у обычных рыб не нужно: статичный силуэт поверх
                   изогнутого тела выглядел бы второй рыбой. */
                glow = null;
            }

            const zone = jelly
                ? this.add.zone(0, L * 0.5, L * 0.9, L * 1.2)
                : (walker
                    ? this.add.zone(0, -L * 0.25, L * 1.1, Math.max(40, L * 0.75))
                    : this.add.zone(0, 0, L, Math.max(34, L * 0.45)));
            zone.setOrigin(0.5);
            container.add(zone);

            const initialHeading = jelly ? 0 : (Math.random() < 0.5 ? 0 : Math.PI);
            const fish = {
                id: String(row.id),
                itemId: row.itemId,
                name: row.name,
                rarity: row.rarity,
                fishType: row.fishType,
                weight: row.weight,
                jelly,
                trophy,
                walker,
                walkState: 'walk',
                walkStateTimer: 2 + Math.random() * 3,
                stepPhase: Math.random() * Math.PI * 2,
                walkTilt: 0,
                focusWiggled: false,
                unique: Boolean(row.unique),
                reactUntil: 0,
                reactCooldown: 0,
                reactGlow: 0,
                baseScaleX,
                baseScaleY,
                useSprite,
                useRope,
                spriteKey: hasSprite ? spriteKey : null,
                profile,
                length: L,
                radius,
                invMass: 1 / (0.6 + L / 60),
                x,
                y,
                visualX: x,
                visualY: y,
                vx: (Math.random() - 0.5) * 30,
                vy: (Math.random() - 0.5) * 12,
                heading: initialHeading,
                facingRight: Math.cos(initialHeading) >= 0,
                turnVote: 0,
                turnHold: 0,
                turnCooldown: 0,
                phase: Math.random() * Math.PI * 2,
                lane: profile.depth[0] + Math.random() * (profile.depth[1] - profile.depth[0]),
                wanderTimer: 0,
                tx: x,
                ty: y,
                depthY: y,
                burstWait: 1 + Math.random() * 5,
                burstLeft: 0,
                pace: 1,
                speedGlow: 0,
                dragging: false,
                dragX: x,
                dragY: y,
                focusUntil: 0,
                hovered: false,
                container,
                body,
                glow,
                zone,
                points: this.makePoints(L),
                glowPoints: this.makePoints(L)
            };

            this.pickTarget(fish);
            zone.on('pointerover', () => {
                if (!this.interactive) return;
                this.setHover(fish);
            });
            zone.on('pointerout', () => {
                if (this.hovered === fish) this.setHover(null);
            });
            zone.on('pointerdown', (pointer) => {
                if (!this.interactive) return;
                this.startDrag(fish, pointer);
            });
            zone.on('pointerup', () => this.endDrag());
            if (this.interactive) zone.setInteractive({ useHandCursor: true });
            else zone.disableInteractive();

            return fish;
        }

        makePoints(length) {
            /* Спрайт рыбы — головой влево (как вырезан из коллекции), поэтому
               первая точка rope — голова в origin, дальше тело уходит влево. */
            const points = [];
            for (let i = 0; i <= SEGMENTS; i += 1) {
                const u = i / SEGMENTS; // 0 — голова, 1 — хвост
                points.push({ x: -length * u, y: 0 });
            }
            return points;
        }

        startDrag(fish, pointer) {
            this.endDrag();
            this.draggingFish = fish;
            this.lastPointerClient = { x: pointer.clientX, y: pointer.clientY };
            /* Перетаскивание — не рывок: сбрасываем ускорение и хвост. */
            fish.burstLeft = 0;
            fish.burstWait = 2.5 + Math.random() * 5.5;
            fish.speedGlow = 0;
            fish.pace = 1;
            fish.dragging = true;
            fish.dragX = pointer.worldX;
            fish.dragY = pointer.worldY;
            fish.vx = 0;
            fish.vy = 0;
            if (fish.walker) {
                /* Клик по существу — «дрыганье» на 2 секунды после отпускания. */
                fish.walkState = 'wiggle';
                fish.walkStateTimer = 2.0;
                fish.focusUntil = this.time.now + 2000;
                fish.focusWiggled = true;
            }
            fish.container.depth = 10000;
            this.ripple(pointer.worldX, pointer.worldY);
            this.setHover(fish);
        }

        endDrag() {
            /* Если зажатую рыбу отпустили над списком инвентаря, убираем её
               из аквариума, а не даём ей рывок. */
            const dragged = this.draggingFish;
            this.draggingFish = null;
            let overInventory = false;
            if (dragged && dragged.dragging && this.lastPointerClient) {
                try {
                    const node = document.elementFromPoint(
                        this.lastPointerClient.x,
                        this.lastPointerClient.y
                    );
                    overInventory = !!(node && node.closest &&
                        node.closest('#aquarium-bag-list, .aquarium-bag-list'));
                } catch (e) {
                    overInventory = false;
                }
            }
            if (dragged && dragged.dragging && overInventory) {
                dragged.dragging = false;
                window.dispatchEvent(new CustomEvent(
                    'aquarium-scene-drop-inventory',
                    { detail: { id: dragged.id } }
                ));
                return;
            }
            this.fish.forEach((fish) => {
                if (!fish.dragging) return;
                fish.dragging = false;
                if (fish.walker) {
                    /* Донный трофей не получает рывок: плавно опускается на дно. */
                    fish.vx = 0;
                    fish.vy = 0;
                    fish.burstLeft = 0;
                    const wiggleLeft = Math.max(0, fish.focusUntil - this.time.now);
                    if (wiggleLeft > 0) {
                        fish.walkState = 'wiggle';
                        fish.walkStateTimer = wiggleLeft / 1000;
                    } else {
                        fish.walkState = 'walk';
                        fish.walkStateTimer = 1.2 + Math.random() * 1.8;
                    }
                    return;
                }
                const dx = fish.x - fish.dragX;
                const dy = fish.y - fish.dragY;
                const d = Math.hypot(dx, dy) || 1;
                fish.vx = dx / d * fish.profile.burst * 0.7;
                fish.vy = dy / d * fish.profile.burst * 0.7;
                fish.burstLeft = 0.5;
            });
        }

        ripple(x, y) {
            const ring = this.add.circle(x, y, 14, 0x9be8ff, 0);
            ring.setStrokeStyle(2, 0x9be8ff, 0.45);
            this.tweens.add({
                targets: ring,
                scale: 3.2,
                alpha: 0,
                duration: this.reduced ? 300 : 650,
                onComplete: () => ring.destroy()
            });
        }

        pickTarget(fish) {
            const insetX = Math.min(this.tank.w * 0.12, fish.length * 0.6 + 8);
            const insetY = Math.min(this.tank.h * 0.12, fish.length * (fish.jelly ? 0.6 : 0.45) + 8);
            const minDistance = Math.max(
                140,
                Math.min(fish.length * 2.6, Math.min(this.tank.w, this.tank.h) * 0.5)
            );
            /* Иногда цель лежит далеко за краем: рыба уходит за стекло и
               выныривает с другой стороны (см. applyBounds). */
            const crossing = Math.random() < 0.35;
            const beyond = fish.length + 8 + Math.min(160, this.tank.w * 0.2);
            let tx = fish.x;
            let ty = fish.y;
            for (let attempt = 0; attempt < 16; attempt += 1) {
                const depth = Math.max(0.04, Math.min(0.96,
                    fish.lane + (Math.random() - 0.5) * 0.3));
                const minY = this.tank.y + insetY;
                const maxY = this.tank.y + this.tank.h - insetY;
                tx = crossing
                    ? (Math.random() < 0.5
                        ? this.tank.x - beyond
                        : this.tank.x + this.tank.w + beyond)
                    : this.tank.x + insetX +
                        Math.random() * Math.max(20, this.tank.w - insetX * 2);
                ty = minY + (maxY - minY) * depth;
                if (Math.hypot(tx - fish.x, ty - fish.y) > minDistance) break;
            }
            fish.tx = tx;
            fish.ty = ty;
            fish.depthY = ty;
            fish.minDistance = minDistance;
            /* Дорога через край длиннее: даём на неё больше времени. */
            fish.wanderTimer = crossing ? 26 : 8 + Math.random() * 7;
        }

        setHover(fish) {
            const next = fish || null;
            if (this.hovered === next) {
                if (next) this.updateTooltip(next);
                return;
            }
            this.hovered = next;
            if (this.tooltip) {
                if (next) {
                    this.tooltip.hidden = false;
                    this.tooltip.textContent = `${next.name} · ${RARITY_NAMES[next.rarity] || next.rarity}`;
                    this.updateTooltip(next);
                } else {
                    this.tooltip.hidden = true;
                }
            }
            if (state.onHover) state.onHover(next ? next.id : null);
            if (next) this.bringToTop(next);
        }

        bringToTop(fish) {
            fish.container.depth = 9000;
        }

        updateTooltip(fish) {
            if (!this.tooltip || !fish || !game) return;
            const rect = game.canvas.getBoundingClientRect();
            const sx = rect.width / (this.scale.width || 1);
            const sy = rect.height / (this.scale.height || 1);
            this.tooltip.style.left = `${rect.left + fish.x * sx}px`;
            this.tooltip.style.top = `${rect.top + fish.y * sy - 34}px`;
        }

        update(time, delta) {
            if (!this.fish.length && !this.ambienceReady) return;
            const dt = Math.min(0.05, Math.max(0.001, delta / 1000));
            const pointer = this.input.activePointer;
            const pointerActive = this.interactive && pointer && pointer.withinGame;

            this.fish.forEach((fish) => this.updateFish(fish, dt, pointer, pointerActive, time));
            this.resolveCollisions();
            this.updateTrophyReactions(time);
            if (this.speedFx) this.speedFx.clear();
            this.fish.forEach((fish) => {
                this.applyBounds(fish);
                this.drawFish(fish, time, dt);
            });
            this.updateAmbience(dt, time);
            if (this.hovered) this.updateTooltip(this.hovered);
        }

        /* Ходьба по дну, остановки, развороты и «дрыганье» донного трофея. */
        updateWalkerFish(fish, dt, time) {
            const p = fish.profile;
            fish.burstLeft = 0;
            fish.speedGlow = 0;

            if (fish.dragging) {
                /* Тащим мышкой: та же логика, что у обычной рыбы. */
                const dx = fish.dragX - fish.x;
                const dy = fish.dragY - fish.y;
                const d = Math.hypot(dx, dy);
                if (d > 0.001) {
                    const speed = Math.min(1400, Math.max(0, d - 2) * 20);
                    const steer = Math.min(1, 30 * dt);
                    fish.vx += (dx / d * speed - fish.vx) * steer;
                    fish.vy += (dy / d * speed - fish.vy) * steer;
                } else {
                    const damp = Math.pow(0.0001, dt);
                    fish.vx *= damp;
                    fish.vy *= damp;
                }
                fish.x += fish.vx * dt;
                fish.y += fish.vy * dt;
                fish.heading = fish.facingRight ? 0 : Math.PI;
                return;
            }

            const floorY = this.tank.y + this.tank.h - fish.length * 0.35 - 8;
            /* Плавный спуск на дно после перетаскивания (~160 px/s). */
            if (fish.y < floorY) {
                fish.vy = 160;
                fish.y = Math.min(floorY, fish.y + fish.vy * dt);
                if (fish.y >= floorY) fish.vy = 0;
            } else {
                fish.y = floorY;
                fish.vy = 0;
            }

            fish.walkStateTimer -= dt;
            if (fish.walkStateTimer <= 0) {
                if (fish.walkState === 'walk') {
                    if (Math.random() < 0.10) {
                        fish.walkState = 'wiggle';
                        fish.walkStateTimer = 2.0 + Math.random() * 1.2;
                    } else {
                        fish.walkState = 'idle';
                        fish.walkStateTimer = 1.2 + Math.random() * 1.0;
                    }
                } else {
                    fish.walkState = 'walk';
                    fish.walkStateTimer = 2.5 + Math.random() * 2.5;
                    if (Math.random() < 0.45) fish.facingRight = !fish.facingRight;
                }
            }

            /* Клик, наведение или фокус запускают «дрыганье» на 2 секунды. */
            const poked = fish.focusUntil > time ||
                (this.interactive && (fish === this.hovered || fish.id === this.listHighlight));
            if (poked && !fish.focusWiggled) {
                fish.focusWiggled = true;
                fish.walkState = 'wiggle';
                fish.walkStateTimer = Math.max(fish.walkStateTimer, 2.0);
            } else if (!poked) {
                fish.focusWiggled = false;
            }

            const margin = Math.max(24, fish.length * 0.45);
            const leftEdge = this.tank.x + margin;
            const rightEdge = this.tank.x + this.tank.w - margin;
            if (fish.walkState === 'walk') {
                /* У стенки разворачиваемся, а не уходим за край. */
                if (rightEdge - leftEdge > 20) {
                    if (fish.x <= leftEdge && !fish.facingRight) fish.facingRight = true;
                    else if (fish.x >= rightEdge && fish.facingRight) fish.facingRight = false;
                }
                const targetVx = (fish.facingRight ? 1 : -1) * p.cruise;
                fish.vx += (targetVx - fish.vx) * Math.min(1, p.turn * dt);
                fish.heading = fish.facingRight ? 0 : Math.PI;
            } else {
                /* idle и wiggle: скорость по X плавно гаснет до нуля. */
                fish.vx *= Math.pow(0.0005, dt);
                fish.heading = fish.facingRight ? 0 : Math.PI;
            }

            fish.x += fish.vx * dt;
        }

        updateFish(fish, dt, pointer, pointerActive, time) {
            const p = fish.profile;
            if (fish.walker) {
                this.updateWalkerFish(fish, dt, time);
                return;
            }
            const noBurst = p.noBurst === true;
            const wasDragging = fish.dragging;
            fish.wanderTimer -= dt;
            /* Во время перетаскивания и у трофея рывки не планируются. */
            if (!wasDragging && !noBurst) fish.burstWait -= dt;
            if (!wasDragging && !noBurst && fish.burstWait <= 0) {
                fish.burstLeft = 0.7 + Math.random() * 1.2;
                fish.burstWait = 2.5 + Math.random() * 5.5;
            }
            if (wasDragging || noBurst) fish.burstLeft = 0;
            else fish.burstLeft = Math.max(0, fish.burstLeft - dt);
            fish.turnHold = Math.max(0, fish.turnHold - dt);
            fish.turnCooldown = Math.max(0, fish.turnCooldown - dt);

            /* Разгон — это рывок: в это время курс заморожен, иначе рыба
               разворачивается вместо того, чтобы просто ускориться. */
            const speedingActive = !wasDragging && fish.burstLeft > 0;

            /* Разгон и торможение — не мгновенная смена скорости: рыба
               набирает ход заметно быстрее, чем потом его теряет. */
            /* Максимальная скорость рывка — вдвое выше прежней: pace
               разгоняется до 3.8 вместо 1.9, крейсерская скорость та же. */
            const paceTarget = wasDragging ? 1 : (!noBurst && fish.burstLeft > 0 ? 3.8 : 1);
            const paceRate = paceTarget > fish.pace ? 3.4 : 0.75;
            fish.pace += (paceTarget - fish.pace) * Math.min(1, paceRate * dt);

            let ax = 0;
            let ay = 0;
            let dragDistance = 0;

            if (fish.dragging) {
                const dx = fish.dragX - fish.x;
                const dy = fish.dragY - fish.y;
                dragDistance = Math.hypot(dx, dy);
                const d = dragDistance || 1;
                ax = dx / d;
                ay = dy / d;
            } else {
                /* Блуждание к личной точке в своём горизонте. */
                const dx = fish.tx - fish.x;
                const dy = fish.ty - fish.y;
                const d = Math.hypot(dx, dy);
                if (d < fish.length * 1.5 || fish.wanderTimer <= 0) this.pickTarget(fish);
                if (d > 1) {
                    ax += dx / d * p.wander;
                    ay += dy / d * p.wander;
                }
                /* Не подплываем к цели вплотную: иначе рыба кружит вокруг
                   точки, которую сама выбрала, как вокруг носа. */
                const personal = (fish.minDistance || 180) * 0.7;
                if (d < personal) {
                    const push = (personal - d) / personal * 1.8;
                    ax -= dx / d * push;
                    ay -= dy / d * push;
                }

                /* Мягкая тяга к своему горизонту глубины. */
                ay += (fish.depthY - fish.y) / Math.max(90, this.tank.h * 0.25) * 0.55;

                /* Края: разворачиваемся заранее. */
                const margin = fish.length * 0.6 + 6;
                /* По горизонтали аквариум зациклен: рыба уходит за правый
                   край и появляется слева (и наоборот). Вертикальные края
                   по-прежнему мягко отталкивают. */
                if (fish.y < this.tank.y + margin) ay += 1.0;
                if (fish.y > this.tank.y + this.tank.h - margin) ay -= 1.0;

                /* Стая: только одинаковые рыбы. */
                if (p.schooling > 0) {
                    let cx = 0, cy = 0, vx = 0, vy = 0, sx = 0, sy = 0, n = 0;
                    this.fish.forEach((other) => {
                        if (other === fish || other.itemId !== fish.itemId) return;
                        const ox = other.x - fish.x;
                        const oy = other.y - fish.y;
                        const od = Math.hypot(ox, oy);
                        if (od > fish.length * 5 || od < 0.001) return;
                        cx += other.x; cy += other.y;
                        vx += other.vx; vy += other.vy;
                        sx -= ox / od / Math.max(20, od);
                        sy -= oy / od / Math.max(20, od);
                        n += 1;
                    });
                    if (n) {
                        const cohX = (cx / n - fish.x) / (fish.length * 2);
                        const cohY = (cy / n - fish.y) / (fish.length * 2);
                        ax += (cohX * 0.3 + (vx / n) / 160 * 0.25 + sx * 5.5) * p.schooling;
                        ay += (cohY * 0.3 + (vy / n) / 160 * 0.25 + sy * 5.5) * p.schooling;
                    }
                }

                /* Мягко расталкиваем всех рыб, не только свою стаю: иначе
                   они сбиваются в один клубок в одном углу. */
                let crowdX = 0, crowdY = 0, crowdN = 0;
                this.fish.forEach((other) => {
                    if (other === fish) return;
                    const ox = fish.x - other.x;
                    const oy = fish.y - other.y;
                    const od = Math.hypot(ox, oy);
                    const reach = fish.length * 1.9;
                    if (od < 0.001 || od > reach) return;
                    const force = 1 - od / reach;
                    crowdX += ox / od * force;
                    crowdY += oy / od * force;
                    crowdN += 1;
                });
                if (crowdN) {
                    ax += crowdX / crowdN * 2.4;
                    ay += crowdY / crowdN * 2.4;
                }

                /* Курсор: любопытство и личное пространство. */
                if (pointerActive) {
                    const dxc = pointer.worldX - fish.x;
                    const dyc = pointer.worldY - fish.y;
                    const dc = Math.hypot(dxc, dyc) || 1;
                    if (dc < p.fear) {
                        ax -= dxc / dc * (1 - dc / p.fear) * 2.2;
                        ay -= dyc / dc * (1 - dc / p.fear) * 2.2;
                    } else if (dc < p.curiosity) {
                        ax += dxc / dc * 0.35;
                        ay += dyc / dc * 0.2;
                    }
                }

                /* Перетаскиваемая рыба — препятствие. */
                this.fish.forEach((other) => {
                    if (!other.dragging || other === fish) return;
                    const ox = fish.x - other.x;
                    const oy = fish.y - other.y;
                    const od = Math.hypot(ox, oy) || 1;
                    if (od < other.length * 1.8) {
                        ax += ox / od * 1.4;
                        ay += oy / od * 1.4;
                    }
                });
            }

            /* Намерение курса берём из рулевого усилия, а не из фактической
               скорости: иначе рыба успевает поехать в новую сторону, пока
               спрайт ещё разворачивается. */
            const intentLen = Math.hypot(ax, ay);
            const intentAngle = intentLen > 0.0001
                ? Math.atan2(ay, ax)
                : Math.atan2(fish.vy, fish.vx);
            const intentHorizontal = Math.cos(intentAngle);
            const hasIntent = intentLen > 0.0001 && Math.abs(intentHorizontal) > 0.35;
            const intentRight = intentHorizontal >= 0;
            /* turnHold не даёт дёргаться туда-сюда сразу после разворота,
               но сам поворот начинается сразу по намерению. */
            const targetRight = hasIntent && fish.turnHold <= 0 &&
                fish.turnCooldown <= 0
                ? intentRight
                : fish.facingRight;
            const base = targetRight ? 0 : Math.PI;
            const tilt = window.Phaser.Math.Clamp(
                window.Phaser.Math.Angle.Wrap(intentAngle - base), -0.2, 0.2
            );
            let desiredHeading = base + tilt;
            const turnAlignment = Math.cos(fish.heading - desiredHeading);
            /* Пока корпус не довернул к новому курсу, тягу не даём: рыба
               сначала тормозит и разворачивается, и только потом плывёт
               в другую сторону. pendingTurn — намерение уже сменилось, но
               turnHold ещё держит прежний курс, чтобы не дёргаться. */
            const pendingTurn = hasIntent && intentRight !== targetRight;
            /* Пока turnHold держит прежний курс, реального разворота ещё нет:
               рыба не должна тормозить и крутиться на месте, но и не должна
               ускоряться в новую сторону до того, как развернётся. */
            const blockedTurn = pendingTurn && fish.turnHold > 0;
            /* Трофей ждёт паузу между разворотами лёжа на прежнем курсе:
               он не замирает, а медленно плывёт туда же, куда и плыл. */
            const holdingCourse = noBurst && pendingTurn && fish.turnCooldown > 0;
            /* Разворот важнее разгона: пока он не закончен, рывок ждёт,
               чтобы не останавливать поворот на время ускорения. */
            /* Разворот считается незавершённым, пока корпус не довернул почти
               до нового курса: только тогда разрешаем рывок. Иначе ускорение
               успевает прокнуть на середине поворота. */
            const turnActive = !blockedTurn &&
                (pendingTurn || turnAlignment < 0.95);
            const speeding = speedingActive && !turnActive;

            if (speeding || blockedTurn || holdingCourse) {
                /* Во время разгона или ожидания разворота тянем строго по
                   текущему носу: рыба сохраняет курс и не ускоряется в
                   новую сторону. */
                ax = Math.cos(fish.heading);
                ay = Math.sin(fish.heading);
                if (speeding || holdingCourse) desiredHeading = fish.heading;
            }
            const turning = !wasDragging && !speeding && !blockedTurn && !holdingCourse &&
                (pendingTurn || turnAlignment < 0.55);

            /* Торможение у цели и небольшой импульс по текущему курсу не дают
               рыбе кружить вокруг собственного носа на месте. */
            const targetDistance = Math.hypot(fish.tx - fish.x, fish.ty - fish.y);
            const arrival = Math.max(0.3, Math.min(1, targetDistance / (fish.length * 3.2)));
            const speedTarget = wasDragging
                ? Math.min(1400, Math.max(0, dragDistance - 2) * 20)
                : p.cruise * fish.pace * (fish.jelly ? 1 : arrival);
            const currentSpeed = Math.hypot(fish.vx, fish.vy);
            if (currentSpeed > 4 && !wasDragging && !turning) {
                ax += fish.vx / currentSpeed * 0.16;
                ay += fish.vy / currentSpeed * 0.16;
            }
            if (turning) {
                ax = 0;
                ay = 0;
                const drag = Math.pow(0.02, dt);
                fish.vx *= drag;
                fish.vy *= drag;
                /* Скорость доворачиваем вместе с корпусом: рыба не пятится
                   хвостом вперёд и не уходит в новую сторону раньше, чем
                   визуально развернулась. */
                const speedNow = Math.hypot(fish.vx, fish.vy);
                if (speedNow > 0.1) {
                    const align = Math.min(1, 16 * dt);
                    fish.vx += (Math.cos(fish.heading) * speedNow - fish.vx) * align;
                    fish.vy += (Math.sin(fish.heading) * speedNow - fish.vy) * align;
                }
                /* Гасим составляющую скорости против носа: иначе на середине
                   разворота рыба пятится хвостом вперёд, хотя ещё не
                   довернулась. */
                const forwardX = Math.cos(fish.heading);
                const forwardY = Math.sin(fish.heading);
                const forwardComp = fish.vx * forwardX + fish.vy * forwardY;
                if (forwardComp < 0) {
                    const remove = Math.min(1, 30 * dt);
                    fish.vx -= forwardComp * forwardX * remove;
                    fish.vy -= forwardComp * forwardY * remove;
                }
            }

            const aLen = Math.hypot(ax, ay);
            if (aLen > 0.0001) {
                /* При перетаскивании рыба должна успевать за курсором,
                   поэтому руль там в разы резче обычного. */
                const steer = Math.min(1, (wasDragging ? 30 : p.turn) * dt);
                fish.vx += (ax / aLen * speedTarget - fish.vx) * steer;
                fish.vy += (ay / aLen * speedTarget - fish.vy) * steer;
            } else if (wasDragging) {
                const damp = Math.pow(0.0001, dt);
                fish.vx *= damp;
                fish.vy *= damp;
            }

            const speed = Math.hypot(fish.vx, fish.vy);
            /* Трофей никогда не разгоняется: даже толчок остаётся в пределах крейсера. */
            const maxSpeed = wasDragging ? 1500 : (p.noBurst ? p.cruise * 1.05 : p.burst);
            if (speed > maxSpeed) {
                fish.vx = fish.vx / speed * maxSpeed;
                fish.vy = fish.vy / speed * maxSpeed;
            }
            /* Рыба не должна замирать в точке: если скорость почти нулевая,
               подталкиваем её к выбранной цели. */
            if (!wasDragging && !turning && Math.hypot(fish.vx, fish.vy) < 5) {
                const dir = Math.atan2(fish.ty - fish.y, fish.tx - fish.x);
                const push = Number.isFinite(dir) ? dir : Math.random() * Math.PI * 2;
                fish.vx = Math.cos(push) * 12;
                fish.vy = Math.sin(push) * 12;
            }

            fish.x += fish.vx * dt;
            fish.y += fish.vy * dt;
            /* Горизонтальное зацикливание живёт в applyBounds: там рыба
               успевает полностью уйти за стекло и возвращается с другой
               стороны без рывка видимой позиции. */

            /* Голос за смену направления нужен только для turnHold. Сам
               корпус поворачиваем сразу к намерению, не дожидаясь, пока
               скорость сменит знак. */
            if (hasIntent && !speeding) {
                if (intentRight === fish.facingRight) {
                    fish.turnVote = 0;
                } else if (fish.turnHold <= 0 && fish.turnCooldown <= 0) {
                    fish.turnVote += dt;
                    if (fish.turnVote >= 0.45) {
                        fish.facingRight = intentRight;
                        fish.turnVote = 0;
                        fish.turnHold = 0.8;
                        /* Пауза между разворотами: иначе при частой смене
                           цели рыба крутится на месте. У трофея она длинная. */
                        fish.turnCooldown = p.flipCooldown || 2.2;
                    }
                } else {
                    fish.turnVote = 0;
                }
            } else {
                fish.turnVote = 0;
            }
            fish.heading = window.Phaser.Math.Angle.RotateTo(
                fish.heading, desiredHeading, p.turn * dt * 1.8
            );
        }

        /* Трофей реагирует на касание: короткий всплеск и слабый толчок. */
        updateTrophyReactions(time) {
            this.fish.forEach((trophy) => {
                if (!trophy.trophy || time < (trophy.reactCooldown || 0)) return;
                const circles = this.bodyCircles(trophy);
                let hit = null;
                this.fish.forEach((other) => {
                    if (hit || other === trophy) return;
                    this.bodyCircles(other).forEach((b) => {
                        if (hit) return;
                        circles.forEach((a) => {
                            if (Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r + 6) hit = other;
                        });
                    });
                });
                if (!hit) return;
                trophy.reactUntil = time + 1600;
                trophy.reactCooldown = time + 2800;
                const dx = trophy.x - hit.x;
                const dy = trophy.y - hit.y;
                const d = Math.hypot(dx, dy) || 1;
                trophy.vx += dx / d * 14;
                trophy.vy += dy / d * 14;
                this.pickTarget(trophy);
            });
        }

        /* Тело рыбы — не точка у головы: три-четыре круга вдоль корпуса
           (у медузы — вниз по щупальцам), поэтому хвост больше не проходит
           сквозь чужое тело. */
        bodyCircles(fish) {
            const circles = [];
            if (fish.jelly) {
                [0.12, 0.4, 0.72, 0.97].forEach((u) => {
                    circles.push({
                        x: fish.x,
                        y: fish.y + fish.length * u,
                        r: Math.max(9, fish.length * 0.22)
                    });
                });
                return circles;
            }
            const cos = Math.cos(fish.heading);
            const sin = Math.sin(fish.heading);
            [0.4, 0.15, -0.15, -0.4].forEach((u) => {
                circles.push({
                    x: fish.x + cos * fish.length * u,
                    y: fish.y + sin * fish.length * u,
                    r: Math.max(8, fish.length * 0.18)
                });
            });
            return circles;
        }

        resolveCollisions() {
            const now = this.time.now;
            const collisions = [];
            /* Несколько проходов позиционной коррекции: одна итерация
               не успевает развести цепочку рыб, особенно при стае. */
            for (let pass = 0; pass < 3; pass += 1) {
                for (let i = 0; i < this.fish.length; i += 1) {
                    const a = this.fish[i];
                    for (let j = i + 1; j < this.fish.length; j += 1) {
                        const b = this.fish[j];
                        const aCircles = this.bodyCircles(a);
                        const bCircles = this.bodyCircles(b);
                        const invSum = a.invMass + b.invMass;
                        const wa = a.invMass / invSum;
                        const wb = b.invMass / invSum;
                        let pushAx = 0, pushAy = 0, pushBx = 0, pushBy = 0;
                        let touched = false;

                        aCircles.forEach((ca) => {
                            bCircles.forEach((cb) => {
                                let dx = cb.x - ca.x;
                                let dy = cb.y - ca.y;
                                let dist = Math.hypot(dx, dy);
                                const min = ca.r + cb.r + 2;
                                if (dist >= min) return;
                                if (dist < 0.001) {
                                    dx = 0.01;
                                    dy = 0.01;
                                    dist = 0.02;
                                }
                                const nx = dx / dist;
                                const ny = dy / dist;
                                const overlap = min - dist;
                                /* Полное разведение за несколько проходов,
                                   а не четверть перекрытия за один кадр. */
                                if (a.walker || b.walker) {
                                    /* Донный трофей стоит на дне: его y не трогаем,
                                       плавающую рыбу мягко отводим в сторону. */
                                    if (a.walker && b.walker) {
                                        pushAx -= nx * overlap * 0.5;
                                        pushBx += nx * overlap * 0.5;
                                    } else if (a.walker) {
                                        pushBx += nx * overlap * 0.8;
                                        pushBy += ny * overlap * 0.35;
                                    } else {
                                        pushAx -= nx * overlap * 0.8;
                                        pushAy -= ny * overlap * 0.35;
                                    }
                                } else {
                                    pushAx -= nx * overlap * wa * 0.8;
                                    pushAy -= ny * overlap * wa * 0.8;
                                    pushBx += nx * overlap * wb * 0.8;
                                    pushBy += ny * overlap * wb * 0.8;
                                }
                                touched = true;
                            });
                        });

                        if (!touched) continue;
                        a.x += pushAx;
                        if (!a.walker) a.y += pushAy;
                        b.x += pushBx;
                        if (!b.walker) b.y += pushBy;

                        if (pass === 0) {
                            const key = a.id < b.id ? `${a.id}|${b.id}` : `${b.id}|${a.id}`;
                            collisions.push({ a, b, key });
                        }
                    }
                }
            }

            collisions.forEach(({ a, b, key }) => {
                const now = this.time.now;
                if ((this.pairCooldown.get(key) || 0) > now) return;
                this.pairCooldown.set(key, now + 220);

                let nx = b.x - a.x;
                let ny = b.y - a.y;
                const headDist = Math.hypot(nx, ny) || 1;
                nx /= headDist;
                ny /= headDist;
                /* Разлетаются после столкновения и сразу выбирают новые
                   цели, чтобы не толкаться на одном месте. Кота на дне не
                   толкаем и не сбиваем его цель. */
                if (a.walker && b.walker) return;
                const scatter = 18 + Math.random() * 10;
                if (!a.walker) {
                    a.vx -= nx * scatter * 0.5;
                    a.vy -= ny * scatter * 0.5;
                    this.pickTarget(a);
                }
                if (!b.walker) {
                    b.vx += nx * scatter * 0.5;
                    b.vy += ny * scatter * 0.5;
                    this.pickTarget(b);
                }
                if (a.walker || b.walker) return;
                const invSum = a.invMass + b.invMass;
                const rvx = b.vx - a.vx;
                const rvy = b.vy - a.vy;
                const along = rvx * nx + rvy * ny;
                if (along >= 0) return;
                const impulse = -0.9 * along / invSum;
                a.vx -= nx * impulse * a.invMass;
                a.vy -= ny * impulse * a.invMass;
                b.vx += nx * impulse * b.invMass;
                b.vy += ny * impulse * b.invMass;
            });
            if (this.pairCooldown.size > 40) {
                this.pairCooldown.forEach((expires, key) => {
                    if (expires <= now) this.pairCooldown.delete(key);
                });
            }
        }

        applyBounds(fish) {
            if (fish.walker) {
                /* Кот ходит только по дну: по X не за край, по Y — в пределах
                   аквариума, даже когда его тащат мышкой. */
                fish.x = window.Phaser.Math.Clamp(
                    fish.x, this.tank.x + 20, this.tank.x + this.tank.w - 20
                );
                const top = this.tank.y + 20;
                const bottom = this.tank.y + this.tank.h - 20;
                if (top < bottom) fish.y = window.Phaser.Math.Clamp(fish.y, top, bottom);
                return;
            }
            const my = fish.jelly ? fish.length * 0.9 + 6 : fish.length * 0.22 + 5;
            const minY = this.tank.y + my;
            const maxY = this.tank.y + this.tank.h - my;
            /* Слева и справа аквариум зациклен: рыба уходит за стекло
               целиком и появляется с другой стороны. */
            const off = fish.length + 8;
            const leftOut = this.tank.x - off;
            const rightOut = this.tank.x + this.tank.w + off;
            if (!fish.dragging) {
                if (fish.x < leftOut) {
                    fish.x = rightOut;
                    fish.visualX = fish.x;
                    this.pickTarget(fish);
                } else if (fish.x > rightOut) {
                    fish.x = leftOut;
                    fish.visualX = fish.x;
                    this.pickTarget(fish);
                }
            }
            if (fish.y < minY) {
                fish.y = minY;
                fish.vy = Math.abs(fish.vy) * 0.35;
            } else if (fish.y > maxY) {
                fish.y = maxY;
                fish.vy = -Math.abs(fish.vy) * 0.35;
            }
        }

        drawFish(fish, time, dt) {
            const p = fish.profile;
            const speed = Math.hypot(fish.vx, fish.vy);
            const active = fish.hovered || fish.id === this.listHighlight || fish.focusUntil > time;
            /* След скорости появляется плавно, а не вспыхивает на одном
               кадре: так рыба выглядит тяжёлой и живой. */
            if (!Number.isFinite(fish.speedGlow)) fish.speedGlow = 0;
            const glowTarget = fish.dragging ? 0 : window.Phaser.Math.Clamp(
                (speed - p.cruise * 1.05) / Math.max(40, p.cruise * 1.2),
                0,
                1
            );
            fish.speedGlow += (glowTarget - fish.speedGlow) * (1 - Math.exp(-10 * dt));
            /* Вспышка трофея на касание: мягко загорается и гаснет. */
            const reactTarget = fish.trophy && time < fish.reactUntil ? 1 : 0;
            fish.reactGlow += (reactTarget - fish.reactGlow) * (1 - Math.exp(-7 * dt));
            /* Визуальная позиция догоняет физическую: удары, расталкивание
               и смена цели не выглядят резким рывком. */
            const follow = fish.dragging ? 1 : 1 - Math.exp(-24 * dt);
            if (!Number.isFinite(fish.visualX)) fish.visualX = fish.x;
            if (!Number.isFinite(fish.visualY)) fish.visualY = fish.y;
            fish.visualX += (fish.x - fish.visualX) * follow;
            fish.visualY += (fish.y - fish.visualY) * follow;
            fish.container.setPosition(fish.visualX, fish.visualY);
            if (!fish.dragging) fish.container.depth = active ? 9000 : fish.y;

            if (fish.walker) {
                /* Спрайт головой влево: для движения вправо зеркалим по X. */
                const scaleXSign = fish.facingRight ? -1 : 1;
                fish.container.setScale(scaleXSign, 1);
                const rope = fish.useRope && fish.body && fish.body.points;
                /* Graphics тоже умеет setScale, поэтому картинку отличаем по
                   отсутствию clear: иначе заглушка без спрайта осталась бы пустой. */
                const isImage = !rope && fish.body && fish.body.setScale && !fish.body.clear;
                const tex = rope && fish.spriteKey
                    ? this.textures.get(fish.spriteKey).getSourceImage()
                    : null;
                const W = tex ? tex.width : 100;
                const H = tex ? tex.height : 200;
                const setRopePoints = (makeShift) => {
                    const points = [];
                    for (let i = 0; i < SEGMENTS; i += 1) {
                        const u = i / (SEGMENTS - 1);
                        const shift = makeShift(u) || {};
                        points.push({
                            x: -W * 0.5 + W * u + (shift.x || 0),
                            y: shift.y || 0
                        });
                    }
                    fish.body.setPoints(points);
                    fish.body.setDirty();
                };

                if (fish.walkState === 'walk') {
                    /* Переваливающаяся походка с подпрыгиванием на шаге. */
                    fish.stepPhase += dt * 11;
                    const step = Math.sin(fish.stepPhase);
                    const bounce = Math.abs(step);
                    fish.walkTilt = step * 0.08;
                    fish.container.setRotation(fish.walkTilt);
                    if (rope) {
                        /* Хвост (u > 0.55) довольно виляет при ходьбе. */
                        fish.body.x = 0;
                        fish.body.y = -bounce * 4;
                        setRopePoints((u) => ({
                            y: u > 0.55
                                ? Math.sin(fish.stepPhase * 0.9 - (u - 0.55) * 5) *
                                    H * 0.05 * ((u - 0.55) / 0.45)
                                : 0
                        }));
                    } else if (isImage) {
                        fish.body.x = 0;
                        fish.body.y = -bounce * 4;
                        fish.body.setScale(
                            fish.baseScaleX * (1 + bounce * 0.04),
                            fish.baseScaleY * (1 - bounce * 0.05)
                        );
                    } else if (fish.body && fish.body.clear) {
                        fish.body.y = 0;
                        this.drawFishBody(fish, time);
                    }
                } else if (fish.walkState === 'wiggle') {
                    /* Энергичное «дрыганье жопой»: передние лапы на дне,
                       задняя часть и хвост подбрасываются вверх-вниз. */
                    fish.stepPhase += dt * 12;
                    const twerk = Math.sin(fish.stepPhase);
                    const doubleBeat = Math.sin(fish.stepPhase * 2);
                    if (rope) {
                        fish.body.x = 0;
                        fish.body.y = 0;
                        setRopePoints((u) => {
                            if (u <= 0.42) {
                                return { y: Math.sin(fish.stepPhase) * 0.8 };
                            }
                            const backFactor = Math.max(0, (u - 0.42) / 0.58);
                            const lift = -Math.abs(twerk) * (H * 0.28) * Math.pow(backFactor, 1.15)
                                + doubleBeat * (H * 0.06) * backFactor;
                            const squashX = -Math.abs(twerk) * (W * 0.04) * backFactor;
                            return { x: squashX, y: lift };
                        });
                        fish.container.setRotation(scaleXSign * -0.06 + twerk * 0.03);
                    } else if (isImage) {
                        fish.container.setRotation(twerk * 0.14);
                        fish.body.y = -Math.abs(twerk) * 5.5;
                        fish.body.x = Math.abs(twerk) * 3.5;
                        fish.body.setScale(
                            fish.baseScaleX * (1 + doubleBeat * 0.07),
                            fish.baseScaleY * (1 - doubleBeat * 0.09)
                        );
                    } else {
                        fish.container.setRotation(twerk * 0.14);
                        if (fish.body && fish.body.clear) this.drawFishBody(fish, time);
                    }
                } else {
                    /* idle: спокойное стояние, тело плавно возвращается в покой. */
                    const k = Math.min(1, 6 * dt);
                    fish.container.rotation += (0 - fish.container.rotation) * k;
                    if (rope) {
                        fish.body.x = 0;
                        fish.body.y += (0 - fish.body.y) * k;
                        setRopePoints((u) => ({
                            y: u > 0.5
                                ? Math.sin(time / 700 + fish.phase - u * 3.2) *
                                    H * 0.025 * Math.pow((u - 0.5) / 0.5, 1.5)
                                : 0
                        }));
                    } else if (isImage) {
                        fish.body.x += (0 - fish.body.x) * k;
                        fish.body.y += (0 - fish.body.y) * k;
                        const breath = Math.sin(time / 900 + fish.phase);
                        fish.body.setScale(
                            fish.baseScaleX * (1 + breath * 0.02),
                            fish.baseScaleY * (1 - breath * 0.015)
                        );
                    } else if (fish.body && fish.body.clear) {
                        fish.body.y = 0;
                        this.drawFishBody(fish, time);
                    }
                }

                if (fish.zone) {
                    if (fish.dragging) {
                        fish.zone.setPosition(fish.dragX - fish.x, fish.dragY - fish.y);
                        fish.zone.setScale(Math.max(1, fish.length / 60));
                    } else {
                        fish.zone.setPosition(0, -fish.length * 0.25);
                        fish.zone.setScale(1);
                    }
                }
                return;
            }

            if (fish.jelly) {
                /* Медуза всегда вертикальна: голова сверху, щупальца снизу. */
                const pulse = Math.sin(time / 720 + fish.phase) * 0.045;
                fish.container.setRotation(Math.sin(time / 1500 + fish.phase) * 0.05);
                fish.container.setScale(1, 1);
                if (fish.body) {
                    fish.body.setScale(
                        fish.baseScaleX * (1 + pulse),
                        fish.baseScaleY * (1 - pulse * 0.6)
                    );
                    fish.body.y = Math.sin(time / 900 + fish.phase) * 2;
                }
                if (fish.glow) {
                    fish.glow.setScale(
                        fish.baseScaleX * (1 + pulse),
                        fish.baseScaleY * (1 - pulse * 0.6)
                    );
                    fish.glow.y = fish.body ? fish.body.y : 0;
                    if (fish.glow.visible !== active) fish.glow.setVisible(active);
                    fish.glow.setAlpha(active ? 0.22 + 0.06 * Math.sin(time / 180) : 0);
                }
                if (fish.zone) {
                    fish.zone.setPosition(0, fish.length * 0.5);
                    fish.zone.setScale(1);
                }
                this.drawSpeedFx(fish, speed, dt);
                return;
            }

            /* Спрайт головой влево. Поворачиваем контейнер по реальному
               курсу, чтобы рыба могла плыть вверх/вниз и по диагонали, а не
               оставалась горизонтальной; зеркалим только по X, чтобы голова
               всегда смотрела в сторону движения. */
            const stretch = 1 + fish.speedGlow * 0.1;
            /* Наклон остаётся мягким (не более ~26°), а ширина не схлопывается
               в вертикальном движении: так рыба не вращается вокруг своей оси
               и не превращается в линию. */
            const rotation = Math.sin(fish.heading) * 0.45;
            const cos = Math.cos(fish.heading);
            const scaleXSign = cos >= 0 ? -1 : 1;
            const scaleXMag = Math.max(0.25, Math.abs(cos));
            fish.container.setRotation(rotation);
            fish.container.setScale(
                scaleXSign * scaleXMag * stretch,
                1 - fish.speedGlow * 0.04
            );
            if (fish.body) {
                if (fish.useRope && fish.body.points) {
                    const tex = fish.spriteKey ? this.textures.get(fish.spriteKey).getSourceImage() : null;
                    const W = tex ? tex.width : 100;
                    const H = tex ? tex.height : 200;
                    /* При разгоне частота хвоста не растёт: высокочастотные рыбы
                       (surface/eel) плавно сходят к 1.3 Гц, остальные
                       остаются на своей базовой частоте. */
                    /* Короткие рыбы при той же частоте выглядят слишком
                       дёргаными: масштабируем частоту по длине корпуса. */
                    const tailFreq = (p.tailHz * (1 - fish.speedGlow) +
                        Math.min(p.tailHz, 1.3) * fish.speedGlow) *
                        Math.min(1, fish.length / 85);
                    const phase = time / 1000 * Math.PI * 2 * tailFreq +
                        fish.phase;
                    const amp = Math.max(2, H * p.amp *
                        (fish.trophy ? 1 + fish.reactGlow * 0.8 : 1));
                    /* Phaser-верёвка живёт в локальных координатах от -W/2
                       до +W/2, поэтому и точки держим вокруг центра тела.
                       Иначе контейнер вращается вокруг головы, а не вокруг
                       середины рыбы. */
                    const points = [];
                    for (let i = 0; i < SEGMENTS; i += 1) {
                        const u = i / (SEGMENTS - 1);
                        points.push({
                            x: -W * 0.5 + W * u,
                            y: amp * Math.sin(phase - u * 5.4) * Math.pow(u, 1.45)
                        });
                    }
                    fish.body.setPoints(points);
                    fish.body.setDirty();
                } else if (fish.body.clear) {
                    this.drawFishBody(fish, time);
                }
            }
            if (fish.glow) {
                fish.glow.y = 0;
                if (fish.trophy) {
                    const show = fish.reactGlow > 0.03;
                    if (fish.glow.visible !== show) fish.glow.setVisible(show);
                    fish.glow.setAlpha(0.10 + 0.35 * fish.reactGlow);
                } else {
                    if (fish.glow.visible !== active) fish.glow.setVisible(active);
                    fish.glow.setAlpha(active ? 0.22 + 0.06 * Math.sin(time / 180) : 0);
                }
            }
            if (fish.dragging) {
                fish.zone.setPosition(fish.dragX - fish.x, fish.dragY - fish.y);
                fish.zone.setScale(Math.max(1, fish.length / 60));
            } else if (fish.zone) {
                fish.zone.setPosition(0, 0);
                fish.zone.setScale(1);
            }
            this.drawSpeedFx(fish, speed, dt);
        }

        /* След за рыбой. Точки пишем в мировых координатах и держим 0.7 с:
           след лежит на реальном пути, поэтому на повороте изгибается за
           телом, а не поворачивается рывком. Частицы ставим не в центре
           рыбы, а вдоль пути от хвоста и дальше назад. */
        drawSpeedFx(fish, speed, dt = 0.016) {
            const g = this.speedFx;
            if (!g) return;
            if (!fish.trailPts) fish.trailPts = [];
            const k = fish.speedGlow;
            const now = this.time.now || 0;
            const pts = fish.trailPts;

            fish.trailAcc = (fish.trailAcc || 0) + dt;
            if (fish.trailAcc >= 0.016) {
                fish.trailAcc = 0;
                const last = pts[pts.length - 1];
                const jump = last
                    ? Math.hypot(fish.visualX - last.x, fish.visualY - last.y)
                    : 0;
                /* Перенос через край и рывок от перетаскивания рвут путь. */
                if (jump > fish.length * 2.5) pts.length = 0;
                pts.push({ x: fish.visualX, y: fish.visualY, k, t: now });
                while (pts.length > 40) pts.shift();
            }
            while (pts.length && now - pts[0].t > 700) pts.shift();

            if (k < 0.035 || speed < 1 || pts.length < 2) return;

            /* Путь от новой точки назад с накопленной дистанцией. */
            const path = [];
            let dist = 0;
            for (let i = pts.length - 1; i >= 0; i -= 1) {
                if (i < pts.length - 1) {
                    dist += Math.hypot(pts[i].x - pts[i + 1].x, pts[i].y - pts[i + 1].y);
                }
                path.push({ d: dist, x: pts[i].x, y: pts[i].y, k: pts[i].k });
            }
            const total = path[path.length - 1].d;
            /* Тело занимает полдлины от центра: след начинается от хвоста. */
            const start = fish.length * 0.5;
            if (total <= start + 4) return;
            const at = (d) => {
                const target = Math.max(0, Math.min(total, d));
                let i = 1;
                while (i < path.length - 1 && path[i].d < target) i += 1;
                const a = path[i - 1];
                const b = path[i];
                const span = b.d - a.d || 1;
                const w = Math.max(0, Math.min(1, (target - a.d) / span));
                return {
                    x: a.x + (b.x - a.x) * w,
                    y: a.y + (b.y - a.y) * w,
                    k: a.k + (b.k - a.k) * w
                };
            };

            /* 1. Искры по всему следу: у хвоста ярче и крупнее. */
            const sparkCount = 14;
            for (let i = 0; i < sparkCount; i += 1) {
                const f = (i + 0.5) / sparkCount;
                const p = at(start + (total - start) * f);
                const strength = Math.min(k, Math.max(p.k, k * (1 - f * 0.7)));
                const alpha = strength * (0.5 - 0.42 * f) *
                    (0.78 + 0.22 * Math.sin(now / 100 + i * 1.7));
                if (alpha <= 0.012) continue;
                g.fillStyle(i % 4 === 0 ? 0xfff4cc : 0xffffff, alpha);
                g.fillCircle(
                    p.x + Math.sin(now / 140 + i * 2.3) * 1.1,
                    p.y + Math.cos(now / 160 + i * 1.9) * 1.1,
                    Math.max(0.6, (1.7 - 1.2 * f) * strength)
                );
            }

            /* 2. Крупные мягкие капли в первой половине следа. */
            const dropCount = 6;
            for (let i = 0; i < dropCount; i += 1) {
                const f = ((i + 0.6) / dropCount) * 0.65;
                const p = at(start + (total - start) * f);
                const strength = Math.min(k, Math.max(p.k, k * (1 - f)));
                const alpha = strength * (0.26 - 0.2 * f) *
                    (0.75 + 0.25 * Math.sin(now / 120 + i * 1.3));
                if (alpha <= 0.012) continue;
                g.fillStyle(0xeafcff, alpha);
                g.fillCircle(
                    p.x + Math.sin(now / 170 + i * 2.7) * 1.6,
                    p.y + Math.cos(now / 190 + i * 2.2) * 1.6,
                    Math.max(0.7, (2.3 - 1.5 * f) * strength)
                );
            }
        }

        /* Тело обычной рыбы — изогнутая полоса, поэтому движение видно
           даже в статичном кадре превью. */
        drawFishBody(fish, time) {
            const g = fish.body;
            if (!g || !g.clear) return;
            const L = fish.length;
            const H = Math.max(11, L * 0.38);
            const color = RARITY_COLORS[fish.rarity] || RARITY_COLORS.common;
            const segments = 12;
            const profile = fish.profile;
            const sg = fish.speedGlow || 0;
            const tailFreq = (profile.tailHz * (1 - sg) +
                Math.min(profile.tailHz, 1.3) * sg) *
                Math.min(1, fish.length / 85);
            const phase = time / 1000 * Math.PI * 2 * tailFreq + fish.phase;
            const amp = Math.max(1.5, L * profile.amp);
            const points = [];
            for (let i = 0; i <= segments; i += 1) {
                const u = i / segments;
                points.push({
                    u,
                    x: -L * 0.5 + L * u,
                    y: amp * Math.sin(phase - u * 5.4) * Math.pow(u, 1.45)
                });
            }

            const normals = points.map((point, i) => {
                const prev = points[Math.max(0, i - 1)];
                const next = points[Math.min(segments, i + 1)];
                const tx = next.x - prev.x;
                const ty = next.y - prev.y;
                const len = Math.hypot(tx, ty) || 1;
                return { x: -ty / len, y: tx / len };
            });

            const top = [];
            const bottom = [];
            points.forEach((point, i) => {
                const half = H * (0.62 - 0.29 * point.u);
                top.push({
                    x: point.x + normals[i].x * half,
                    y: point.y + normals[i].y * half
                });
                bottom.push({
                    x: point.x - normals[i].x * half,
                    y: point.y - normals[i].y * half
                });
            });

            g.clear();
            g.fillStyle(color, 0.95);
            g.beginPath();
            g.moveTo(top[0].x, top[0].y);
            for (let i = 1; i <= segments; i += 1) g.lineTo(top[i].x, top[i].y);
            for (let i = segments; i >= 0; i -= 1) g.lineTo(bottom[i].x, bottom[i].y);
            g.closePath();
            g.fillPath();
            g.lineStyle(1.2, 0x08111f, 0.4);
            g.strokePath();

            /* Круглая голова слева. */
            g.fillStyle(color, 0.95);
            g.fillCircle(points[0].x, points[0].y, H * 0.6);

            /* Хвост — треугольник справа, качается вместе с телом. */
            const tail = points[segments];
            const tailNormal = normals[segments];
            const tailDir = Math.atan2(
                tail.y - points[segments - 1].y,
                tail.x - points[segments - 1].x
            );
            const tailLen = L * (0.18 + 0.035 * Math.sin(phase * 1.3));
            const tailSpread = H * 0.68;
            g.fillStyle(color, 0.8);
            g.beginPath();
            g.moveTo(
                tail.x - tailNormal.x * tailSpread,
                tail.y - tailNormal.y * tailSpread
            );
            g.lineTo(
                tail.x + Math.cos(tailDir) * tailLen,
                tail.y + Math.sin(tailDir) * tailLen
            );
            g.lineTo(
                tail.x + tailNormal.x * tailSpread,
                tail.y + tailNormal.y * tailSpread
            );
            g.closePath();
            g.fillPath();

            /* Спинной плавник сверху. */
            const finA = top[3];
            const finB = top[6];
            g.beginPath();
            g.moveTo(finA.x, finA.y);
            g.lineTo(finB.x, finB.y);
            g.lineTo(
                (finA.x + finB.x) / 2 - normals[4].x * H * 0.55,
                (finA.y + finB.y) / 2 - normals[4].y * H * 0.55
            );
            g.closePath();
            g.fillPath();

            /* Глаз сверху у головы. */
            const eye = points[1];
            const eyeX = eye.x - normals[1].x * H * 0.2;
            const eyeY = eye.y - normals[1].y * H * 0.2;
            g.fillStyle(0xe8fbff, 0.95);
            g.fillCircle(eyeX, eyeY, H * 0.18);
            g.fillStyle(0x0b1728, 0.9);
            g.fillCircle(eyeX, eyeY, H * 0.09);
        }

        /* ------------------------- Живая вода -------------------------- */

        makeTextures() {
            if (!this.textures.exists('aqua-empty')) {
                const empty = this.textures.createCanvas('aqua-empty', 1, 1);
                empty.context.clearRect(0, 0, 1, 1);
                empty.refresh();
            }
            /* Rope не поддерживает setTint, поэтому заглушка рисуется сразу
               в цвете редкости: одна текстура на редкость, позже её заменит
               вырезанный спрайт рыбы. */
            Object.keys(RARITY_COLORS).forEach((rarity) => {
                const key = `aqua-fish-${rarity}`;
                if (this.textures.exists(key)) return;
                /* Высота текстуры — реальная высота рыбы: rope не масштабирует её
                   по вертикали, иначе тело выходит круглым. */
                const tex = this.textures.createCanvas(key, 384, 48);
                const ctx = tex.context;
                const color = `#${RARITY_COLORS[rarity].toString(16).padStart(6, '0')}`;
                ctx.clearRect(0, 0, 384, 48);
                ctx.fillStyle = color;
                /* Голова — слева, хвост — справа: так вырезан спрайт из
                   коллекции, и rope кладёт голову в origin контейнера. */
                ctx.beginPath();
                ctx.moveTo(358, 24);
                ctx.lineTo(304, 4);
                ctx.lineTo(308, 44);
                ctx.closePath();
                ctx.fill();
                /* Тело. */
                ctx.beginPath();
                ctx.ellipse(152, 24, 148, 17, 0, 0, Math.PI * 2);
                ctx.fill();
                /* Спинной плавник. */
                ctx.beginPath();
                ctx.moveTo(110, 10);
                ctx.lineTo(160, 0);
                ctx.lineTo(190, 10);
                ctx.closePath();
                ctx.fill();
                /* Блик и глаз. */
                ctx.fillStyle = 'rgba(255, 255, 255, 0.24)';
                ctx.beginPath();
                ctx.ellipse(148, 17, 100, 6, 0, 0, Math.PI * 2);
                ctx.fill();
                ctx.fillStyle = 'rgba(15, 23, 42, 0.8)';
                ctx.beginPath();
                ctx.arc(54, 20, 5, 0, Math.PI * 2);
                ctx.fill();
                tex.refresh();
            });

            /* Медузоподобные: вертикальный спрайт, голова сверху. Позже его
               заменит вырезанная медуза; щупальца пойдут вдоль rope вниз. */
            Object.keys(RARITY_COLORS).forEach((rarity) => {
                const key = `aqua-jelly-${rarity}`;
                if (this.textures.exists(key)) return;
                const tex = this.textures.createCanvas(key, 128, 256);
                const ctx = tex.context;
                const color = `#${RARITY_COLORS[rarity].toString(16).padStart(6, '0')}`;
                ctx.clearRect(0, 0, 128, 256);
                ctx.fillStyle = color;
                ctx.beginPath();
                ctx.moveTo(14, 100);
                ctx.bezierCurveTo(14, 24, 114, 24, 114, 100);
                ctx.quadraticCurveTo(64, 122, 14, 100);
                ctx.closePath();
                ctx.fill();
                ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
                ctx.beginPath();
                ctx.ellipse(46, 60, 22, 10, -0.35, 0, Math.PI * 2);
                ctx.fill();
                ctx.strokeStyle = color;
                ctx.lineWidth = 6;
                ctx.globalAlpha = 0.72;
                [-38, -18, 0, 18, 38].forEach((offset, index) => {
                    ctx.beginPath();
                    ctx.moveTo(64 + offset, 104);
                    ctx.bezierCurveTo(
                        64 + offset - 10, 140,
                        64 + offset + 12, 178,
                        64 + offset - 6 + (index % 2 ? 8 : -8), 236
                    );
                    ctx.stroke();
                });
                ctx.globalAlpha = 1;
                tex.refresh();
            });

            if (!this.textures.exists('aqua-bubble')) {
                const tex = this.textures.createCanvas('aqua-bubble', 32, 32);
                const ctx = tex.context;
                const grd = ctx.createRadialGradient(16, 16, 2, 16, 16, 15);
                grd.addColorStop(0, 'rgba(220, 245, 255, 0.05)');
                grd.addColorStop(0.75, 'rgba(190, 235, 255, 0.22)');
                grd.addColorStop(1, 'rgba(220, 250, 255, 0.55)');
                ctx.fillStyle = grd;
                ctx.beginPath();
                ctx.arc(16, 16, 15, 0, Math.PI * 2);
                ctx.fill();
                tex.refresh();
            }

            if (!this.textures.exists('aqua-mote')) {
                const tex = this.textures.createCanvas('aqua-mote', 16, 16);
                const ctx = tex.context;
                const grd = ctx.createRadialGradient(8, 8, 0, 8, 8, 8);
                grd.addColorStop(0, 'rgba(210, 245, 255, 0.7)');
                grd.addColorStop(1, 'rgba(210, 245, 255, 0)');
                ctx.fillStyle = grd;
                ctx.fillRect(0, 0, 16, 16);
                tex.refresh();
            }
        }

        makeAmbience() {
            this.ambienceReady = true;
            this.bubblePool = [];
            this.wakes = [];
            this.bubbleTimer = 0;
            this.bubblesMax = this.reduced ? 10 : 30;
            for (let i = 0; i < this.bubblesMax; i += 1) {
                const sprite = this.add.image(0, 0, 'aqua-bubble').setVisible(false);
                sprite.setAlpha(0.5);
                this.bubblePool.push({ sprite, active: false, vy: 0, baseX: 0, amp: 0, phase: 0 });
            }

            this.motes = [];
            const motesMax = this.reduced ? 0 : 24;
            for (let i = 0; i < motesMax; i += 1) {
                const sprite = this.add.image(
                    Math.random() * this.scale.width,
                    Math.random() * this.scale.height,
                    'aqua-mote'
                );
                sprite.setAlpha(0.08 + Math.random() * 0.08);
                sprite.setScale(0.35 + Math.random() * 0.6);
                this.motes.push({
                    sprite,
                    vx: (Math.random() - 0.5) * 6,
                    vy: (Math.random() - 0.5) * 5,
                    phase: Math.random() * Math.PI * 2
                });
            }

            /* Никаких прямоугольных пятен/лучей: только вода, пузырьки и
               планктон. Каустика давала полупрозрачные квадраты на экране. */
            this.caustics = [];
            this.trailTimer = 0;
            this.burstTimer = 5 + Math.random() * 8;
        }

        spawnBubble(atX) {
            const item = this.bubblePool.find((entry) => !entry.active);
            if (!item) return;
            const x = Number.isFinite(atX)
                ? atX
                : this.tank.x + 40 + Math.random() * Math.max(30, this.tank.w - 80);
            item.active = true;
            item.baseX = x;
            item.phase = Math.random() * Math.PI * 2;
            item.offsetX = 0;
            item.offsetY = 0;
            /* Более естественная траектория: небольшой дрейф и разная
               скорость всплытия, чтобы пузырьки не шли ровными рядами. */
            item.amp = 2 + Math.random() * 6;
            item.drift = (Math.random() - 0.5) * 0.35;
            item.vy = 16 + Math.random() * 24;
            item.wobble = 0.8 + Math.random() * 1.6;
            item.sprite.setPosition(item.baseX, this.tank.y + this.tank.h - 12);
            item.baseScale = 0.22 + Math.random() * 0.55;
            item.sprite.setScale(item.baseScale);
            item.sprite.setAlpha(0.18 + Math.random() * 0.22);
            item.sprite.setVisible(true);
        }

        /* Пузырёк лопается: вместо простого исчезновения — быстрое кольцо. */
        popBubble(item) {
            if (!item.active) return;
            item.active = false;
            item.sprite.setVisible(false);
            const ring = this.add.circle(item.sprite.x, item.sprite.y, 5, 0xbfefff, 0);
            ring.setStrokeStyle(1, 0xc8f4ff, 0.55);
            this.tweens.add({
                targets: ring,
                scale: 2.4,
                alpha: 0,
                duration: this.reduced ? 180 : 420,
                onComplete: () => ring.destroy()
            });
        }

        /* Редкий всплеск: сразу несколько пузырьков из одной точки дна. */
        burstBubbles() {
            const x = this.tank.x + 50 + Math.random() * Math.max(30, this.tank.w - 100);
            const count = this.reduced ? 2 : 3 + Math.floor(Math.random() * 4);
            for (let i = 0; i < count; i += 1) {
                this.spawnBubble(x + (Math.random() - 0.5) * 26);
            }
            const ripple = this.add.circle(x, this.tank.y + this.tank.h - 8, 8, 0xc8f4ff, 0);
            ripple.setStrokeStyle(1.5, 0xc8f4ff, 0.35);
            this.tweens.add({
                targets: ripple,
                scaleX: 3.5,
                scaleY: 1.4,
                alpha: 0,
                duration: 700,
                onComplete: () => ripple.destroy()
            });
        }

        /* Пузырьки кильватерной струи. Двигаются сами, без твина: если
           рыба сбавила ход или развернулась, они быстро гаснут и не летят
           к ней. Скорость берём строго против курса. */
        spawnWake(fish) {
            const vx = fish.vx;
            const vy = fish.vy;
            const v = Math.hypot(vx, vy) || 1;
            const nx = vx / v;
            const ny = vy / v;
            const px = -ny;
            const py = nx;
            const tailX = fish.visualX - nx * fish.length * 0.45;
            const tailY = fish.visualY - ny * fish.length * 0.45;
            const count = this.reduced ? 1 : 2;
            for (let i = 0; i < count; i += 1) {
                const side = (Math.random() - 0.5) * fish.length * 0.45;
                const back = 26 + Math.random() * 22;
                const sprite = this.add.image(
                    tailX + px * side + (Math.random() - 0.5) * 4,
                    tailY + py * side + (Math.random() - 0.5) * 4,
                    'aqua-bubble'
                );
                sprite.setBlendMode(window.Phaser.BlendModes.ADD);
                const life = 0.45 + Math.random() * 0.25;
                this.wakes.push({
                    sprite,
                    owner: fish,
                    vx: -nx * back,
                    vy: -ny * back - 4,
                    life,
                    maxLife: life,
                    alpha: 0.22 + Math.random() * 0.14,
                    s0: 0.13,
                    s1: 0.22 + Math.random() * 0.06
                });
            }
        }

        /* Кадровый шаг струи: пузырёк всегда уходит от рыбы и гаснет.
           Как только рыба сбросила скорость — его жизнь обрезается. */
        updateWakes(dt) {
            if (!this.wakes || !this.wakes.length) return;
            this.wakes = this.wakes.filter((w) => {
                w.life -= dt;
                const owner = w.owner;
                const ownerFast = owner &&
                    Math.hypot(owner.vx, owner.vy) > owner.profile.cruise * 0.8;
                if (!ownerFast) w.life = Math.min(w.life, 0.12);
                if (w.life <= 0) {
                    w.sprite.destroy();
                    return false;
                }
                const k = w.life / w.maxLife;
                w.sprite.x += w.vx * dt;
                w.sprite.y += w.vy * dt;
                w.sprite.setAlpha(w.alpha * k);
                w.sprite.setScale(w.s0 + (w.s1 - w.s0) * (1 - k));
                return true;
            });
        }

        updateAmbience(dt, time) {
            if (!this.ambienceReady) return;
            this.bubbleTimer -= dt;
            if (this.bubbleTimer <= 0) {
                this.bubbleTimer = this.reduced ? 1.3 : 0.28;
                this.spawnBubble();
            }

            this.bubblePool.forEach((item) => {
                if (!item.active) return;
                /* Рыбы отталкивают пузырьки: собираем мягкое смещение от
                   всех близких рыб, чтобы пузырёк уходил в сторону, а не
                   проходил сквозь тело. */
                let repelX = 0;
                let repelY = 0;
                this.fish.forEach((fish) => {
                    const dx = item.sprite.x - fish.x;
                    const dy = item.sprite.y - fish.y;
                    const dist = Math.hypot(dx, dy) || 1;
                    const reach = fish.length * 1.7;
                    if (dist >= reach) return;
                    const force = (1 - dist / reach) * 2.4;
                    repelX += (dx / dist) * force;
                    repelY += (dy / dist) * force;
                });
                item.offsetX += (repelX - item.offsetX) * Math.min(1, 8 * dt);
                item.offsetY += (repelY - item.offsetY) * Math.min(1, 8 * dt);

                /* Пузырёк всегда идёт вверх: сильное отталкивание от рыб
                   не должно тянуть его вниз, к рыбе. */
                item.sprite.y -= Math.max(8, item.vy - item.offsetY * 8) * dt;
                /* Более органичное покачивание: сумма двух синусов и
                   горизонтальный дрейф, без резких скачков. */
                item.sprite.x = item.baseX +
                    Math.sin(time / 760 + item.phase) * item.amp +
                    Math.sin(time / 1500 + item.phase * 0.7) * item.amp * 0.45 +
                    item.drift * (this.tank.y + this.tank.h - item.sprite.y) +
                    item.offsetX * 16;
                /* Пузырёк немного сжимается и светлеет к поверхности. */
                const rise = Math.max(0, Math.min(1,
                    (this.tank.y + this.tank.h - item.sprite.y) / this.tank.h));
                const scale = item.baseScale * (1 - 0.12 * rise);
                item.sprite.setScale(scale);
                const baseAlpha = 0.18 + (item.phase % 1) * 0.08;
                item.sprite.setAlpha((baseAlpha + 0.12 * (1 - rise)) * (0.75 + 0.25 * Math.sin(time / 900 + item.phase)));
                /* Часть пузырьков лопается на полпути, реже и мягче. */
                if (item.sprite.y < this.tank.y + this.tank.h * 0.45 && Math.random() < dt * 0.08) {
                    this.popBubble(item);
                    return;
                }
                if (item.sprite.y < this.tank.y + 6) {
                    item.active = false;
                    item.sprite.setVisible(false);
                }
            });

            this.burstTimer -= dt;
            if (this.burstTimer <= 0) {
                this.burstTimer = (this.reduced ? 14 : 7) + Math.random() * 8;
                this.burstBubbles();
            }

            this.motes.forEach((mote) => {
                mote.sprite.x += mote.vx * dt;
                mote.sprite.y += mote.vy * dt;
                if (mote.sprite.x < -10) mote.sprite.x = this.scale.width + 10;
                if (mote.sprite.x > this.scale.width + 10) mote.sprite.x = -10;
                if (mote.sprite.y < -10) mote.sprite.y = this.scale.height + 10;
                if (mote.sprite.y > this.scale.height + 10) mote.sprite.y = -10;
                mote.sprite.setAlpha(0.07 + 0.05 * Math.sin(time / 900 + mote.phase));
            });

            /* Пузырьки в кильватерной струе быстрой рыбы. */
            this.trailTimer -= dt;
            if (this.trailTimer <= 0) {
                this.trailTimer = this.reduced ? 0.5 : 0.16;
                const fast = this.fish.find((fish) => !fish.dragging &&
                    Math.hypot(fish.vx, fish.vy) > fish.profile.cruise * 1.25);
                if (fast) this.spawnWake(fast);
            }
            this.updateWakes(dt);
        }
    }

    window.addEventListener('resize', () => {
        if (!game) return;
        resizeGameToHost();
    });

    /* Сцена меняет ширину не только от окна: рядом появились улучшения,
       вкладка переключается, панели перестраиваются. ResizeObserver держит
       canvas ровно по размеру видимой сцены, без обрезки и пустых полей. */
    if (window.ResizeObserver && stage) {
        new ResizeObserver(() => {
            if (!game || state.mode !== 'stage' || !stage.clientWidth || !stage.clientHeight) return;
            resizeGameToHost();
        }).observe(stage);
    }

    if (!window.Phaser) {
        console.warn('[Аквариум] Phaser не загрузился: остаётся список рыб без сцены');
    }
})();
