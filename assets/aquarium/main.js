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

    const PREDATOR_WORDS = /(pike|zander|asp|garfish|barracuda|tuna|shark|perch)/;
    const EEL_WORDS = /(eel)/;
    const BOTTOM_WORDS = /(catfish|burbot|sturgeon|flounder|blobfish|crab|lobster)/;
    const SURFACE_WORDS = /(bleak|roach|chub|vendace|smelt|sabrefish)/;
    const JELLY_WORDS = /(jelly|medusa|медуз)/;
    const DRIFT_WORDS = /(abyss|leviathan|octopus|walker|celestial)/;

    const state = {
        mode: 'background',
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
        if (PROFILES[type]) return type;
        const id = String(row.itemId || '').toLowerCase();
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

    const api = {
        available: Boolean(window.Phaser),
        setFish(rows, limit) {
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
                highlight: state.highlightId,
                size: scene ? [scene.scale.width, scene.scale.height] : null,
                tank: scene ? scene.tank : null,
                positions: scene ? scene.fish.map((fish) => ({
                    id: fish.id, x: Math.round(fish.x), y: Math.round(fish.y),
                    cx: Math.round(fish.container.x), cy: Math.round(fish.container.y),
                    vx: Math.round(fish.vx), vy: Math.round(fish.vy),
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
                if (document.visibilityState === 'hidden') game.loop.sleep();
                else game.loop.wake();
            });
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
                fish.profile = PROFILES[inferProfile(row)];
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
            const jelly = inferProfile(row) === 'jelly';
            const radius = jelly ? L * 0.2 : L * 0.15;
            const profile = PROFILES[inferProfile(row)];
            const x = window.Phaser.Math.Between(this.tank.x + 40, this.tank.x + this.tank.w - 40);
            const y = this.tank.y + this.tank.h * (profile.depth[0] + Math.random() * (profile.depth[1] - profile.depth[0]));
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
            } else {
                /* Свечение у обычных рыб не нужно: статичный силуэт поверх
                   изогнутого тела выглядел бы второй рыбой. */
                glow = null;
            }

            const zone = jelly
                ? this.add.zone(0, L * 0.5, L * 0.9, L * 1.2)
                : this.add.zone(0, 0, L, Math.max(34, L * 0.45));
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
            const p = fish.profile;
            const insetX = Math.min(this.tank.w * 0.12, fish.length * 0.6 + 8);
            const insetY = Math.min(this.tank.h * 0.12, fish.length * (fish.jelly ? 0.6 : 0.45) + 8);
            const minDistance = Math.max(
                140,
                Math.min(fish.length * 2.6, Math.min(this.tank.w, this.tank.h) * 0.5)
            );
            let tx = fish.x;
            let ty = fish.y;
            for (let attempt = 0; attempt < 16; attempt += 1) {
                const depth = Math.max(0.04, Math.min(0.96,
                    fish.lane + (Math.random() - 0.5) * 0.3));
                const minY = this.tank.y + insetY;
                const maxY = this.tank.y + this.tank.h - insetY;
                tx = this.tank.x + insetX +
                    Math.random() * Math.max(20, this.tank.w - insetX * 2);
                ty = minY + (maxY - minY) * depth;
                if (Math.hypot(tx - fish.x, ty - fish.y) > minDistance) break;
            }
            fish.tx = tx;
            fish.ty = ty;
            fish.depthY = ty;
            fish.minDistance = minDistance;
            fish.wanderTimer = 8 + Math.random() * 7;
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
            if (this.speedFx) this.speedFx.clear();
            this.fish.forEach((fish) => {
                this.applyBounds(fish);
                this.drawFish(fish, time, dt);
            });
            this.updateAmbience(dt, time);
            if (this.hovered) this.updateTooltip(this.hovered);
        }

        updateFish(fish, dt, pointer, pointerActive, time) {
            const p = fish.profile;
            const wasDragging = fish.dragging;
            fish.wanderTimer -= dt;
            /* Во время перетаскивания рывки не планируются и не идут. */
            if (!wasDragging) fish.burstWait -= dt;
            if (!wasDragging && fish.burstWait <= 0) {
                fish.burstLeft = 0.7 + Math.random() * 1.2;
                fish.burstWait = 2.5 + Math.random() * 5.5;
            }
            if (wasDragging) fish.burstLeft = 0;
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
            const paceTarget = wasDragging ? 1 : (fish.burstLeft > 0 ? 3.8 : 1);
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
            /* Разворот важнее разгона: пока он не закончен, рывок ждёт,
               чтобы не останавливать поворот на время ускорения. */
            /* Разворот считается незавершённым, пока корпус не довернул почти
               до нового курса: только тогда разрешаем рывок. Иначе ускорение
               успевает прокнуть на середине поворота. */
            const turnActive = !blockedTurn &&
                (pendingTurn || turnAlignment < 0.95);
            const speeding = speedingActive && !turnActive;

            if (speeding || blockedTurn) {
                /* Во время разгона или ожидания разворота тянем строго по
                   текущему носу: рыба сохраняет курс и не ускоряется в
                   новую сторону. */
                ax = Math.cos(fish.heading);
                ay = Math.sin(fish.heading);
                if (speeding) desiredHeading = fish.heading;
            }
            const turning = !wasDragging && !speeding && !blockedTurn &&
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
            const maxSpeed = wasDragging ? 1500 : p.burst;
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
            /* Зацикливание по горизонтали: выплытие справа — появление слева. */
            if (fish.x > this.tank.x + this.tank.w) fish.x = this.tank.x;
            else if (fish.x < this.tank.x) fish.x = this.tank.x + this.tank.w;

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
                           цели рыба крутится на месте. */
                        fish.turnCooldown = 2.2;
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
                                pushAx -= nx * overlap * wa * 0.8;
                                pushAy -= ny * overlap * wa * 0.8;
                                pushBx += nx * overlap * wb * 0.8;
                                pushBy += ny * overlap * wb * 0.8;
                                touched = true;
                            });
                        });

                        if (!touched) continue;
                        a.x += pushAx;
                        a.y += pushAy;
                        b.x += pushBx;
                        b.y += pushBy;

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
                   цели, чтобы не толкаться на одном месте. */
                const scatter = 18 + Math.random() * 10;
                a.vx -= nx * scatter * 0.5;
                a.vy -= ny * scatter * 0.5;
                b.vx += nx * scatter * 0.5;
                b.vy += ny * scatter * 0.5;
                this.pickTarget(a);
                this.pickTarget(b);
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
            /* Голова должна быть на расстоянии корпуса от края, иначе хвост
               уходит за стекло при развороте. */
            const mx = fish.jelly ? 12 : fish.length * 0.5 + 5;
            const my = fish.jelly ? fish.length * 0.9 + 6 : fish.length * 0.22 + 5;
            const minX = this.tank.x + mx;
            const maxX = this.tank.x + this.tank.w - mx;
            const minY = this.tank.y + my;
            const maxY = this.tank.y + this.tank.h - my;
            if (fish.x < minX) {
                fish.x = minX;
                fish.vx = Math.abs(fish.vx) * 0.35;
            } else if (fish.x > maxX) {
                fish.x = maxX;
                fish.vx = -Math.abs(fish.vx) * 0.35;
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
            /* Визуальная позиция догоняет физическую: удары, расталкивание
               и смена цели не выглядят резким рывком. */
            const follow = fish.dragging ? 1 : 1 - Math.exp(-24 * dt);
            if (!Number.isFinite(fish.visualX)) fish.visualX = fish.x;
            if (!Number.isFinite(fish.visualY)) fish.visualY = fish.y;
            fish.visualX += (fish.x - fish.visualX) * follow;
            fish.visualY += (fish.y - fish.visualY) * follow;
            fish.container.setPosition(fish.visualX, fish.visualY);
            if (!fish.dragging) fish.container.depth = active ? 9000 : fish.y;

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
                this.drawSpeedFx(fish, speed);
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
                    const amp = Math.max(2, H * p.amp);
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
                if (fish.glow.visible !== active) fish.glow.setVisible(active);
                fish.glow.setAlpha(active ? 0.22 + 0.06 * Math.sin(time / 180) : 0);
            }
            if (fish.dragging) {
                fish.zone.setPosition(fish.dragX - fish.x, fish.dragY - fish.y);
                fish.zone.setScale(Math.max(1, fish.length / 60));
            } else if (fish.zone) {
                fish.zone.setPosition(0, 0);
                fish.zone.setScale(1);
            }
            this.drawSpeedFx(fish, speed);
        }

        /* След за рыбой: мягкий сужающийся шлейф вдоль вектора движения.
           Рисуем в мировых координатах, чтобы след совпадал с реальным
           курсом, даже когда рыба уходит вверх или вниз. Несколько потоков
           расходятся к хвосту, а пузырьки убывают по дистанции — так след
           читается как вода, а не как набор одинаковых полос. */
        drawSpeedFx(fish, speed) {
            const g = this.speedFx;
            const k = fish.speedGlow;
            if (!g || k < 0.035 || speed < 1) return;
            const vx = fish.vx;
            const vy = fish.vy;
            const v = Math.hypot(vx, vy) || 1;
            const nx = vx / v;
            const ny = vy / v;
            const px = -ny;
            const py = nx;
            const bx = fish.visualX - nx * fish.length * 0.18;
            const by = fish.visualY - ny * fish.length * 0.18;
            const now = this.time.now || 0;
            const lenPulse = 1 + 0.06 * Math.sin(now / 210 + fish.phase);
            /* Длина зависит от скорости, но не схлопывается до нуля, чтобы
               при замедлении частицы не казались бегущими обратно к рыбе. */
            /* Длина следа не схлопывается при замедлении: иначе частицы
               «едут» назад к рыбе. Интенсивность регулируется k/alpha. */
            const len = (fish.length * 0.85 + Math.min(40, v * 0.08)) * lenPulse;
            const flow = (now / 1000) * (0.45 + k * 1.0);

            /* Только мягкие частицы: без прямых линий и «блоков». Они бегут
               по следу и рассеиваются к хвосту. */
            const trailCount = 12;
            for (let i = 0; i < trailCount; i += 1) {
                const base = (i + 0.5) / trailCount;
                const t = (base + flow * 0.15) % 1;
                const side = (i % 2 === 0 ? -1 : 1) * (0.03 + 0.09 * (i % 4));
                const d = len * (0.06 + t * 0.86);
                const off = fish.length * side * (0.25 + t * 0.65) +
                    Math.sin(now / 125 + i * 2.3) * fish.length * 0.018 * k;
                const radius = Math.max(0.6, 1.6 * (1 - t) * k * (0.82 + 0.18 * Math.sin(now / 90 + i)));
                const alpha = k * (0.40 - 0.30 * t) * (0.72 + 0.28 * Math.sin(now / 100 + i * 1.7));
                if (alpha <= 0.01) continue;
                g.fillStyle(i % 3 === 0 ? 0xfff6d6 : 0xeafcff, alpha);
                g.fillCircle(
                    bx - nx * d + px * off,
                    by - ny * d + py * off,
                    radius
                );
            }

            /* Более крупные и редкие пузырьки ближе к хвосту. */
            const bubbleCount = 6;
            for (let i = 0; i < bubbleCount; i += 1) {
                const base = (i + 0.4) / bubbleCount;
                const t = (base + flow * 0.12) % 1;
                const side = (i % 2 === 0 ? -1 : 1) * (0.08 + 0.05 * (i % 3));
                const d = len * (0.18 + t * 0.72);
                const off = fish.length * side * (0.3 + t * 0.55) +
                    Math.sin(now / 140 + i * 1.9) * fish.length * 0.02 * k;
                const radius = Math.max(0.7, 1.3 * (1 - t * 0.7) * k);
                const alpha = k * (0.34 - 0.24 * t) * (0.75 + 0.25 * Math.sin(now / 115 + i * 1.3));
                if (alpha <= 0.01) continue;
                g.fillStyle(0xeafcff, alpha);
                g.fillCircle(
                    bx - nx * d + px * off,
                    by - ny * d + py * off,
                    radius
                );
            }

            /* Свечение у тела убрано: оно читалось как большой пузырь. */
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

                item.sprite.y -= (item.vy - item.offsetY * 8) * dt;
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

            /* След за быстрой рыбой. */
            this.trailTimer -= dt;
            if (this.trailTimer <= 0 && !this.reduced) {
                this.trailTimer = 0.35;
                const fast = this.fish.find((fish) => !fish.dragging &&
                    Math.hypot(fish.vx, fish.vy) > fish.profile.cruise * 1.35);
                if (fast) {
                    const tailX = fast.x - Math.cos(fast.heading) * fast.length * 0.5;
                    const tailY = fast.y - Math.sin(fast.heading) * fast.length * 0.5;
                    const bubble = this.add.image(
                        tailX + (Math.random() - 0.5) * 8,
                        tailY + (Math.random() - 0.5) * 8,
                        'aqua-bubble'
                    );
                    bubble.setScale(0.24 + Math.random() * 0.22);
                    bubble.setAlpha(0.32);
                    this.tweens.add({
                        targets: bubble,
                        x: bubble.x + (Math.random() - 0.5) * 10,
                        y: bubble.y - 18 - Math.random() * 10,
                        alpha: 0,
                        scale: 0.1,
                        duration: 700 + Math.random() * 400,
                        onComplete: () => bubble.destroy()
                    });
                }
            }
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
