/* Бездна: эффекты камеры (WebGL PostFX).
   Бочкообразное искажение, водная рябь, хроматическая аберрация,
   помехи-строки, разрыв кадра и размытие к краям иллюминатора.
   Свойства пайплайна (barrel, aberration, noise, lineJitter, edgeBlur,
   tear, tearSeed) каждый кадр задаёт сцена. */
(function () {
    'use strict';

    const Kit = window.AbyssKit = window.AbyssKit || {};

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
                uniform float uNoise;
                uniform float uLineJitter;
                uniform float uEdgeBlur;
                uniform float uTear;
                uniform float uTearSeed;

                varying vec2 outTexCoord;

                float hash21(vec2 p) {
                    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
                }

                vec3 sceneColor(vec2 uv) {
                    vec2 c = uv * 2.0 - 1.0;
                    vec2 shift = c * uAberration;
                    float r = texture2D(uMainSampler, uv + shift).r;
                    float g = texture2D(uMainSampler, uv).g;
                    float b = texture2D(uMainSampler, uv - shift).b;
                    return vec3(r, g, b);
                }

                void main() {
                    vec2 uv = outTexCoord * 2.0 - 1.0;
                    float r2 = dot(uv, uv);

                    vec2 distortedUV = uv * (1.0 + uBarrel * r2);
                    distortedUV.x += sin(distortedUV.y * 6.0 + uTime * 1.4) * uWaterWave;
                    distortedUV.y += cos(distortedUV.x * 5.0 + uTime * 1.1) * uWaterWave;

                    vec2 finalUV = distortedUV * 0.5 + 0.5;

                    // Помехи камеры: редкие тонкие строки дёргаются по горизонтали
                    float bandTime = floor(uTime * 9.0);
                    float rowHit = step(0.985, hash21(vec2(floor(outTexCoord.y * 140.0), bandTime)));
                    float rowShift = (hash21(vec2(floor(outTexCoord.y * 140.0) + 5.0, bandTime)) - 0.5) * uLineJitter * rowHit;
                    finalUV.x += rowShift;
                    // Короткий яркий сбой строки, как на аналоговой записи
                    float rowFlash = rowHit * step(0.6, hash21(vec2(bandTime, 3.0))) * 0.05;

                    // Разрыв кадра (как на сбитой записи): верхняя и нижняя части
                    // экрана уезжают по горизонтали в разные стороны, плюс короткие
                    // срезы внутри. uTear — сила события (0..1).
                    if (uTear > 0.001) {
                        float dir = step(0.5, hash21(vec2(uTearSeed, 1.0))) * 2.0 - 1.0;
                        float mid = 0.42 + hash21(vec2(uTearSeed, 2.0)) * 0.16;
                        float topShift = dir * (0.05 + hash21(vec2(uTearSeed, 3.0)) * 0.05);
                        float botShift = -dir * (0.03 + hash21(vec2(uTearSeed, 4.0)) * 0.05);
                        float region = smoothstep(mid - 0.025, mid + 0.025, finalUV.y);
                        finalUV.x += mix(topShift, botShift, region) * uTear;

                        float sliceId = floor(finalUV.y * 26.0 + uTearSeed * 3.0);
                        float sliceHit = step(0.78, hash21(vec2(sliceId, floor(uTime * 20.0) + uTearSeed)));
                        finalUV.x += (hash21(vec2(sliceId + 9.0, uTearSeed)) - 0.5) * 0.03 * sliceHit * uTear;
                    }

                    if (finalUV.x < 0.0 || finalUV.x > 1.0 || finalUV.y < 0.0 || finalUV.y > 1.0) {
                        gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
                        return;
                    }

                    vec3 color = sceneColor(finalUV);

                    // Размытие к краям иллюминатора: 4 выборки по радиусу от центра
                    if (uEdgeBlur > 0.001) {
                        float edge = smoothstep(0.35, 1.15, r2) * uEdgeBlur;
                        vec2 dir = uv * 0.006 * edge;
                        vec2 perp = vec2(-uv.y, uv.x) * 0.004 * edge;
                        vec3 acc = sceneColor(finalUV);
                        acc += sceneColor(clamp(finalUV + dir, 0.0, 1.0));
                        acc += sceneColor(clamp(finalUV - dir, 0.0, 1.0));
                        acc += sceneColor(clamp(finalUV + perp, 0.0, 1.0));
                        acc += sceneColor(clamp(finalUV - perp, 0.0, 1.0));
                        color = mix(color, acc / 5.0, clamp(edge, 0.0, 1.0) * 0.85);
                    }

                    // Зерно сенсора: меняется каждый кадр
                    float grain = hash21(floor(finalUV * vec2(640.0, 360.0)) + vec2(uTime * 37.0, uTime * 17.0)) - 0.5;
                    color += grain * uNoise;
                    if (uNoise > 0.001) color += rowFlash;

                    gl_FragColor = vec4(color, 1.0);
                }
                `
            });

            this.barrel = 0.14;
            this.aberration = 0.0015;
            this.waterWave = 0.002;
            this.noise = 0.03;
            this.lineJitter = 0.01;
            this.edgeBlur = 0.45;
            this.tear = 0;
            this.tearSeed = 0;
        }

        onPreRender() {
            this.set1f('uTime', this.game.loop.time / 1000.0);
            this.set1f('uBarrel', this.barrel);
            this.set1f('uAberration', this.aberration);
            this.set1f('uWaterWave', this.waterWave);
            this.set1f('uNoise', this.noise);
            this.set1f('uLineJitter', this.lineJitter);
            this.set1f('uEdgeBlur', this.edgeBlur);
            this.set1f('uTear', this.tear);
            this.set1f('uTearSeed', this.tearSeed);
        }
    }

    Kit.AbyssCameraPostFX = AbyssCameraPostFX;
})();
