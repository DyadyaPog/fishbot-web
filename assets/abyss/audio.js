/* Бездна: процедурный звуковой движок (Web Audio API), без внешних файлов.
   Создаёт общий экземпляр Kit.audio и класс Kit.AbyssAudio.
   Файл подключается до scene.js и main.js, после phaser.min.js не обязателен. */
(function () {
    'use strict';

    const Kit = window.AbyssKit = window.AbyssKit || {};

    // Локальное хранилище браузера: состояние звука (громкость и mute)
    const STORAGE_KEY = 'fishbot.abyss.audio';

    class AbyssAudio {
        constructor() {
            this.ctx = null;
            this.masterGain = null;
            this.centerPanner = null;
            this.compressor = null;
            this.waterFilter = null;
            this.depthPadOsc = null;
            this.reverbWet = null;
            this.convolver = null;
            this.humOsc = null;
            this.humGain = null;
            this.started = false;
            this.muted = false;
            this.active = false;
            this.volume = 0.7;
            this.creakTimer = 5;
            this.loadSettings();
        }

        loadSettings() {
            try {
                const raw = window.localStorage.getItem(STORAGE_KEY);
                if (!raw) return;
                const data = JSON.parse(raw);
                if (!data || typeof data !== 'object') return;
                if (typeof data.volume === 'number' && Number.isFinite(data.volume)) {
                    this.volume = Math.max(0, Math.min(1, data.volume));
                }
                if (typeof data.muted === 'boolean') {
                    this.muted = data.muted;
                }
            } catch (e) { /* хранилище недоступно или данные повреждены */ }
        }

        saveSettings() {
            try {
                window.localStorage.setItem(STORAGE_KEY, JSON.stringify({
                    volume: this.volume,
                    muted: this.muted
                }));
            } catch (e) { /* хранилище недоступно (приватный режим, квота) */ }
        }

        init() {
            if (this.ctx) return;
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) return;

            try {
                this.ctx = new AudioCtx();

                if (this.ctx.destination.maxChannelCount >= 2) {
                    this.ctx.destination.channelCount = 2;
                }

                // 1. Компромиссный срез: 68 Гц (даёт объём и вес воды, но без дребезга динамиков)
                const subCutFilter = this.ctx.createBiquadFilter();
                subCutFilter.type = 'highpass';
                subCutFilter.frequency.value = 68;
                subCutFilter.Q.value = 0.7;

                // 2. Мягкий компрессор
                this.compressor = this.ctx.createDynamicsCompressor();
                this.compressor.threshold.value = -19;
                this.compressor.knee.value = 24;
                this.compressor.ratio.value = 5;
                this.compressor.attack.value = 0.02;
                this.compressor.release.value = 0.25;

                this.masterGain = this.ctx.createGain();
                this.masterGain.gain.setValueAtTime(0.0001, this.ctx.currentTime);

                this.centerPanner = this.ctx.createStereoPanner();
                this.centerPanner.pan.value = 0;

                this.masterGain.connect(subCutFilter);
                subCutFilter.connect(this.compressor);
                this.compressor.connect(this.centerPanner);
                this.centerPanner.connect(this.ctx.destination);

                // 3. Деликатный "дышащий" тон давления (76 Гц, плавно меняющий громкость)
                this.depthPadOsc = this.ctx.createOscillator();
                const padGain = this.ctx.createGain();
                const lfo = this.ctx.createOscillator();
                const lfoGain = this.ctx.createGain();

                this.depthPadOsc.type = 'sine';
                this.depthPadOsc.frequency.value = 76;

                // Медленное "дыхание" давления каждые ~7 секунд (не даёт динамику войти в резонанс)
                lfo.type = 'sine';
                lfo.frequency.value = 0.14;
                lfoGain.gain.value = 0.035;

                padGain.gain.value = 0.075; // Лёгкий фоновый вес, не бьёт по ушам

                lfo.connect(lfoGain);
                lfoGain.connect(padGain.gain);

                this.depthPadOsc.connect(padGain);
                padGain.connect(this.masterGain);

                this.depthPadOsc.start();
                lfo.start();

                // 4. Объёмный стерео-шум толщей воды (розовый шум)
                const bufferSize = this.ctx.sampleRate * 4;
                const noiseBuffer = this.ctx.createBuffer(2, bufferSize, this.ctx.sampleRate);

                for (let ch = 0; ch < 2; ch++) {
                    const output = noiseBuffer.getChannelData(ch);
                    let b0 = 0, b1 = 0, b2 = 0;
                    for (let i = 0; i < bufferSize; i++) {
                        const white = Math.random() * 2 - 1;
                        b0 = 0.99765 * b0 + white * 0.0990460;
                        b1 = 0.96300 * b1 + white * 0.2965164;
                        b2 = 0.57000 * b2 + white * 1.0526913;
                        output[i] = (b0 + b1 + b2 + white * 0.1848) * 0.14;
                    }
                }

                const stereoNoise = this.ctx.createBufferSource();
                stereoNoise.buffer = noiseBuffer;
                stereoNoise.loop = true;

                // Lowpass на 230 Гц оставляет тёплый, глухой подводный объём
                this.waterFilter = this.ctx.createBiquadFilter();
                this.waterFilter.type = 'lowpass';
                this.waterFilter.frequency.value = 230;
                this.waterFilter.Q.value = 0.8;

                const noiseGain = this.ctx.createGain();
                noiseGain.gain.value = 0.34;

                stereoNoise.connect(this.waterFilter);
                this.waterFilter.connect(noiseGain);
                noiseGain.connect(this.masterGain);
                stereoNoise.start();

                // 5. Реверберация: свёртка с затухающим шумом — эхо толщи воды
                const impulseLen = Math.floor(this.ctx.sampleRate * 2.2);
                const impulse = this.ctx.createBuffer(2, impulseLen, this.ctx.sampleRate);
                for (let ch = 0; ch < 2; ch++) {
                    const data = impulse.getChannelData(ch);
                    for (let i = 0; i < impulseLen; i++) {
                        const k = i / impulseLen;
                        data[i] = (Math.random() * 2 - 1) * Math.pow(1 - k, 2.6);
                    }
                }
                this.convolver = this.ctx.createConvolver();
                this.convolver.buffer = impulse;
                this.reverbWet = this.ctx.createGain();
                this.reverbWet.gain.value = 0.18;
                this.masterGain.connect(this.convolver);
                this.convolver.connect(this.reverbWet);
                this.reverbWet.connect(this.centerPanner);

                // 6. Гул винта: 46 Гц с медленной модуляцией и тихим обертоном 92 Гц
                this.humOsc = this.ctx.createOscillator();
                this.humOsc.type = 'sine';
                this.humOsc.frequency.value = 46;
                const humHarm = this.ctx.createOscillator();
                humHarm.type = 'sine';
                humHarm.frequency.value = 92;
                const humHarmGain = this.ctx.createGain();
                humHarmGain.gain.value = 0.22;
                this.humGain = this.ctx.createGain();
                this.humGain.gain.value = 0.06;
                const humLfo = this.ctx.createOscillator();
                humLfo.type = 'sine';
                humLfo.frequency.value = 0.7;
                const humLfoGain = this.ctx.createGain();
                humLfoGain.gain.value = 0.02;
                humLfo.connect(humLfoGain);
                humLfoGain.connect(this.humGain.gain);
                this.humOsc.connect(this.humGain);
                humHarm.connect(humHarmGain);
                humHarmGain.connect(this.humGain);
                this.humGain.connect(this.masterGain);
                this.humOsc.start();
                humHarm.start();
                humLfo.start();

                this.started = true;
            } catch (e) {
                console.warn('[Бездна] Web Audio недоступен:', e);
            }
        }

        unlockAndPlay() {
            if (!this.ctx) this.init();
            if (!this.ctx) return;

            if (this.ctx.state === 'suspended') {
                this.ctx.resume();
            }
            this.updateVolumeState();
        }

        setActive(value) {
            this.active = Boolean(value);
            this.updateVolumeState();
        }

        updateVolumeState() {
            if (!this.ctx || !this.masterGain) return;
            const shouldPlay = this.active && !this.muted && document.visibilityState !== 'hidden';
            const target = shouldPlay ? 0.8 * this.volume : 0.0001;
            this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.3);
        }

        setMuted(value) {
            this.muted = Boolean(value);
            this.updateVolumeState();
            this.saveSettings();
        }

        // Громкость 0..1: общая для ползунка в сцене и внешнего API
        setVolume(value) {
            const v = Number(value);
            this.volume = Math.max(0, Math.min(1, Number.isFinite(v) ? v : this.volume));
            this.updateVolumeState();
            this.saveSettings();
        }

        update(dt, depth) {
            if (!this.started || !this.active || this.muted || this.ctx.state !== 'running') return;

            const now = this.ctx.currentTime;
            const abyssFactor = Math.min(depth / 1200, 1);

            // Вода постепенно становится глуше и плотнее (от 230 Гц до 130 Гц)
            if (this.waterFilter) {
                const targetFreq = 230 - abyssFactor * 100;
                this.waterFilter.frequency.setTargetAtTime(targetFreq, now, 0.5);
            }

            // Тон давления мягко опускается с 76 Гц до 68 Гц
            if (this.depthPadOsc) {
                const targetPad = 76 - abyssFactor * 8;
                this.depthPadOsc.frequency.setTargetAtTime(targetPad, now, 0.5);
            }

            // Эхо толщи воды: с глубиной звук становится всё более гулким
            if (this.reverbWet) {
                this.reverbWet.gain.setTargetAtTime(0.18 + abyssFactor * 0.32, now, 0.6);
            }

            // Гул винта: чуть ниже и плотнее на глубине
            if (this.humOsc) {
                this.humOsc.frequency.setTargetAtTime(46 - abyssFactor * 4, now, 0.8);
            }
            if (this.humGain) {
                this.humGain.gain.setTargetAtTime(0.055 + abyssFactor * 0.02, now, 1.0);
            }

            if (depth > 350) {
                this.creakTimer -= dt;
                if (this.creakTimer <= 0) {
                    this.playMetalCreak(depth);
                    const minDelay = Math.max(4.5, 13 - depth / 1000);
                    this.creakTimer = minDelay + Math.random() * 8;
                }
            }
        }

        playMetalCreak(depth) {
            if (!this.started || this.muted || this.ctx.state !== 'running') return;
            const now = this.ctx.currentTime;
            const duration = 0.9 + Math.random() * 1.3;

            const osc = this.ctx.createOscillator();
            const gain = this.ctx.createGain();
            const filter = this.ctx.createBiquadFilter();
            const panner = this.ctx.createStereoPanner();

            panner.pan.value = (Math.random() * 1.4) - 0.7;

            osc.type = 'triangle';
            const startFreq = 145 + Math.random() * 130;
            osc.frequency.setValueAtTime(startFreq, now);
            osc.frequency.exponentialRampToValueAtTime(startFreq * (0.68 + Math.random() * 0.22), now + duration);

            filter.type = 'bandpass';
            filter.frequency.value = startFreq * 1.3;
            filter.Q.value = 6.5;

            const intensity = Math.min(0.12, 0.04 + (depth / 15000) * 0.08);
            gain.gain.setValueAtTime(0.0001, now);
            gain.gain.linearRampToValueAtTime(intensity, now + duration * 0.3);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

            osc.connect(filter);
            filter.connect(gain);
            gain.connect(panner);
            panner.connect(this.masterGain);

            osc.start(now);
            osc.stop(now + duration + 0.05);
        }

        // Объёмный, упругий подводный толчок от тени (115 -> 72 Гц)
        playShadowThud() {
            if (!this.started || this.muted || this.ctx.state !== 'running') return;
            const now = this.ctx.currentTime;

            const osc = this.ctx.createOscillator();
            const gain = this.ctx.createGain();
            const panner = this.ctx.createStereoPanner();
            panner.pan.value = (Math.random() * 0.5) - 0.25;

            osc.type = 'sine';
            osc.frequency.setValueAtTime(115, now);
            osc.frequency.exponentialRampToValueAtTime(72, now + 0.95);

            gain.gain.setValueAtTime(0.0001, now);
            gain.gain.linearRampToValueAtTime(0.24, now + 0.11);
            gain.gain.exponentialRampToValueAtTime(0.0001, now + 1.0);

            osc.connect(gain);
            gain.connect(panner);
            panner.connect(this.masterGain);

            osc.start(now);
            osc.stop(now + 1.05);
        }

        // Глубокий, но чистый удар при скримере (145 -> 70 Гц)
        playJumpscare() {
            if (!this.started || this.muted || this.ctx.state !== 'running') return;
            const now = this.ctx.currentTime;

            const punch = this.ctx.createOscillator();
            const punchGain = this.ctx.createGain();
            punch.type = 'sine';
            punch.frequency.setValueAtTime(145, now);
            punch.frequency.exponentialRampToValueAtTime(70, now + 0.58);

            punchGain.gain.setValueAtTime(0.001, now);
            punchGain.gain.linearRampToValueAtTime(0.36, now + 0.035);
            punchGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.62);

            punch.connect(punchGain);
            punchGain.connect(this.masterGain);
            punch.start(now);
            punch.stop(now + 0.65);

            const freqs = [295, 420, 585];
            freqs.forEach((freq, idx) => {
                const screech = this.ctx.createOscillator();
                const screechGain = this.ctx.createGain();
                const filter = this.ctx.createBiquadFilter();
                const panner = this.ctx.createStereoPanner();
                panner.pan.value = idx === 0 ? -0.45 : (idx === 1 ? 0.45 : 0);

                screech.type = 'triangle';
                screech.frequency.setValueAtTime(freq, now);
                screech.frequency.linearRampToValueAtTime(freq * 0.76, now + 0.34);

                filter.type = 'lowpass';
                filter.frequency.value = 920;

                screechGain.gain.setValueAtTime(0.001, now);
                screechGain.gain.linearRampToValueAtTime(0.13, now + 0.025);
                screechGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.36);

                screech.connect(filter);
                filter.connect(screechGain);
                screechGain.connect(panner);
                panner.connect(this.masterGain);
                screech.start(now);
                screech.stop(now + 0.4);
            });
        }
    }

    Kit.AbyssAudio = AbyssAudio;
    Kit.audio = new AbyssAudio();
})();
