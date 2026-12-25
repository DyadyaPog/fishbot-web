/* Сцена «Бездна»: бесконечное погружение батискафа в темноту.
   Код сцены — HorrorAbyssScene: мутная взвесь, прожектор, далёкие силуэты
   и редкие скримеры после 2000 м. Поверх камеры — WebGL PostFX:
   бочкообразное искажение, водная рябь и хроматическая аберрация.
   Всё рисуется процедурно в Phaser, без внешних картинок.
   Скрипт создаёт window.Abyss с методами setActive(bool) и __debug(). */
(function () {
    'use strict';

    const canvas = document.getElementById('abyss-canvas');
    let game = null;
    let scene = null;
    let active = false;

    function hudOffsetX() {
        const content = document.querySelector('.content');
        const rect = content ? content.getBoundingClientRect() : null;
        if (rect && rect.left > 0 && rect.left < window.innerWidth - 60) return rect.left + 24;
        return 24;
    }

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
                /* Основной режим — WebGL: он нужен для PostFX-камеры.
                   Если WebGL недоступен, сцена всё равно заработает на Canvas. */
                type: webgl ? window.Phaser.WEBGL : window.Phaser.CANVAS,
                canvas,
                width: Math.max(320, window.innerWidth || 1280),
                height: Math.max(240, window.innerHeight || 720),
                backgroundColor: '#000000',
                pixelArt: false,
                /* Обязательная регистрация кастомного PostFX-пайплайна. */
                pipeline: { AbyssCameraPostFX },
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
                scene: [HorrorAbyssScene]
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

    const api = {
        available: Boolean(window.Phaser),
        setActive(value) {
            active = Boolean(value);
            if (active) {
                ensureGame();
                resizeGame();
                if (game && game.loop) {
                    if (document.visibilityState === 'hidden') game.loop.sleep();
                    else game.loop.wake();
                }
            } else if (game && game.loop) {
                game.loop.sleep();
            }
        },
        __debug() {
            return {
                available: Boolean(window.Phaser),
                game: Boolean(game),
                active,
                scene: Boolean(scene),
                renderer: game ? game.renderer.type : null,
                postFx: scene ? Boolean(scene.camFX) : null,
                size: scene ? [scene.scale.width, scene.scale.height] : null,
                depth: scene ? scene.lastDepth : null,
                horrors: scene ? scene.horrors.length : null,
                jumpscare: scene ? Boolean(scene.activeJumpscare) : null
            };
        }
    };

    window.Abyss = api;

    document.addEventListener('visibilitychange', () => {
        if (!game || !game.loop) return;
        if (!active || document.visibilityState === 'hidden') game.loop.sleep();
        else game.loop.wake();
    });

    window.addEventListener('resize', () => {
        if (active) resizeGame();
    });

    /* ------------------------------------------------------------------ */
    /* Постобработка камеры: бочка, рябь воды, хроматическая аберрация     */
    /* ------------------------------------------------------------------ */

    class AbyssCameraPostFX extends window.Phaser.Renderer.WebGL.Pipelines.PostFXPipeline {
        constructor(game) {
            super({
                game,
                name: 'AbyssCameraPostFX',
                fragShader: `
                precision mediump float;

                uniform sampler2D uMainSampler;
                uniform float uTime;
                uniform float uBarrel;
                uniform float uAberration;
                uniform float uWaterWave;

                varying vec2 outTexCoord;

                void main() {
                    vec2 uv = outTexCoord * 2.0 - 1.0;
                    float r2 = dot(uv, uv);

                    vec2 distortedUV = uv * (1.0 + uBarrel * r2);
                    distortedUV.x += sin(distortedUV.y * 6.0 + uTime * 1.4) * uWaterWave;
                    distortedUV.y += cos(distortedUV.x * 5.0 + uTime * 1.1) * uWaterWave;

                    vec2 finalUV = distortedUV * 0.5 + 0.5;

                    if (finalUV.x < 0.0 || finalUV.x > 1.0 || finalUV.y < 0.0 || finalUV.y > 1.0) {
                        gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
                        return;
                    }

                    vec2 shift = uv * uAberration;
                    float r = texture2D(uMainSampler, finalUV + shift).r;
                    float g = texture2D(uMainSampler, finalUV).g;
                    float b = texture2D(uMainSampler, finalUV - shift).b;

                    gl_FragColor = vec4(r, g, b, 1.0);
                }
                `
            });

            this.barrel = 0.14;
            this.aberration = 0.0015;
            this.waterWave = 0.002;
        }

        onPreRender() {
            this.set1f('uTime', this.game.loop.time / 1000.0);
            this.set1f('uBarrel', this.barrel);
            this.set1f('uAberration', this.aberration);
            this.set1f('uWaterWave', this.waterWave);
        }
    }

    /* ------------------------------------------------------------------ */
    /* Сцена                                                               */
    /* ------------------------------------------------------------------ */

    class HorrorAbyssScene extends window.Phaser.Scene {
        constructor() {
            super('HorrorAbyssScene');
            this.depth = 0;
            this.baseSpeed = 140;
            this.currentSpeed = 140;
            this.particles = [];
            this.horrors = [];
            this.nextHorrorDepth = 350;
            this.nextJumpscareDepth = 2000; // Скримеры активируются строго после 2000м
            this.flickerTimer = 0;
            this.activeJumpscare = null;
            this.glitchSpike = 0;
            this.lastDepth = 0;
        }

        create() {
            scene = this;
            const Phaser = window.Phaser;
            const { width, height } = this.scale;

            if (this.game.renderer.type === Phaser.WEBGL) {
                this.cameras.main.setPostPipeline(AbyssCameraPostFX);
                this.camFX = this.cameras.main.getPostPipeline(AbyssCameraPostFX);
            }

            this.createHorrorTextures();
            this.bgGraphics = this.add.graphics();

            for (let i = 0; i < 240; i++) {
                const sprite = this.add.image(0, 0, 'debris');
                const p = {
                    sprite: sprite,
                    x: 0,
                    y: 0,
                    z: Phaser.Math.FloatBetween(0.05, 1.0),
                    rotSpeed: 0,
                    baseScale: 1,
                    driftX: 0,
                    driftY: 0
                };
                this.resetParticle(p, false);
                this.particles.push(p);
            }

            this.murkyWater = this.add.tileSprite(width / 2, height / 2, width * 1.5, height * 1.5, 'murk');
            this.murkyWater.setBlendMode(Phaser.BlendModes.MULTIPLY);
            this.murkyWater.setAlpha(0.7);

            this.spotlight = this.add.image(width / 2, height / 2, 'horror_light');
            this.spotlight.setBlendMode(Phaser.BlendModes.ADD);
            this.spotlight.setAlpha(0);
            this.spotlight.setDepth(80);

            this.vignette = this.add.image(width / 2, height / 2, 'heavy_vignette');
            this.vignette.setDisplaySize(width, height);
            this.vignette.setDepth(100);

            this.hudText = this.add.text(hudOffsetX(), 24, '', {
                fontFamily: 'Courier New, monospace',
                fontSize: '16px',
                color: '#6e7f80',
                lineSpacing: 6
            }).setDepth(200);

            this.tweens.add({
                targets: this.cameras.main,
                scrollX: { from: -14, to: 14 },
                duration: 5300,
                yoyo: true,
                repeat: -1,
                ease: 'Sine.easeInOut'
            });
            this.tweens.add({
                targets: this.cameras.main,
                scrollY: { from: -10, to: 10 },
                duration: 4100,
                yoyo: true,
                repeat: -1,
                ease: 'Sine.easeInOut'
            });

            this.zoomBreathTween = this.tweens.add({
                targets: this.cameras.main,
                zoom: { from: 1.0, to: 1.028 },
                duration: 3800,
                yoyo: true,
                repeat: -1,
                ease: 'Sine.easeInOut'
            });

            // Корректная перестройка размеров при изменении окна браузера
            this.scale.on('resize', () => this.handleResize());
            console.info('[Бездна] сцена готова, WebGL:', this.game.renderer.type === Phaser.WEBGL);
        }

        handleResize() {
            const { width, height } = this.scale;
            if (this.vignette) {
                this.vignette.setPosition(width / 2, height / 2);
                this.vignette.setDisplaySize(width, height);
            }
            if (this.murkyWater) {
                this.murkyWater.setPosition(width / 2, height / 2);
                this.murkyWater.setSize(width * 1.5, height * 1.5);
            }
            if (this.hudText) this.hudText.setPosition(hudOffsetX(), 24);
        }

        resetParticle(p, spawnAtBottom = true) {
            const Phaser = window.Phaser;
            const { width, height } = this.scale;
            if (spawnAtBottom) p.z = 1.0;
            p.x = Phaser.Math.FloatBetween(-width * 0.9, width * 0.9);
            p.y = Phaser.Math.FloatBetween(-height * 0.9, height * 0.9);
            p.baseScale = Phaser.Math.FloatBetween(0.15, 1.4);
            p.rotSpeed = Phaser.Math.FloatBetween(-1.5, 1.5);
            p.driftX = Phaser.Math.FloatBetween(-15, 15);
            p.driftY = Phaser.Math.FloatBetween(-15, 15);
            p.sprite.setRotation(Phaser.Math.FloatBetween(0, Math.PI * 2));

            const tints = [0x4a5d66, 0x3b484d, 0x5c665e, 0x2a3338];
            p.sprite.setTint(Phaser.Utils.Array.GetRandom(tints));
        }

        spawnAbyssHorror() {
            const Phaser = window.Phaser;
            const { width, height } = this.scale;
            const container = this.add.container(width / 2, height / 2);
            const gfx = this.add.graphics();

            gfx.fillStyle(0x010305, 0.95);
            const radius = Phaser.Math.Between(90, 180);
            gfx.fillEllipse(0, 0, radius * 1.4, radius * 0.8);

            const limbs = Phaser.Math.Between(5, 9);
            for (let i = 0; i < limbs; i++) {
                const angle = (Math.PI * 2 / limbs) * i + Phaser.Math.FloatBetween(-0.3, 0.3);
                const len = radius * Phaser.Math.FloatBetween(1.8, 3.2);
                gfx.lineStyle(Phaser.Math.Between(6, 18), 0x010305, 0.9);
                gfx.beginPath();
                gfx.moveTo(0, 0);
                gfx.lineTo(Math.cos(angle + 0.3) * (len * 0.5), Math.sin(angle + 0.3) * (len * 0.5));
                gfx.lineTo(Math.cos(angle - 0.2) * len, Math.sin(angle - 0.2) * len);
                gfx.strokePath();
            }

            container.add(gfx);
            container.setDepth(50);

            this.horrors.push({
                obj: container,
                x: Phaser.Math.FloatBetween(-width * 0.4, width * 0.4),
                y: Phaser.Math.FloatBetween(-height * 0.4, height * 0.4),
                z: 1.0,
                rotSpeed: Phaser.Math.FloatBetween(-0.15, 0.15),
                speedMult: Phaser.Math.FloatBetween(0.6, 0.9)
            });
        }

        triggerBeamJumpscare() {
            if (this.activeJumpscare) return;

            const Phaser = window.Phaser;
            const type = Phaser.Utils.Array.GetRandom(['eye', 'maw']);
            const container = this.add.container(this.spotlight.x, this.spotlight.y);
            container.setAlpha(0);
            container.setDepth(75);

            if (type === 'eye') {
                const sclera = this.add.graphics();
                sclera.fillStyle(0x9aa8a6, 0.9);
                sclera.fillEllipse(0, 0, 260, 150);

                sclera.lineStyle(2, 0x3d1414, 0.7);
                for (let i = 0; i < 16; i++) {
                    const a = (Math.PI * 2 / 16) * i;
                    sclera.beginPath();
                    sclera.moveTo(Math.cos(a) * 125, Math.sin(a) * 70);
                    sclera.lineTo(Math.cos(a + 0.1) * 75, Math.sin(a + 0.1) * 40);
                    sclera.strokePath();
                }

                const pupil = this.add.graphics();
                pupil.fillStyle(0x1f2b29, 0.95);
                pupil.fillCircle(0, 0, 58);
                pupil.fillStyle(0x000000, 1);
                pupil.fillEllipse(0, 0, 18, 85);

                container.add([sclera, pupil]);
                container.setRotation(Phaser.Math.FloatBetween(-0.4, 0.4));

                this.tweens.add({
                    targets: pupil,
                    scaleX: 0.35,
                    duration: 180,
                    ease: 'Cubic.easeOut'
                });
            } else {
                const upperJaw = this.add.graphics();
                const lowerJaw = this.add.graphics();

                const drawTeeth = (gfx, dir) => {
                    gfx.fillStyle(0x030506, 0.98);
                    gfx.fillRect(-250, dir * 40, 500, dir * 200);
                    gfx.fillStyle(0x8c9996, 0.85);
                    for (let x = -180; x <= 180; x += 28) {
                        const toothLen = Phaser.Math.Between(45, 95);
                        gfx.beginPath();
                        gfx.moveTo(x - 8, dir * 40);
                        gfx.lineTo(x + 8, dir * 40);
                        gfx.lineTo(x + Phaser.Math.Between(-4, 4), dir * (40 - toothLen));
                        gfx.closePath();
                        gfx.fillPath();
                    }
                };

                drawTeeth(upperJaw, -1);
                drawTeeth(lowerJaw, 1);

                upperJaw.y = -70;
                lowerJaw.y = 70;
                container.add([upperJaw, lowerJaw]);
                container.setRotation(Phaser.Math.FloatBetween(-0.6, 0.6));

                this.tweens.add({ targets: upperJaw, y: -15, duration: 140, ease: 'Expo.easeIn' });
                this.tweens.add({ targets: lowerJaw, y: 15, duration: 140, ease: 'Expo.easeIn' });
            }

            this.activeJumpscare = { obj: container, type: type };

            this.cameras.main.shake(340, 0.014);
            this.flickerTimer = 0.5;
            this.glitchSpike = 0.025;

            if (this.zoomBreathTween) this.zoomBreathTween.pause();
            this.tweens.add({
                targets: this.cameras.main,
                zoom: 1.09,
                duration: 110,
                yoyo: true,
                hold: 90,
                ease: 'Expo.easeOut',
                onComplete: () => {
                    if (this.zoomBreathTween) this.zoomBreathTween.resume();
                }
            });

            this.tweens.add({
                targets: container,
                alpha: { from: 0, to: 0.92 },
                scale: { from: 0.85, to: 1.15 },
                duration: 90,
                yoyo: true,
                hold: 110,
                onComplete: () => {
                    container.destroy();
                    this.activeJumpscare = null;
                }
            });
        }

        update(time, delta) {
            const Phaser = window.Phaser;
            const dt = Math.min(delta, 50) / 1000;
            const { width, height } = this.scale;
            const centerX = width / 2;
            const centerY = height / 2;

            this.currentSpeed = this.baseSpeed + Math.sin(time * 0.0007) * 25;
            this.depth += (this.currentSpeed * 0.18) * dt;

            const abyssFactor = Phaser.Math.Clamp(this.depth / 450, 0, 1);
            this.updateAbyssBackground(abyssFactor);

            if (this.camFX) {
                this.glitchSpike = Phaser.Math.Linear(this.glitchSpike, 0, dt * 6);
                const depthGlitch = Phaser.Math.Clamp(this.depth / 12000, 0, 0.004);
                const randomNoise = (this.depth > 1500 && Math.random() < 0.02)
                    ? Phaser.Math.FloatBetween(0.003, 0.009)
                    : 0;

                this.camFX.aberration = 0.0012 + depthGlitch + this.glitchSpike + randomNoise;

                const pressureBend = Phaser.Math.Clamp(this.depth / 20000, 0, 0.06);
                this.camFX.barrel = 0.14 + pressureBend + Math.sin(time * 0.0015) * 0.006 + (this.glitchSpike * 1.5);
            }

            let lightIntensity = abyssFactor * 0.42;
            if (this.activeJumpscare) {
                lightIntensity = 0.95;
            } else if (this.depth > 600) {
                if (Math.random() < 0.015) {
                    this.flickerTimer = Phaser.Math.FloatBetween(0.05, 0.25);
                }
                if (this.flickerTimer > 0) {
                    this.flickerTimer -= dt;
                    lightIntensity *= Phaser.Math.FloatBetween(0.05, 0.25);
                }
            }

            this.spotlight.setAlpha(lightIntensity);
            this.spotlight.x = centerX + Math.sin(time * 0.0013) * 35 + Math.cos(time * 0.0031) * 15;
            this.spotlight.y = centerY + Math.cos(time * 0.0011) * 35 + Math.sin(time * 0.0027) * 15;
            const beamScale = Phaser.Math.Clamp(1.1 - (this.depth / 15000), 0.55, 1.1);
            this.spotlight.setScale(beamScale);

            if (this.depth >= this.nextJumpscareDepth) {
                this.triggerBeamJumpscare();
                this.nextJumpscareDepth = this.depth + Phaser.Math.Between(450, 1200);
            }

            if (this.activeJumpscare) {
                this.activeJumpscare.obj.setPosition(this.spotlight.x, this.spotlight.y);
            }

            this.murkyWater.rotation -= 0.02 * dt;
            this.murkyWater.setAlpha(Phaser.Math.Clamp(0.7 * (1 - abyssFactor), 0, 0.7));

            for (let i = 0; i < this.particles.length; i++) {
                const p = this.particles[i];
                p.z -= (this.currentSpeed * 0.0032) * dt;
                p.x += p.driftX * dt;
                p.y += p.driftY * dt;

                if (p.z <= 0.04) this.resetParticle(p, true);

                const perspective = 1 / p.z;
                const screenX = centerX + p.x * perspective;
                const screenY = centerY + p.y * perspective;

                p.sprite.setPosition(screenX, screenY);
                p.sprite.setScale(p.baseScale * perspective * 0.38);
                p.sprite.rotation += p.rotSpeed * dt;

                const distToLight = Phaser.Math.Distance.Between(screenX, screenY, this.spotlight.x, this.spotlight.y);
                const inLight = Phaser.Math.Clamp(1 - distToLight / (320 * beamScale), 0, 1);

                let fade = 1;
                if (p.z > 0.75) fade = (1 - p.z) * 4;
                if (p.z < 0.18) fade = p.z * 5.5;

                const visibility = (1 - abyssFactor) * 0.7 + (inLight * lightIntensity * 2.2);
                p.sprite.setAlpha(Phaser.Math.Clamp(fade * visibility, 0, 0.85));
            }

            if (this.depth >= this.nextHorrorDepth) {
                this.spawnAbyssHorror();
                this.nextHorrorDepth = this.depth + Phaser.Math.Between(450, 1400);
                this.cameras.main.shake(400, 0.0025);
                this.glitchSpike = 0.008;
            }

            for (let i = this.horrors.length - 1; i >= 0; i--) {
                const h = this.horrors[i];
                h.z -= (this.currentSpeed * 0.0018 * h.speedMult) * dt;
                h.obj.rotation += h.rotSpeed * dt;

                if (h.z <= 0.05) {
                    h.obj.destroy();
                    this.horrors.splice(i, 1);
                    continue;
                }

                const perspective = 1 / h.z;
                h.obj.setPosition(centerX + h.x * perspective, centerY + h.y * perspective);
                h.obj.setScale(perspective * 0.45);

                let alpha = h.z > 0.6 ? (1 - h.z) * 2.2 : h.z * 1.4;
                h.obj.setAlpha(Phaser.Math.Clamp(alpha, 0, 0.85));
            }

            this.updateHorrorHUD();
        }

        updateAbyssBackground(abyssFactor) {
            const Phaser = window.Phaser;
            const { width, height } = this.scale;
            this.bgGraphics.clear();

            const cTop = Phaser.Display.Color.Interpolate.ColorWithColor(
                new Phaser.Display.Color(14, 28, 36),
                new Phaser.Display.Color(1, 2, 4),
                100,
                abyssFactor * 100
            );
            const cBot = Phaser.Display.Color.Interpolate.ColorWithColor(
                new Phaser.Display.Color(5, 12, 18),
                new Phaser.Display.Color(0, 0, 1),
                100,
                abyssFactor * 100
            );

            const topHex = Phaser.Display.Color.GetColor(cTop.r, cTop.g, cTop.b);
            const botHex = Phaser.Display.Color.GetColor(cBot.r, cBot.g, cBot.b);

            this.bgGraphics.fillGradientStyle(topHex, topHex, botHex, botHex, 1);
            /* С запасом по краям: камера покачивается и слегка приближается. */
            this.bgGraphics.fillRect(-60, -60, width + 120, height + 120);
        }

        updateHorrorHUD() {
            const d = Math.floor(this.depth);
            this.lastDepth = d;
            const pressure = (1 + this.depth * 0.1).toFixed(1);
            let status = 'СВЯЗЬ: ПОТЕРЯНА';

            if (this.activeJumpscare) {
                status = 'ТРЕВОГА: БИОЛОГИЧЕСКИЙ КОНТАКТ';
                this.hudText.setColor('#a83232');
            } else {
                this.hudText.setColor('#6e7f80');
                if (d < 200) status = 'СВЯЗЬ: ПОМЕХИ';
                else if (d > 3000 && d % 17 === 0) status = 'СВЯЗЬ: [НЕИЗВЕСТНЫЙ СИГНАЛ]';
                else if (d > 11000) status = 'ОШИБКА ДАТЧИКА ДНА';
            }

            this.hudText.setText(
                `ГЛУБИНА : ${d} м\n` +
                `ДАВЛЕНИЕ: ${pressure} АТМ\n` +
                `СТАТУС  : ${status}`
            );
        }

        createHorrorTextures() {
            if (this.textures.exists('debris')) return;

            const dCanvas = this.textures.createCanvas('debris', 32, 32);
            const dCtx = dCanvas.context;
            dCtx.fillStyle = 'rgba(220, 235, 240, 0.85)';
            dCtx.beginPath();
            dCtx.moveTo(16, 4);
            dCtx.lineTo(24, 12);
            dCtx.lineTo(20, 26);
            dCtx.lineTo(10, 22);
            dCtx.lineTo(8, 10);
            dCtx.closePath();
            dCtx.fill();
            dCanvas.refresh();

            const vCanvas = this.textures.createCanvas('heavy_vignette', 512, 512);
            const vCtx = vCanvas.context;
            const vGrad = vCtx.createRadialGradient(256, 256, 60, 256, 256, 255);
            vGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
            vGrad.addColorStop(0.55, 'rgba(0, 1, 3, 0.75)');
            vGrad.addColorStop(1, 'rgba(0, 0, 0, 0.99)');
            vCtx.fillStyle = vGrad;
            vCtx.fillRect(0, 0, 512, 512);
            vCanvas.refresh();

            const lCanvas = this.textures.createCanvas('horror_light', 512, 512);
            const lCtx = lCanvas.context;
            const lGrad = lCtx.createRadialGradient(256, 256, 5, 256, 256, 230);
            lGrad.addColorStop(0, 'rgba(170, 200, 205, 0.65)');
            lGrad.addColorStop(0.4, 'rgba(90, 115, 120, 0.22)');
            lGrad.addColorStop(0.8, 'rgba(30, 45, 50, 0.05)');
            lGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
            lCtx.fillStyle = lGrad;
            lCtx.fillRect(0, 0, 512, 512);
            lCanvas.refresh();

            const mCanvas = this.textures.createCanvas('murk', 256, 256);
            const mCtx = mCanvas.context;
            mCtx.fillStyle = 'rgba(20, 30, 35, 1)';
            mCtx.fillRect(0, 0, 256, 256);
            for (let i = 0; i < 30; i++) {
                const x = Math.random() * 256;
                const y = Math.random() * 256;
                const r = 30 + Math.random() * 70;
                const g = mCtx.createRadialGradient(x, y, 0, x, y, r);
                g.addColorStop(0, 'rgba(5, 10, 12, 0.6)');
                g.addColorStop(1, 'rgba(20, 30, 35, 0)');
                mCtx.fillStyle = g;
                mCtx.beginPath();
                mCtx.arc(x, y, r, 0, Math.PI * 2);
                mCtx.fill();
            }
            mCanvas.refresh();
        }
    }
})();
