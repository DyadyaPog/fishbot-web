/* Бездна: сама сцена погружения батискафа (HorrorAbyssScene).
   Сцена берёт готовые части из AbyssKit: звук (Kit.audio), текстуры и модели
   (Kit.createTextures, Kit.drawMidObject, Kit.drawAbyssHorror) и эффекты
   камеры (Kit.AbyssCameraPostFX). Здесь только логика кадра: глубина, скорость,
   свет, частицы, обломки, силуэты, скримеры, разрыв кадра и HUD.
   Сцена не создаёт Phaser.Game и не знает про вкладки — это делает main.js. */
(function () {
    'use strict';

    const Kit = window.AbyssKit;
    const audio = Kit.audio;
    const AbyssCameraPostFX = Kit.AbyssCameraPostFX;
    const createTextures = Kit.createTextures;
    const drawMidObject = Kit.drawMidObject;
    const drawAbyssHorror = Kit.drawAbyssHorror;

    class HorrorAbyssScene extends window.Phaser.Scene {
        constructor() {
            super('HorrorAbyssScene');
            this.depth = 0;
            this.baseSpeed = 140;
            this.currentSpeed = 140;
            this.particles = [];
            this.horrors = [];
            this.midObjects = [];
            this.lightShafts = [];
            this.nextHorrorDepth = 350;
            this.nextMidDepth = 240;
            this.flickerTimer = 0;
            this.glitchSpike = 0;
            this.lastDepth = 0;
            this.surge = 0;
            this.nextSurgeTime = 9000;
            this.tremor = 0;
            this.tremorTimer = 3;
            this.dipTimer = 0;
            this.dipDuration = 0.4;
            this.nextDipTime = 15000;
            this.tearTimer = 0;
            this.tearDuration = 0.3;
            this.tearLevel = 1;
            this.tearSeed = 0;
            this.nextTearTime = 6000;
            this.updateErrors = 0;
            this._updateErrorLogged = false;
            this.seismo = new Array(40).fill(0);
            this.seismoLevel = 0;
            this.nearFactor = 0;
            this.lampAlpha = 0;
            this.pointerX = 0;
            this.pointerY = 0;
            this.pointerSeen = false;
            this.lightX = 0;
            this.lightY = 0;
            this._hudFs = 0;
            this.draggingVolume = false;
            this.muteRect = null;
            this.sliderRect = null;
            this.logEntries = [];
            // Эхолот дна: опорные точки рельефа, новые добавляются по мере спуска
            this.echoPoints = [];
            this.echoStep = 15;
            this.nextEchoDepth = 0;
            this.echoSeed = 0;
            this.echoRavine = 0;
            this.nextLogTime = 6000;
            this.nextMile = 1000;
            this.errorFlashTimer = 0;
            this.errorFlashDuration = 0;
        }

        create() {
            Kit.scene = this;
            const Phaser = window.Phaser;
            const { width, height } = this.scale;

            if (this.game.renderer.type === Phaser.WEBGL) {
                this.cameras.main.setPostPipeline(AbyssCameraPostFX);
                this.camFX = this.cameras.main.getPostPipeline(AbyssCameraPostFX);
            }

            createTextures(this);
            this.bgGraphics = this.add.graphics();

            // Лучи света сверху (видны только на малой глубине)
            for (let i = 0; i < 5; i++) {
                const img = this.add.image(0, 0, 'light_shaft');
                img.setOrigin(0.5, 0);
                img.setBlendMode(Phaser.BlendModes.ADD);
                img.setDepth(3);
                img.setRotation(Phaser.Math.FloatBetween(-0.22, 0.22));
                img.setAlpha(0);
                this.lightShafts.push({
                    img: img,
                    nx: (i + 0.5) / 5 + Phaser.Math.FloatBetween(-0.06, 0.06),
                    w: Phaser.Math.FloatBetween(90, 220),
                    baseAlpha: Phaser.Math.FloatBetween(0.10, 0.24),
                    phase: Phaser.Math.FloatBetween(0, Math.PI * 2)
                });
            }

            const textureKeys = ['debris_bokeh', 'debris_flake', 'debris_fiber'];
            for (let i = 0; i < 260; i++) {
                const tex = Phaser.Utils.Array.GetRandom(textureKeys);
                const sprite = this.add.image(0, 0, tex);
                sprite.setDepth(10);
                const p = {
                    sprite: sprite,
                    kind: tex,
                    x: 0,
                    y: 0,
                    z: Phaser.Math.FloatBetween(0.05, 1.0),
                    rotSpeed: 0,
                    baseScale: 1,
                    speedMult: 1,
                    phase: Phaser.Math.FloatBetween(0, Math.PI * 2),
                    swayAmp: 0
                };
                this.resetParticle(p, false);
                this.particles.push(p);
            }

            this.murkyWater = this.add.tileSprite(width / 2, height / 2, width * 1.5, height * 1.5, 'murk');
            this.murkyWater.setBlendMode(Phaser.BlendModes.MULTIPLY);
            this.murkyWater.setAlpha(0.7);
            this.murkyWater.setDepth(20);

            // Конус прожектора: вытянутый луч от фонаря вниз
            this.cone = this.add.image(width / 2, height / 2, 'horror_cone');
            this.cone.setOrigin(0.5, 0.02);
            this.cone.setBlendMode(Phaser.BlendModes.ADD);
            this.cone.setAlpha(0);
            // Выше виньетки (100): иначе свет гаснет по краям экрана и сверху
            this.cone.setDepth(110);

            this.spotlight = this.add.image(width / 2, height / 2, 'horror_light');
            this.spotlight.setBlendMode(Phaser.BlendModes.ADD);
            this.spotlight.setAlpha(0);
            this.spotlight.setDepth(111);
            // Точка, вокруг которой кружит прожектор (плавно тянется к курсору)
            this.lightX = width / 2;
            this.lightY = height / 2;

            this.vignette = this.add.image(width / 2, height / 2, 'heavy_vignette');
            this.vignette.setDisplaySize(width, height);
            this.vignette.setDepth(100);

            // HUD приборов справа: основной блок, подписи полос, локатор, сейсмограф, журнал
            this.hudText = this.add.text(0, 0, '', {
                fontFamily: 'Courier New, monospace',
                fontSize: '18px',
                color: '#a4b9bd',
                lineSpacing: 5,
                align: 'right'
            }).setOrigin(1, 0).setDepth(200);

            this.hudBarsText = this.add.text(0, 0, 'ЭНЕРГИЯ\nКИСЛОРОД\nКОРПУС\nГИДРОФОН\nСЕЙСМИКА', {
                fontFamily: 'Courier New, monospace',
                fontSize: '14px',
                color: '#7d9498',
                lineSpacing: 14
            }).setDepth(200);

            this.hudSonarText = this.add.text(0, 0, 'ГИДРОЛОКАТОР', {
                fontFamily: 'Courier New, monospace',
                fontSize: '14px',
                color: '#7d9498',
                align: 'right'
            }).setOrigin(1, 0).setDepth(200);

            this.hudWaveText = this.add.text(0, 0, 'СЕЙСМОГРАФ', {
                fontFamily: 'Courier New, monospace',
                fontSize: '14px',
                color: '#7d9498',
                align: 'right'
            }).setOrigin(1, 0).setDepth(200);

            this.hudLogText = this.add.text(0, 0, '', {
                fontFamily: 'Courier New, monospace',
                fontSize: '14px',
                color: '#6a8185',
                lineSpacing: 4,
                align: 'right'
            }).setOrigin(1, 0).setDepth(200);

            this.hudSoundText = this.add.text(0, 0, 'ЗВУК', {
                fontFamily: 'Courier New, monospace',
                fontSize: '14px',
                color: '#7d9498',
                align: 'right'
            }).setOrigin(1, 0).setDepth(200);

            // Левый блок HUD: показания, подписи и нижняя шкала курса
            this.hudLeftText = this.add.text(0, 0, '', {
                fontFamily: 'Courier New, monospace',
                fontSize: '14px',
                color: '#a4b9bd',
                lineSpacing: 5
            }).setDepth(200);
            this.hudLeftLabel2 = this.add.text(0, 0, 'ЭХОЛОТ ДНА', {
                fontFamily: 'Courier New, monospace',
                fontSize: '14px',
                color: '#7d9498'
            }).setDepth(200);
            // Подписи отметок глубины над эхолотом (500, 1000, ...)
            this.echoLabels = [];
            for (let i = 0; i < 3; i++) {
                this.echoLabels.push(this.add.text(0, 0, '', {
                    fontFamily: 'Courier New, monospace',
                    fontSize: '14px',
                    color: '#7d9498',
                    align: 'center'
                }).setOrigin(0.5, 0).setDepth(200));
            }
            this.hudBottomText = this.add.text(0, 0, '', {
                fontFamily: 'Courier New, monospace',
                fontSize: '14px',
                color: '#a4b9bd',
                align: 'center'
            }).setOrigin(0.5, 0).setDepth(200);
            // Подписи крупных делений шкалы курса (от 000 до 315°, до 4 в кадре)
            this.hudBottomLabels = [];
            for (let i = 0; i < 4; i++) {
                this.hudBottomLabels.push(this.add.text(0, 0, '', {
                    fontFamily: 'Courier New, monospace',
                    fontSize: '14px',
                    color: '#7d9498',
                    align: 'center'
                }).setOrigin(0.5, 0).setDepth(200));
            }

            this.gauge = this.add.graphics().setDepth(200);
            this.hudGraphics = this.add.graphics().setDepth(200);

            // Красная вспышка ERROR на камере (случайная и при столкновениях)
            this.errorText = this.add.text(0, 0, 'ERROR', {
                fontFamily: 'Courier New, monospace',
                fontSize: '28px',
                color: '#ff3b3b',
                fontStyle: 'bold'
            }).setOrigin(0.5, 0.5).setDepth(250).setAlpha(0);

            // Аппаратное ускорение: используем общую проверку, если доступна
            if (typeof window.checkHwAccel === 'function') {
                this.webglAvailable = window.checkHwAccel();
            } else {
                this.webglAvailable = false;
                if (this.game.renderer.type === Phaser.WEBGL) {
                    const gl = this.game.renderer.gl;
                    const ext = gl ? gl.getExtension('WEBGL_debug_renderer_info') : null;
                    const swRe = /swiftshader|software|llvmpipe|mesa|basic render/i;
                    if (ext) {
                        const renderer = String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || '');
                        const vendor = String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) || '');
                        this.webglAvailable = !swRe.test(renderer) && !swRe.test(vendor);
                    } else if (gl) {
                        const renderer = String(gl.getParameter(gl.RENDERER) || '');
                        const vendor = String(gl.getParameter(gl.VENDOR) || '');
                        this.webglAvailable = !swRe.test(renderer) && !swRe.test(vendor);
                    }
                }
            }
            // Дисклеймер: предупреждение о вспышках/мерцании/движении
            this.disclaimerActive = true;
            this.disclaimerContainer = this.add.container(0, 0).setDepth(300);
            this.layoutDisclaimer();

            // Кнопка mute и ползунок громкости прямо в сцене (HUD)
            this.input.on('pointerdown', (pointer) => { this.trackPointer(pointer); this.handleHudPointerDown(pointer); });
            this.input.on('pointermove', (pointer) => { this.trackPointer(pointer); this.handleHudPointerMove(pointer); });
            this.input.on('pointerup', () => { this.draggingVolume = false; });
            this.input.on('gameout', () => { this.draggingVolume = false; });

            // Дыхание камеры (зум)
            this.zoomBreathTween = this.tweens.add({
                targets: this.cameras.main,
                zoom: { from: 1.0, to: 1.028 },
                duration: 3800,
                yoyo: true,
                repeat: -1,
                ease: 'Sine.easeInOut'
            });

            this.scale.on('resize', () => this.handleResize());
            console.info('[Бездна] сцена готова, WebGL:', this.game.renderer.type === Phaser.WEBGL);
        }

        handleResize() {
            const { width, height } = this.scale;
            if (this.disclaimerContainer) this.layoutDisclaimer();
            if (this.vignette) {
                this.vignette.setPosition(width / 2, height / 2);
                this.vignette.setDisplaySize(width, height);
            }
            if (this.murkyWater) {
                this.murkyWater.setPosition(width / 2, height / 2);
                this.murkyWater.setSize(width * 1.5, height * 1.5);
            }
        }

        resetParticle(p, spawnAtBottom = true) {
            const Phaser = window.Phaser;
            const { width, height } = this.scale;
            if (spawnAtBottom) {
                p.z = 1.0;
                // При перерождении частица может сменить тип органики
                const textureKeys = ['debris_bokeh', 'debris_flake', 'debris_fiber'];
                p.kind = Phaser.Utils.Array.GetRandom(textureKeys);
                p.sprite.setTexture(p.kind);
            }

            p.x = Phaser.Math.FloatBetween(-width * 0.95, width * 0.95);
            p.y = Phaser.Math.FloatBetween(-height * 0.95, height * 0.95);
            p.phase = Phaser.Math.FloatBetween(0, Math.PI * 2);

            // Разная физика для разных типов частиц
            if (p.kind === 'debris_bokeh') {
                p.baseScale = Phaser.Math.FloatBetween(0.5, 1.8);
                p.speedMult = Phaser.Math.FloatBetween(0.7, 1.1);
                p.rotSpeed = Phaser.Math.FloatBetween(-0.3, 0.3);
                p.swayAmp = Phaser.Math.FloatBetween(8, 22);
            } else if (p.kind === 'debris_fiber') {
                p.baseScale = Phaser.Math.FloatBetween(0.4, 1.1);
                p.speedMult = Phaser.Math.FloatBetween(0.6, 0.95);
                p.rotSpeed = Phaser.Math.FloatBetween(-1.4, 1.4);
                p.swayAmp = Phaser.Math.FloatBetween(15, 35);
            } else {
                // debris_flake (хлопья)
                p.baseScale = Phaser.Math.FloatBetween(0.25, 1.2);
                p.speedMult = Phaser.Math.FloatBetween(0.8, 1.3);
                p.rotSpeed = Phaser.Math.FloatBetween(-1.1, 1.1);
                p.swayAmp = Phaser.Math.FloatBetween(6, 18);
            }

            p.sprite.setRotation(Phaser.Math.FloatBetween(0, Math.PI * 2));

            // Оттенки взвеси: у поверхности серые, с глубиной уходят в холодный зелёно-синий
            const depthK = Phaser.Math.Clamp(this.depth / 2500, 0, 1);
            const warm = [0x6e858f, 0x52646b, 0x7d8a82, 0x435259, 0x8fa3ab];
            const deep = [0x2f5c68, 0x264a55, 0x34616b, 0x1e3d47, 0x3f707c];
            const pick = Phaser.Math.Between(0, warm.length - 1);
            const mixed = Phaser.Display.Color.Interpolate.ColorWithColor(
                Phaser.Display.Color.ValueToColor(warm[pick]),
                Phaser.Display.Color.ValueToColor(deep[pick]),
                100,
                Math.round(depthK * 100)
            );
            p.sprite.setTint(Phaser.Display.Color.GetColor(mixed.r, mixed.g, mixed.b));
        }

        spawnMidObject() {
            const Phaser = window.Phaser;
            const { width, height } = this.scale;
            const type = Phaser.Utils.Array.GetRandom(['frame', 'rope', 'net', 'plate']);
            const container = this.add.container(width / 2, height / 2);
            const gfx = this.add.graphics();
            drawMidObject(gfx, type);
            container.add(gfx);
            container.setDepth(30);
            container.setAlpha(0);

            const dir = Math.random() < 0.5 ? -1 : 1;
            this.midObjects.push({
                obj: container,
                x: -dir * Phaser.Math.FloatBetween(width * 0.35, width * 0.6),
                y: Phaser.Math.FloatBetween(-height * 0.28, height * 0.28),
                z: Phaser.Math.FloatBetween(0.62, 0.85),
                vx: dir * Phaser.Math.FloatBetween(18, 48),
                rotSpeed: Phaser.Math.FloatBetween(-0.25, 0.25),
                speedMult: Phaser.Math.FloatBetween(0.85, 1.1)
            });
            this.pushLog('> обломок в поле зрения');
        }

        spawnAbyssHorror() {
            const Phaser = window.Phaser;
            const { width, height } = this.scale;
            const container = this.add.container(width / 2, height / 2);
            const gfx = this.add.graphics();
            drawAbyssHorror(gfx);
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

            // Звук прохождения гигантской массы под батискафом
            audio.playShadowThud();
            this.pushLog('> гидролокатор: крупная масса');
            this.triggerErrorFlash();
        }

        triggerBeamJumpscare() {
            return;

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


            // Шоковый звук в момент появления сущности
            audio.playJumpscare();
            this.pushLog('> БИОЛОГИЧЕСКИЙ КОНТАКТ');
            this.triggerErrorFlash();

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
                        }
            });
        }

        update(time, delta) {
            try {
                this.stepScene(time, delta);
            } catch (error) {
                // Ошибка в одном кадре не должна обрывать цикл отрисовки:
                // без перехвата Phaser перестаёт планировать следующий кадр,
                // сцена замирает, а звук при этом продолжает играть.
                this.updateErrors++;
                if (!this._updateErrorLogged) {
                    this._updateErrorLogged = true;
                    console.warn('[Бездна] ошибка в кадре сцены:', error);
                }
            }
        }

        stepScene(time, delta) {
            const Phaser = window.Phaser;
            const dt = Math.min(delta, 50) / 1000;
            const { width, height } = this.scale;
            const centerX = width / 2;
            const centerY = height / 2;
            const tSec = time * 0.001;

            // Рывки скорости: редкие подъёмы течения и винта
            if (time >= this.nextSurgeTime) {
                this.surge = Phaser.Math.FloatBetween(0.45, 1.0);
                this.nextSurgeTime = time + Phaser.Math.Between(9000, 22000);
            }
            this.surge *= Math.exp(-dt * 0.55);

            this.currentSpeed = this.baseSpeed + Math.sin(time * 0.0007) * 25 + this.surge * 110;
            // Угол спуска (дифферент) учитывается при расчёте вертикальной скорости
            const pitchDeg = -12 + Math.sin(tSec * 0.3) * 6;
            const pitchRad = Phaser.Math.DegToRad(pitchDeg);
            // Скорость спуска синхронизирована со скоростью движения и углом спуска
            if (!this.disclaimerActive) {
                this.depth += (this.currentSpeed * 0.18) * Math.cos(pitchRad) * dt;
            }

            // Синхронизируем звук с глубиной и давлением
            audio.update(dt, this.depth);

            const abyssFactor = Phaser.Math.Clamp(this.depth / 450, 0, 1);
            this.updateAbyssBackground(abyssFactor);

            // Дрейф камеры: сумма несоизмеримых синусов (плавный шум) + микродрожь двигателя
            const driftX = (Math.sin(time * 0.00053) * 0.55 + Math.sin(time * 0.00117 + 1.3) * 0.30 + Math.sin(time * 0.00031 + 4.1) * 0.35) * 18;
            const driftY = (Math.sin(time * 0.00061 + 2.1) * 0.55 + Math.cos(time * 0.00149) * 0.30 + Math.sin(time * 0.00027 + 0.7) * 0.35) * 12;
            this.tremorTimer -= dt;
            if (this.tremorTimer <= 0) {
                this.tremor = Phaser.Math.FloatBetween(0.5, 1.0);
                this.tremorTimer = Phaser.Math.FloatBetween(2.5, 7.0);
            }
            this.tremor = Math.max(0, this.tremor - dt * 2.5);
            const engineX = Math.sin(time * 0.021) * 0.35 + Math.sin(time * 0.037 + 1.0) * 0.22;
            const engineY = Math.cos(time * 0.019) * 0.35 + Math.sin(time * 0.029 + 2.0) * 0.22;
            // Движение камеры под углом спуска (вперёд и вниз)
            const pitchCamRad = Phaser.Math.DegToRad(-12 + Math.sin(tSec * 0.3) * 6);
            const pitchCamX = Math.cos(pitchCamRad) * 10;
            const pitchCamY = Math.sin(pitchCamRad) * 10;
            const cam = this.cameras.main;
            cam.scrollX = driftX + engineX + pitchCamX + (Math.random() - 0.5) * 1.8 * this.tremor;
            cam.scrollY = driftY + engineY + pitchCamY + (Math.random() - 0.5) * 1.8 * this.tremor;

            // Редкий разрыв кадра: через случайные промежутки времени верх и низ
            // экрана расходятся в разные стороны. Сила события плавно нарастает и гаснет.
            if (time >= this.nextTearTime) {
                this.tearDuration = Phaser.Math.FloatBetween(0.18, 0.4);
                this.tearTimer = this.tearDuration;
                this.tearLevel = Phaser.Math.FloatBetween(0.65, 1.0);
                this.tearSeed = Phaser.Math.FloatBetween(0, 100);
                this.nextTearTime = time + Phaser.Math.Between(5000, 14000);
            }
            let tear = 0;
            if (this.tearTimer > 0) {
                this.tearTimer -= dt;
                const tearK = Phaser.Math.Clamp(this.tearTimer / this.tearDuration, 0, 1);
                tear = Math.sin(tearK * Math.PI) * this.tearLevel;
            }

            if (this.camFX) {
                this.glitchSpike = Phaser.Math.Linear(this.glitchSpike, 0, dt * 6);
                const fxMul = this.disclaimerActive ? 0 : 1;
                const depthGlitch = this.disclaimerActive ? 0 : Phaser.Math.Clamp(this.depth / 12000, 0, 0.004);
                const randomNoise = (this.disclaimerActive || this.depth <= 1500 || Math.random() >= 0.02)
                    ? 0
                    : Phaser.Math.FloatBetween(0.003, 0.009);
                // Дыхание давления: тот же ритм 0.14 Гц, что у низкого тона
                const pressurePulse = 0.5 + 0.5 * Math.sin(tSec * 0.88);
                this.camFX.aberration = (0.0012 + depthGlitch + this.glitchSpike + randomNoise + pressurePulse * 0.0006) * fxMul;

                const pressureBend = this.disclaimerActive ? 0 : Phaser.Math.Clamp(this.depth / 20000, 0, 0.06);
                this.camFX.barrel = 0.14 + pressureBend * fxMul + Math.sin(time * 0.0015) * 0.006 * fxMul + pressurePulse * 0.004 * fxMul + (this.glitchSpike * 1.5) * fxMul;

                // Небольшие помехи камеры: зерно и дёрганье строк усиливаются с глубиной
                const depthNoise = this.disclaimerActive ? 0 : Phaser.Math.Clamp(this.depth / 9000, 0, 0.025);
                this.camFX.noise = (0.022 + depthNoise + this.glitchSpike * 2.5) * fxMul;
                this.camFX.lineJitter = (0.008 + (this.depth > 1200 ? 0.008 : 0) + this.glitchSpike * 1.2) * fxMul;

                // Размытие к краям иллюминатора
                this.camFX.edgeBlur = 0.45 + pressureBend * 3.0;

                // Разрыв кадра: сила события и его случайный код
                this.camFX.tear = this.disclaimerActive ? 0 : tear;
                this.camFX.tearSeed = this.tearSeed;
                this.camFX.waterWave = this.disclaimerActive ? 0 : 0.002;
            }

            let lightIntensity = abyssFactor * 0.42;
            // Плановые просадки прожектора на любой глубине
                if (time >= this.nextDipTime) {
                    this.dipDuration = Phaser.Math.FloatBetween(0.35, 0.9);
                    this.dipTimer = this.dipDuration;
                    this.nextDipTime = time + Phaser.Math.Between(18000, 38000);
                }
                if (this.dipTimer > 0) {
                    this.dipTimer -= dt;
                    const k = Phaser.Math.Clamp(1 - this.dipTimer / this.dipDuration, 0, 1);
                    lightIntensity *= 0.06 + k * 0.94;
                }
                // Случайные подмигивания на глубине
                if (this.depth > 600) {
                    if (Math.random() < 0.015) {
                        this.flickerTimer = Phaser.Math.FloatBetween(0.05, 0.25);
                    }
                    if (this.flickerTimer > 0) {
                        this.flickerTimer -= dt;
                        lightIntensity *= Phaser.Math.FloatBetween(0.05, 0.25);
                    }
                }

            // Луч и пятно — один источник света: общая яркость и общее затухание
            // при просадках прожектора, скримере и неглубоком старте.
            const lampAlpha = Phaser.Math.Clamp(lightIntensity, 0, 1);
            this.lampAlpha = lampAlpha;
            this.spotlight.setAlpha(lampAlpha);

            // Прожектор плавно тянется к курсору (пока курсор не двигали — к центру)
            // и кружит вокруг него по орбите с чуть большей зоной отклонения,
            // чем прежнее покачивание у центра.
            const targetX = this.pointerSeen ? this.pointerX : centerX;
            const targetY = this.pointerSeen ? this.pointerY : centerY;
            const followK = Phaser.Math.Clamp(dt * 3.2, 0, 1);
            this.lightX += (targetX - this.lightX) * followK;
            this.lightY += (targetY - this.lightY) * followK;
            const orbitR = Phaser.Math.Clamp(78 - this.depth / 450, 46, 78);
            const orbitX = Math.sin(time * 0.0013) * orbitR + Math.cos(time * 0.0031) * orbitR * 0.45;
            const orbitY = Math.cos(time * 0.0011) * orbitR + Math.sin(time * 0.0027) * orbitR * 0.45;
            this.spotlight.x = Phaser.Math.Clamp(this.lightX + orbitX, 0, width);
            this.spotlight.y = Phaser.Math.Clamp(this.lightY + orbitY, 0, height);
            const beamScale = Phaser.Math.Clamp(1.1 - (this.depth / 15000), 0.55, 1.1);
            this.spotlight.setScale(beamScale);

            // Конус прожектора: источник света вынесен за верхний край кадра,
            // чтобы луч входил в кадр сверху, а не светил из камеры.
            // Длина луча равна расстоянию от источника до пятна, ширина на конце —
            // диаметру пятна: край луча совпадает с краем пятна.
            const lampX = centerX + driftX * 0.5;
            const lampY = -height * 0.12 + driftY * 0.5;
            const beamDX = this.spotlight.x - lampX;
            const beamDY = this.spotlight.y - lampY;
            const beamLen = Math.sqrt(beamDX * beamDX + beamDY * beamDY);
            // В текстуре конуса полуширина луча на конце — 202 из 512 px.
            // Пятно (horror_light) светится на радиусе 230 из 512 px, масштаб пятна = beamScale.
            let beamWidth = (512 * 230 * beamScale) / 202;
            // Курсор близко к источнику: луч укорачивается, и если ширину не менять,
            // текстура конуса сжимается в плоскую полосу. Поэтому при коротком
            // луче сужаем его пропорционально длине.
            const refLen = height * 0.58;
            if (beamLen < refLen) beamWidth *= Phaser.Math.Clamp(beamLen / refLen, 0, 1);
            this.cone.setPosition(lampX, lampY);
            this.cone.setDisplaySize(beamWidth, Math.max(beamLen, 8));
            this.cone.rotation = Math.atan2(beamDY, beamDX) - Math.PI / 2;
            this.cone.setAlpha(lampAlpha * 1.15);

            // Скримеры (глаза, зубы) отключены.

            // Муть плывёт относительно частиц и вращается
            this.murkyWater.rotation -= 0.02 * dt;
            this.murkyWater.tilePositionX += this.currentSpeed * 0.22 * dt;
            this.murkyWater.tilePositionY -= 9 * dt;
            this.murkyWater.setAlpha(Phaser.Math.Clamp(0.7 * (1 - abyssFactor), 0, 0.7));

            const depthTint = Phaser.Math.Clamp(this.depth / 2500, 0, 1);

            for (let i = 0; i < this.particles.length; i++) {
                const p = this.particles[i];
                p.z -= (this.currentSpeed * 0.003 * p.speedMult) * dt;

                if (p.z <= 0.04) this.resetParticle(p, true);

                // Плавное завихрение в потоке воды (синусоидальный дрейф)
                const swayX = Math.sin(tSec * 1.1 + p.phase) * p.swayAmp;
                const swayY = Math.cos(tSec * 0.9 + p.phase) * p.swayAmp;

                const perspective = 1 / p.z;
                const screenX = centerX + (p.x + swayX) * perspective;
                const screenY = centerY + (p.y + swayY) * perspective;

                p.sprite.setPosition(screenX, screenY);

                // Эффект расфокусировки вблизи объектива: при z < 0.22 частица сильнее расплывается
                const nearBlurScale = p.z < 0.22 ? (1 + (0.22 - p.z) * 3.5) : 1;
                p.sprite.setScale(p.baseScale * perspective * 0.36 * nearBlurScale);
                p.sprite.rotation += p.rotSpeed * dt;

                // Освещённость в конусе прожектора с мягким градиентом
                const lightRadius = 230 * beamScale;
                const distToLight = Phaser.Math.Distance.Between(screenX, screenY, this.spotlight.x, this.spotlight.y);
                const inLight = Phaser.Math.Clamp(1 - distToLight / lightRadius, 0, 1);
                const smoothLight = inLight * inLight; // Квадратичный спад света выглядит как настоящий луч в воде

                let fade = 1;
                if (p.z > 0.72) fade = (1 - p.z) / 0.28; // Мягкое проявление из темноты вдалеке
                if (p.z < 0.22) fade = p.z / 0.22;        // Мягкое растворение при расфокусе у стекла

                // Боке-частицы всегда чуть более полупрозрачные
                const kindAlpha = p.kind === 'debris_bokeh' ? 0.55 : 0.85;
                // 0.06 — слабая холодная подсветка с краёв, чтобы взвесь читалась и вне луча
                const visibility = (1 - abyssFactor) * 0.65 + (smoothLight * lightIntensity * 2.4) + 0.06;

                p.sprite.setAlpha(Phaser.Math.Clamp(fade * visibility * kindAlpha * (1 - depthTint * 0.3), 0, 0.82));
            }

            // Лучи света сверху: гаснут с глубиной
            const shaftFade = Phaser.Math.Clamp(1 - this.depth / 420, 0, 1);
            for (let i = 0; i < this.lightShafts.length; i++) {
                const s = this.lightShafts[i];
                s.img.x = s.nx * width + Math.sin(tSec * 0.25 + s.phase) * 26;
                s.img.y = -height * 0.22;
                s.img.setDisplaySize(s.w, height * 1.15);
                s.img.setAlpha(s.baseAlpha * shaftFade);
            }

            if (this.depth >= this.nextMidDepth) {
                this.spawnMidObject();
                this.nextMidDepth = this.depth + Phaser.Math.Between(320, 780);
            }

            // Обломки на средней дистанции: проплывают близко и уходят вбок
            for (let i = this.midObjects.length - 1; i >= 0; i--) {
                const m = this.midObjects[i];
                m.z -= (this.currentSpeed * 0.0012 * m.speedMult) * dt;
                m.x += m.vx * dt;
                m.obj.rotation += m.rotSpeed * dt;

                if (m.z <= 0.06) {
                    m.obj.destroy();
                    this.midObjects.splice(i, 1);
                    continue;
                }

                const perspective = 1 / m.z;
                m.obj.setPosition(centerX + m.x * perspective, centerY + m.y * perspective);
                m.obj.setScale(perspective * 0.5);

                let alpha = 0.85;
                if (m.z > 0.5) alpha *= Phaser.Math.Clamp((0.85 - m.z) / 0.35, 0, 1);
                if (m.z < 0.2) alpha *= Phaser.Math.Clamp((m.z - 0.06) / 0.14, 0, 1);
                m.obj.setAlpha(alpha * 0.9);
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

            // Уровень сигнала ближайших объектов и сейсмограф (для HUD)
            let nearest = 99;
            for (let i = 0; i < this.horrors.length; i++) nearest = Math.min(nearest, this.horrors[i].z);
            for (let i = 0; i < this.midObjects.length; i++) nearest = Math.min(nearest, this.midObjects[i].z * 1.5);
            this.nearFactor = Phaser.Math.Clamp(1 - nearest, 0, 1);
            const seismoBase = 0.08 + Phaser.Math.Clamp(this.depth / 4000, 0, 1) * 0.12
                + 0 + this.nearFactor * 0.3;
            this.seismoLevel = seismoBase;
            this.seismo.shift();
            this.seismo.push((Math.random() - 0.5) * 2 * seismoBase + Math.sin(tSec * 6.0) * 0.05);

            // Эхолот дна: новая случайная точка рельефа каждые echoStep метров спуска
            while (this.depth >= this.nextEchoDepth) {
                const prev = this.echoPoints.length ? this.echoPoints[this.echoPoints.length - 1].height : 0.45;
                const deepK = Phaser.Math.Clamp(this.depth / 12000, 0, 1);
                // Базовый тренд рельефа: медленные волны (плато/склоны) с глубиной
                const trend = 0.45 + Math.sin(this.nextEchoDepth * 0.0007) * 0.18
                    + Math.sin(this.nextEchoDepth * 0.0021 + 1.7) * 0.09;
                // Случайный шаг, амплитуда растёт с глубиной
                const step = Phaser.Math.FloatBetween(-0.10, 0.10) * (1 + deepK * 0.7);
                let h = prev * 0.65 + trend * 0.35 + step;
                // Редкие крупные события: хребет, каньон, плато, овраг, терраса, отмель
                const r = Math.random();
                if (this.echoRavine > 0) {
                    // Продолжение оврага: несколько точек подряд уходят вниз
                    h -= Phaser.Math.FloatBetween(0.15, 0.32);
                    this.echoRavine--;
                } else if (r < 0.03) h += Phaser.Math.FloatBetween(0.28, 0.48);          // хребет
                else if (r < 0.06) h -= Phaser.Math.FloatBetween(0.28, 0.48);            // каньон
                else if (r < 0.09) this.echoRavine = Phaser.Math.Between(2, 5);          // начало оврага
                else if (r < 0.12) h += (0.45 - prev) * 0.5;                            // плато (выравнивание)
                else if (r < 0.15) h -= Phaser.Math.FloatBetween(0.15, 0.28);           // терраса (уступ вниз)
                else if (r < 0.18) h += Phaser.Math.FloatBetween(0.12, 0.24);            // отмель (подъём)
                // Мелкий шум для натуральности
                h += (Math.random() - 0.5) * 0.04;
                // Каменистость чаще на больших глубинах
                const rock = Math.random() < 0.2 + deepK * 0.2;
                this.echoPoints.push({ depth: this.nextEchoDepth, height: Phaser.Math.Clamp(h, 0.06, 0.96), rock: rock });
                this.nextEchoDepth += this.echoStep;
                // храним только то, что влезает в окно эхолота (с запасом)
                if (this.echoPoints.length > 320) this.echoPoints.shift();
            }

            // Журнал событий и отметки глубины
            if (time >= this.nextLogTime) {
                let pool;
                if (this.depth < 600) {
                    pool = ['> коррекция курса', '> насос: норма', '> связь: помехи растут', '> датчик солёности: норма'];
                } else if (this.depth < 3000) {
                    pool = ['> микротрещина корпуса', '> скачок давления', '> гидрофон: посторонний шум', '> коррекция курса', '> датчик температуры: сбой'];
                } else {
                    pool = ['> перегрев обшивки', '> гидрофон: неопознанный сигнал', '> сбой датчика температуры', '> корпус: нагрузка растёт', '> связь: потеря пакетов'];
                }
                this.pushLog(Phaser.Utils.Array.GetRandom(pool));
                this.nextLogTime = time + Phaser.Math.Between(6000, 14000);
            }
            if (this.depth >= this.nextMile) {
                this.pushLog(`> отметка ${this.nextMile} м`);
                this.nextMile += 1000;
            }

            // Красная вспышка ERROR: случайная короткая и при столкновениях (только после дисклеймера)
            if (!this.disclaimerActive) {
                if (this.errorFlashTimer > 0) {
                    this.errorFlashTimer -= dt;
                    const k = Math.sin((1 - this.errorFlashTimer / this.errorFlashDuration) * Math.PI);
                    if (this.errorText) this.errorText.setAlpha(k * 0.9);
                } else {
                    if (this.errorText) this.errorText.setAlpha(0);
                    if (Math.random() < dt * 0.06) this.triggerErrorFlash();
                }
            } else {
                if (this.errorText) this.errorText.setAlpha(0);
            }

            this.updateHorrorHUD();
        }

        pushLog(text) {
            this.logEntries.push({ text: text, time: this.time.now });
            if (this.logEntries.length > 2) this.logEntries.shift();
        }

        layoutDisclaimer() {
            if (!this.disclaimerContainer) return;
            // Отключаем интерактивность до уничтожения, чтобы не осталось висячих обработчиков
            this.disclaimerContainer.getAll().forEach((child) => {
                if (child && child.input) child.disableInteractive();
            });
            this.disclaimerContainer.removeAll(true);
            const dw = this.scale.width;
            const dh = this.scale.height;
            const panelW = Math.min(520, dw - 80);
            const panelH = 260;
            const px = (dw - panelW) / 2;
            const py = (dh - panelH) / 2;
            const bg = this.add.graphics();
            bg.fillStyle(0x0a1418, 0.92);
            bg.fillRect(px, py, panelW, panelH);
            bg.lineStyle(2, 0x9fb6ba, 0.9);
            bg.strokeRect(px, py, panelW, panelH);
            this.disclaimerContainer.add(bg);
            const title = this.add.text(dw / 2, py + 24, 'ВНИМАНИЕ', {
                fontFamily: 'Courier New, monospace',
                fontSize: '22px',
                color: '#ff3b3b',
                fontStyle: 'bold',
                align: 'center'
            }).setOrigin(0.5, 0);
            this.disclaimerContainer.add(title);
            const body = this.add.text(dw / 2, py + 60, 'Сцена содержит вспышки, мерцание,\nдвижение камеры и резкие эффекты.\nЕсли у вас есть чувствительность к\nтаким стимулам, не продолжайте.', {
                fontFamily: 'Courier New, monospace',
                fontSize: '16px',
                color: '#a4b9bd',
                align: 'center',
                lineSpacing: 6
            }).setOrigin(0.5, 0);
            this.disclaimerContainer.add(body);
            const btnY = py + panelH - 50;
            const btnW = 150;
            const btnH = 36;
            const okX = dw / 2 - btnW - 10;
            const cancelX = dw / 2 + 10;
            const makeBtn = (x, label, color, cb) => {
                const g = this.add.graphics();
                g.fillStyle(color, 0.85);
                g.fillRect(x, btnY, btnW, btnH);
                g.lineStyle(1, 0x9fb6ba, 0.9);
                g.strokeRect(x, btnY, btnW, btnH);
                const t = this.add.text(x + btnW / 2, btnY + btnH / 2, label, {
                    fontFamily: 'Courier New, monospace',
                    fontSize: '16px',
                    color: '#0a1418',
                    fontStyle: 'bold'
                }).setOrigin(0.5, 0.5);
                const zone = this.add.zone(x, btnY, btnW, btnH).setOrigin(0, 0).setInteractive({ useHandCursor: true });
                zone.on('pointerdown', cb);
                this.disclaimerContainer.add([g, t, zone]);
            };
            makeBtn(okX, 'ПРОДОЛЖИТЬ', 0x7fa2a8, () => { this.hideDisclaimer(); });
            makeBtn(cancelX, 'НАЗАД', 0xc23a3a, () => { this.exitDisclaimer(); });
            this.disclaimerContainer.setVisible(this.disclaimerActive);
        }

        hideDisclaimer() {
            this.disclaimerActive = false;
            if (this.disclaimerContainer) this.disclaimerContainer.setVisible(false);
            this.showHwNotice();
        }

        showHwNotice() {
            const { width } = this.scale;
            const ok = this.webglAvailable;
            const text = ok
                ? 'Аппаратное ускорение: включено'
                : 'Аппаратное ускорение: выключено — производительность снижена';
            const color = ok ? '#7fa2a8' : '#c23a3a';
            const notice = this.add.text(width / 2, 80, text, {
                fontFamily: 'Courier New, monospace',
                fontSize: '18px',
                color: color,
                fontStyle: 'bold',
                align: 'center'
            }).setOrigin(0.5, 0).setDepth(260).setAlpha(0);
            this.tweens.add({
                targets: notice,
                alpha: { from: 0, to: 1 },
                duration: 300,
                yoyo: true,
                hold: ok ? 2400 : 60000,
                onComplete: () => { notice.destroy(); }
            });
        }

        exitDisclaimer() {
            this.disclaimerActive = false;
            if (this.disclaimerContainer) this.disclaimerContainer.setVisible(false);
            if (window.Abyss && typeof window.Abyss.setActive === 'function') window.Abyss.setActive(false);
            if (window.showTab) window.showTab(window.__abyssPreviousTab || 'profile');
        }

        resetDisclaimer() {
            this.disclaimerActive = true;
            this.errorFlashTimer = 0;
            this.errorFlashDuration = 0;
            if (this.errorText) this.errorText.setAlpha(0);
            if (this.disclaimerContainer) {
                this.layoutDisclaimer();
                this.disclaimerContainer.setVisible(true);
            }
        }

        triggerErrorFlash() {
            const Phaser = window.Phaser;
            const { width, height } = this.scale;
            this.errorFlashDuration = Phaser.Math.FloatBetween(0.2, 0.5);
            this.errorFlashTimer = this.errorFlashDuration;
            if (this.errorText) {
                this.errorText.setPosition(
                    Phaser.Math.Between(Math.round(width * 0.25), Math.round(width * 0.75)),
                    Phaser.Math.Between(Math.round(height * 0.25), Math.round(height * 0.75))
                );
                this.errorText.setText(`ERROR ${Phaser.Math.Between(1000, 9999)}`);
            }
        }

        trackPointer(pointer) {
            this.pointerX = pointer.x;
            this.pointerY = pointer.y;
            this.pointerSeen = true;
        }

        // Экранная точка → координаты HUD. Сцена рисуется через PostFX камеры
        // (бочка, рябь) и с учётом зума и сдвига камеры, поэтому видимое
        // положение кнопок отличается от их логических координат. Здесь
        // повторяется формула шейдера (обратное преобразование), а затем
        // точка переводится в мировые координаты камерой.
        pointerToHud(pointer) {
            const width = this.scale.width;
            const height = this.scale.height;
            let ux = (pointer.x / width) * 2 - 1;
            let uy = (pointer.y / height) * 2 - 1;
            const fx = this.camFX;
            const barrel = fx ? fx.barrel : 0.14;
            const wave = fx ? fx.waterWave : 0;
            const time = this.game.loop.time / 1000;
            const k = 1 + barrel * (ux * ux + uy * uy);
            ux *= k;
            uy *= k;
            if (wave) {
                ux += Math.sin(uy * 6 + time * 1.4) * wave;
                uy += Math.cos(ux * 5 + time * 1.1) * wave;
            }
            const sx = (ux * 0.5 + 0.5) * width;
            const sy = (uy * 0.5 + 0.5) * height;
            const world = this.cameras.main.getWorldPoint(sx, sy);
            return { x: world.x, y: world.y };
        }

        volumeFromPoint(point) {
            const r = this.sliderRect;
            if (!r) return;
            audio.setVolume((point.x - r.x) / r.w);
        }

        toggleFullscreen() {
            const canvas = this.game.canvas;
            try {
                if (document.fullscreenElement) {
                    if (document.exitFullscreen) document.exitFullscreen();
                } else if (canvas && canvas.requestFullscreen) {
                    const result = canvas.requestFullscreen();
                    if (result && typeof result.catch === 'function') result.catch(() => {});
                }
            } catch (error) { /* полноэкранный режим недоступен */ }
        }

        handleHudPointerDown(pointer) {
            const p = this.pointerToHud(pointer);
            const m = this.muteRect;
            if (m && p.x >= m.x && p.x <= m.x + m.w && p.y >= m.y && p.y <= m.y + m.h) {
                audio.setMuted(!audio.muted);
                return;
            }
            const f = this.fullscreenRect;
            if (f && p.x >= f.x && p.x <= f.x + f.w && p.y >= f.y && p.y <= f.y + f.h) {
                this.toggleFullscreen();
                return;
            }
            // Зона ползунка не должна заходить на кнопку полного экрана
            const s = this.sliderRect;
            const zoneRight = this.fullscreenRect ? this.fullscreenRect.x - 12 : (s ? s.x + s.w + 10 : 0);
            if (s && p.x >= s.x - 10 && p.x <= zoneRight && p.y >= s.y - 12 && p.y <= s.y + 12) {
                this.draggingVolume = true;
                if (audio.muted) audio.setMuted(false);
                this.volumeFromPoint(p);
            }
        }

        handleHudPointerMove(pointer) {
            if (!this.draggingVolume) return;
            this.volumeFromPoint(this.pointerToHud(pointer));
        }

        garble(text, seed) {
            let out = '';
            for (let i = 0; i < text.length; i++) {
                const ch = text[i];
                if (ch >= '0' && ch <= '9' && ((seed * 7 + i * 13) % 5 === 0)) out += '?';
                else out += ch;
            }
            return out;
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
            this.bgGraphics.fillRect(-60, -60, width + 120, height + 120);
        }

        updateHorrorHUD() {
            const Phaser = window.Phaser;
            const { width, height } = this.scale;
            const d = Math.floor(this.depth);
            this.lastDepth = d;
            const tSec = this.time.now * 0.001;

            // Размер текста HUD подстраивается под высоту окна (12…18 px)
            const fs = Phaser.Math.Clamp(Math.round(height / 56), 12, 18);
            const fsSmall = Math.max(10, fs - 4);
            const barsSpacing = Math.round(fsSmall * 0.9) + 4;
            if (this._hudFs !== fs) {
                this._hudFs = fs;
                this.hudText.setFontSize(fs);
                this.hudBarsText.setFontSize(fsSmall);
                this.hudSonarText.setFontSize(fsSmall);
                this.hudWaveText.setFontSize(fsSmall);
                this.hudLogText.setFontSize(fsSmall);
                this.hudSoundText.setFontSize(fsSmall);
                this.hudLeftText.setLineSpacing(5);
                this.hudBottomText.setFontSize(fsSmall);
                for (let i = 0; i < this.hudBottomLabels.length; i++) this.hudBottomLabels[i].setFontSize(fsSmall);
                this.hudBarsText.setLineSpacing(barsSpacing);
            }

            const rightX = width - 52;
            const panelW = Math.min(300, Math.round(fs * 14.5));
            const topY = 24;
            const lineH = Math.round(fs * 0.92) + 5;
            const textY = topY + fs + 12;
            const barsY = textY + 12 * lineH + 6;
            const rowPitch = fsSmall + barsSpacing;

            const pressure = (1 + this.depth * 0.1).toFixed(1);
            const temperature = (2.6 - Phaser.Math.Clamp(this.depth / 1800, 0, 1) * 1.9 + Math.sin(this.depth * 0.013) * 0.05).toFixed(1);
            const roll = (Math.sin(tSec * 0.42) * 2.4 + Math.sin(tSec * 1.1) * 0.7).toFixed(1);
            const pitchRadHud = Phaser.Math.DegToRad(-12 + Math.sin(tSec * 0.3) * 6);
            const speed = (this.currentSpeed * 0.18 * Math.cos(pitchRadHud)).toFixed(1);
            const energy = Math.max(4, Math.floor(96 - this.depth * 0.004));
            const oxygen = Math.max(18, Math.floor(98 - this.depth * 0.0007));
            const hull = Math.max(32, Math.floor(100 - this.depth * 0.0016 - Math.abs(Math.sin(tSec * 0.3)) * 0.6));
            const visibility = Math.max(2, Math.floor(60 - this.depth * 0.0045));
            const hydro = (18 + Phaser.Math.Clamp(this.depth / 1000, 0, 1) * 14
                + Math.sin(tSec * 2.3) * 2 + Math.sin(tSec * 5.1) * 1.5 + Math.sin(tSec * 13.7) * 1.2
                + this.nearFactor * 22).toFixed(0);

            let status = 'СВЯЗЬ: ПОТЕРЯНА';
            this.hudText.setColor('#a4b9bd');
            if (d < 200) status = 'СВЯЗЬ: ПОМЕХИ';
            else if (d > 3000 && d % 17 === 0) status = 'СВЯЗЬ: [НЕИЗВЕСТНЫЙ СИГНАЛ]';
            else if (d > 11000) status = 'ОШИБКА ДАТЧИКА ДНА';

            // Показания датчиков иногда сбоят на большой глубине
            const glitchy = d > 3000 && d % 37 < 3;
            const pressureTxt = glitchy ? this.garble(pressure, d) : pressure;
            const temperatureTxt = glitchy ? this.garble(temperature, d + 3) : temperature;
            const rollTxt = glitchy ? this.garble(roll, d + 5) : roll;
            const speedTxt = glitchy ? this.garble(speed, d + 7) : speed;
            const hullTxt = glitchy ? this.garble(String(hull), d + 9) : String(hull);
            const visibilityTxt = glitchy ? this.garble(String(visibility), d + 11) : String(visibility);
            const hydroTxt = glitchy ? this.garble(hydro, d + 13) : hydro;

            // Подсказка о звуке, пока пользователь не кликнул по странице
            const soundHint = (!audio.ctx || audio.ctx.state === 'suspended')
                ? '\nЗВУК     : [КЛИКНИТЕ ПО ЭКРАНУ]'
                : (audio.muted ? '\nЗВУК     : ВЫКЛ' : '');

            this.hudText.setPosition(rightX, textY);
            this.hudText.setText(
                `ГЛУБИНА  : ${d} м\n` +
                `ДАВЛЕНИЕ : ${pressureTxt} АТМ\n` +
                `ТЕМПЕР.  : ${temperatureTxt} °C\n` +
                `КРЕН     : ${rollTxt}°\n` +
                `СКОРОСТЬ : ${speedTxt} м/с\n` +
                `КИСЛОРОД : ${oxygen}%\n` +
                `КОРПУС   : ${hullTxt}%\n` +
                `ЭНЕРГИЯ  : ${energy}%\n` +
                `ВИДИМОСТЬ: ${visibilityTxt} м\n` +
                `ГИДРОФОН : ${hydroTxt} дБ\n` +
                `СТАТУС   : ${status}` +
                soundHint
            );

            const g = this.hudGraphics;
            g.clear();

            // Индикаторы: связь, двигатель, прожектор, тревога
            const ledBlink = 0.5 + 0.5 * Math.sin(tSec * 3.1);
            const leds = [
                { color: d > 3000 ? 0xa08a3a : 0x4f8f6a, k: 1 },
                { color: 0x4f8f6a, k: ledBlink },
                { color: 0x6f97a0, k: Phaser.Math.Clamp((this.lampAlpha || 0) / 0.42, 0.12, 1) },
                { color: 0xa83232, k: 0.14 }
            ];
            const ledR = Math.max(3, Math.round(fs * 0.28));
            for (let i = 0; i < leds.length; i++) {
                const lx = rightX - panelW + ledR + 4 + i * (ledR * 2 + 8);
                const ly = topY + Math.round(fs * 0.45);
                g.fillStyle(leds[i].color, 0.22);
                g.fillCircle(lx, ly, ledR + 2);
                g.fillStyle(leds[i].color, 0.35 + 0.65 * leds[i].k);
                g.fillCircle(lx, ly, ledR);
            }

            // Полосы датчиков
            this.hudBarsText.setPosition(rightX - panelW, barsY);
            const hydroVal = Phaser.Math.Clamp((parseFloat(hydro) - 8) / 70, 0, 1);
            const barRows = [
                { v: energy / 96, color: 0x7fa2a8 },
                { v: oxygen / 100, color: 0x7fa2a8 },
                { v: hull / 100, color: hull < 60 ? 0xa08a3a : 0x7fa2a8 },
                { v: hydroVal, color: 0x6f8f97 },
                { v: Phaser.Math.Clamp(this.seismoLevel || 0, 0, 1), color: 0x6f8f97 }
            ];
            const barH = Math.max(5, Math.round(fs * 0.34));
            for (let i = 0; i < barRows.length; i++) {
                const by = barsY + i * rowPitch + fsSmall + 3;
                g.fillStyle(0x1b292d, 0.85);
                g.fillRect(rightX - panelW, by, panelW, barH);
                g.fillStyle(barRows[i].color, 0.9);
                g.fillRect(rightX - panelW, by, panelW * Phaser.Math.Clamp(barRows[i].v, 0, 1), barH);
                g.fillStyle(0x0d1618, 0.9);
                for (let k = 1; k < 10; k++) {
                    g.fillRect(rightX - panelW + (panelW * k) / 10, by, 1, barH);
                }
            }

            const barsBottom = barsY + barRows.length * rowPitch;
            const sonar = this.drawSonar(g, rightX, panelW, fs, fsSmall, tSec, barsBottom);
            const sonarR = sonar.sonarR;
            const sonarCY = sonar.sonarCY;

            // Сейсмограф: осциллограмма вибрации корпуса
            const waveY = sonarCY + sonarR + fsSmall + 18;
            const waveTop = waveY + fsSmall + 6;
            const waveH = Math.max(34, Math.round(fs * 2.5));
            this.hudWaveText.setPosition(rightX, waveY);
            g.lineStyle(1, 0x24363a, 0.6);
            g.strokeRect(rightX - panelW, waveTop, panelW, waveH);
            g.lineStyle(1, 0x6e858f, 0.75);
            g.beginPath();
            for (let i = 0; i < this.seismo.length; i++) {
                const px = rightX - panelW + (panelW * i) / (this.seismo.length - 1);
                const py = waveTop + waveH / 2 - Phaser.Math.Clamp(this.seismo[i], -1, 1) * (waveH / 2 - 3);
                if (i === 0) g.moveTo(px, py);
                else g.lineTo(px, py);
            }
            g.strokePath();

            // Звук: кнопка mute и ползунок громкости внизу справа, в стиле HUD
            const sndY = height - 40;
            const btn = Math.round(fs * 2.6);
            const sndLeft = rightX - panelW;
            this.muteRect = { x: sndLeft, y: sndY - btn / 2, w: btn, h: btn };
            // Кнопка полноэкранного режима — справа от ползунка громкости, с зазором 14 px
            const fsLeft = rightX - btn;
            this.fullscreenRect = { x: fsLeft, y: sndY - btn / 2, w: btn, h: btn };
            const sliderX = sndLeft + btn + 16;
            // Полоса чуть левее кнопки полного экрана (зазор 22 px)
            const sliderRight = fsLeft - 22;
            const sliderW2 = Math.max(40, sliderRight - sliderX);
            this.sliderRect = { x: sliderX, y: sndY - 5, w: sliderW2, h: 10 };
            const pointer = this.input.activePointer;
            const hp = pointer ? this.pointerToHud(pointer) : null;
            const hoverMute = hp && hp.x >= this.muteRect.x && hp.x <= this.muteRect.x + this.muteRect.w
                && hp.y >= this.muteRect.y && hp.y <= this.muteRect.y + this.muteRect.h;
            const muted = audio.muted;
            const vol = audio.volume;
            const hoverSlider = hp && hp.x >= this.sliderRect.x - 10 && hp.x <= this.sliderRect.x + this.sliderRect.w + 10
                && hp.y >= this.sliderRect.y - 12 && hp.y <= this.sliderRect.y + this.sliderRect.h + 12;
            // Зона ползунка заканчивается на 12 px раньше кнопки полного экрана
            const sliderZoneRight = this.fullscreenRect.x - 12;
            const hoverSliderFit = hoverSlider && hp.x <= sliderZoneRight;
            const col = muted ? 0x63777a : (hoverMute || hoverSliderFit ? 0xc8e0e4 : 0x9fb6ba);

            // Подсветка зоны ползунка при наведении
            if (hoverSliderFit) {
                g.fillStyle(0x9fb6ba, 0.1);
                g.fillRoundedRect(this.sliderRect.x - 8, sndY - 12, this.sliderRect.w + 16, 24, 6);
            }
            if (hoverMute) {
                g.fillStyle(0x9fb6ba, 0.12);
                g.fillRoundedRect(this.muteRect.x, this.muteRect.y, this.muteRect.w, this.muteRect.h, 6);
            }
            // иконка динамика
            const ix = this.muteRect.x + Math.round(btn * 0.2);
            g.fillStyle(col, 0.95);
            g.fillRect(ix, sndY - 4, 5, 8);
            g.fillTriangle(ix + 5, sndY - 4, ix + 12, sndY - 10, ix + 12, sndY + 10);
            g.fillTriangle(ix + 5, sndY + 4, ix + 12, sndY + 10, ix + 12, sndY - 10);
            if (!muted) {
                g.lineStyle(2, col, 0.85);
                g.beginPath();
                g.arc(ix + 14, sndY, 5, -0.85, 0.85);
                g.strokePath();
                g.beginPath();
                g.arc(ix + 14, sndY, 9, -0.85, 0.85);
                g.strokePath();
            } else {
                g.lineStyle(2, 0xa86868, 0.95);
                g.beginPath();
                g.moveTo(ix + 15, sndY - 5);
                g.lineTo(ix + 22, sndY + 5);
                g.moveTo(ix + 22, sndY - 5);
                g.lineTo(ix + 15, sndY + 5);
                g.strokePath();
            }
            // ползунок громкости
            const sx = this.sliderRect.x;
            g.fillStyle(0x1b292d, 0.9);
            const sw = this.sliderRect.w;
            g.fillRect(sx, sndY - 2, sw, 4);
            g.fillStyle(col, muted ? 0.35 : 0.9);
            g.fillRect(sx, sndY - 2, sw * vol, 4);
            for (let k = 1; k < 5; k++) {
                g.fillStyle(0x0d1618, 0.9);
                g.fillRect(sx + (sw * k) / 5, sndY - 2, 1, 4);
            }
            g.fillStyle(col, muted ? 0.5 : 1);
            g.fillCircle(sx + sw * vol, sndY, Math.max(4, Math.round(fs * 0.3)));

            // иконка полноэкранного режима: уголки рамки или стрелки внутрь в полноэкране
            const isFull = Boolean(document.fullscreenElement);
            const fr = this.fullscreenRect;
            const hoverFull = hp && hp.x >= fr.x && hp.x <= fr.x + fr.w && hp.y >= fr.y && hp.y <= fr.y + fr.h;
            if (hoverFull) {
                g.fillStyle(0x9fb6ba, 0.14);
                g.fillRoundedRect(fr.x, fr.y, fr.w, fr.h, 6);
            }
            const fcol = hoverFull ? 0xd8eef2 : (isFull ? 0x9fb6ba : 0x8fa6aa);
            const fcx = fr.x + fr.w / 2;
            const fcy = sndY;
            const fsz = Math.round(btn * 0.3);
            const fgap = Math.round(fsz * 0.55);
            g.lineStyle(2, fcol, 0.95);
            // две диагональные стрелки в противоположных углах — иконка полного экрана
            const sgn = isFull ? -1 : 1;
            const arrow = (dx, dy) => {
                const x0 = fcx + dx * fgap;
                const y0 = fcy + dy * fgap;
                g.beginPath();
                g.moveTo(x0 - dx * fsz, y0);
                g.lineTo(x0, y0);
                g.lineTo(x0, y0 - dy * fsz);
                g.strokePath();
            };
            arrow(sgn, sgn);
            arrow(-sgn, -sgn);

            // Подпись «ЗВУК» — над ползунком, его правый край на одной линии
            // с правым концом полосы, а не под кнопкой полного экрана
            this.hudSoundText.setPosition(this.sliderRect.x + this.sliderRect.w, sndY - fsSmall - 12);
            this.hudSoundText.setText(muted ? 'ЗВУК: ВЫКЛ' : `ЗВУК: ${Math.round(vol * 100)}%`);

            // Журнал событий — над блоком звука
            const now = this.time.now;
            while (this.logEntries.length && now - this.logEntries[0].time > 11000) this.logEntries.shift();
            const logY = Math.min(Math.max(waveTop + waveH + 12, sndY - fsSmall * 3 - 44), sndY - fsSmall * 2 - 28);
            this.hudLogText.setPosition(rightX, logY);
            this.hudLogText.setText(this.logEntries.map(e => e.text).join('\n'));

            this.drawDepthGauge();
            this.drawLeftHud(fs, fsSmall, tSec, d, rollTxt, energy, oxygen, hull, hydroTxt);
            this.drawBottomHud(fs, fsSmall, tSec, d);
        }

        // Левый блок HUD: хронометр, показания, авиагоризонт, эхолот дна (рельеф по спуску) и мини-бары.
        // Крупнее правого блока: шрифт fsL = fs + 4, всё остальное масштабируется от него.
        // Нижняя полоса HUD: шкала горизонта, компас и координаты.
    }

    Kit.HorrorAbyssScene = HorrorAbyssScene;
})();
