/* Бездна: модели и процедурные текстуры.
   Никаких внешних картинок: взвесь, виньетка, свет, муть, конус прожектора и
   лучи сверху рисуются на canvas, а обломки и силуэты — фигурами Graphics.
   createTextures(scene) создаёт текстуры один раз при старте сцены. */
(function () {
    'use strict';

    const Kit = window.AbyssKit = window.AbyssKit || {};

    function createTextures(scene) {
        const textures = scene.textures;
        if (textures.exists('debris_bokeh')) return;

        // 1. Расфокусированная мягкая частица (боке)
        const bCanvas = textures.createCanvas('debris_bokeh', 48, 48);
        const bCtx = bCanvas.context;
        const bGrad = bCtx.createRadialGradient(24, 24, 2, 24, 24, 22);
        bGrad.addColorStop(0, 'rgba(230, 242, 245, 0.75)');
        bGrad.addColorStop(0.55, 'rgba(200, 220, 225, 0.25)');
        bGrad.addColorStop(1, 'rgba(200, 220, 225, 0)');
        bCtx.fillStyle = bGrad;
        bCtx.fillRect(0, 0, 48, 48);
        bCanvas.refresh();

        // 2. Хлопья "морского снега" (группа рыхлых микрочастиц)
        const fCanvas = textures.createCanvas('debris_flake', 32, 32);
        const fCtx = fCanvas.context;
        const specks = [
            { x: 16, y: 15, r: 4.5, a: 0.8 },
            { x: 11, y: 18, r: 3.0, a: 0.55 },
            { x: 20, y: 12, r: 2.5, a: 0.5 },
            { x: 17, y: 21, r: 2.2, a: 0.45 }
        ];
        specks.forEach(s => {
            const g = fCtx.createRadialGradient(s.x, s.y, 0, s.x, s.y, s.r);
            g.addColorStop(0, `rgba(235, 245, 248, ${s.a})`);
            g.addColorStop(1, 'rgba(235, 245, 248, 0)');
            fCtx.fillStyle = g;
            fCtx.beginPath();
            fCtx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
            fCtx.fill();
        });
        fCanvas.refresh();

        // 3. Тонкое органическое волокно / нить
        const fibCanvas = textures.createCanvas('debris_fiber', 36, 36);
        const fibCtx = fibCanvas.context;
        fibCtx.strokeStyle = 'rgba(215, 232, 238, 0.65)';
        fibCtx.lineWidth = 1.6;
        fibCtx.lineCap = 'round';
        fibCtx.beginPath();
        fibCtx.moveTo(6, 22);
        fibCtx.bezierCurveTo(14, 8, 22, 28, 30, 14);
        fibCtx.stroke();
        fibCanvas.refresh();

        // 4. Виньетка
        const vCanvas = textures.createCanvas('heavy_vignette', 512, 512);
        const vCtx = vCanvas.context;
        const vGrad = vCtx.createRadialGradient(256, 256, 60, 256, 256, 255);
        vGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
        vGrad.addColorStop(0.55, 'rgba(0, 1, 3, 0.75)');
        vGrad.addColorStop(1, 'rgba(0, 0, 0, 0.99)');
        vCtx.fillStyle = vGrad;
        vCtx.fillRect(0, 0, 512, 512);
        vCanvas.refresh();

        // 5. Пятно прожектора
        const lCanvas = textures.createCanvas('horror_light', 512, 512);
        const lCtx = lCanvas.context;
        const lGrad = lCtx.createRadialGradient(256, 256, 5, 256, 256, 230);
        lGrad.addColorStop(0, 'rgba(170, 200, 205, 0.65)');
        lGrad.addColorStop(0.4, 'rgba(90, 115, 120, 0.22)');
        lGrad.addColorStop(0.8, 'rgba(30, 45, 50, 0.05)');
        lGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
        lCtx.fillStyle = lGrad;
        lCtx.fillRect(0, 0, 512, 512);
        lCanvas.refresh();

        // 6. Муть (умножаемый слой)
        const mCanvas = textures.createCanvas('murk', 256, 256);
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

        // 7. Конус прожектора: фонарь у верхнего края, луч расширяется вниз
        const cCanvas = textures.createCanvas('horror_cone', 512, 512);
        const cCtx = cCanvas.context;
        const cImg = cCtx.createImageData(512, 512);
        for (let y = 0; y < 512; y++) {
            const dy = y / 511;
            const halfW = 0.055 + dy * 0.34;
            // Плавный спад яркости от фонаря (dy = 0) к пятну (dy = 1):
            // экспонента, а у самого конца мягкое сведение в ноль, чтобы луч
            // не обрывался горизонтальной линией на краю пятна.
            const along = Math.exp(-2.1 * dy) * (1 - Math.pow(dy, 5));
            // Плавное появление луча у фонаря: на верхнем краю текстуры (dy = 0)
            // яркость строго ноль. Иначе при повороте луча за курсором над
            // фонарём видна резкая полоса (обрез начала конуса).
            const startT = Math.min(1, dy / 0.14);
            const startFade = startT * startT * (3 - 2 * startT);
            for (let x = 0; x < 512; x++) {
                const dx = (x - 256) / 512;
                let across = 1 - Math.min(1, Math.abs(dx) / halfW);
                // Плавный поперечный профиль луча без жёсткого края
                across = across * across * (3 - 2 * across);
                // горячее ядро у самого фонаря
                const cx = dx * 512;
                const cy = y - 10;
                const core = Math.exp(-(cx * cx + cy * cy) / (2 * 34 * 34));
                const alpha = Math.min(1, across * along * 0.6 + core * 0.9) * startFade;
                const idx = (y * 512 + x) * 4;
                cImg.data[idx] = 190;
                cImg.data[idx + 1] = 222;
                cImg.data[idx + 2] = 230;
                cImg.data[idx + 3] = Math.round(alpha * 255);
            }
        }
        cCtx.putImageData(cImg, 0, 0);
        cCanvas.refresh();

        // 8. Луч света сверху: мягкая вертикальная полоса
        const sCanvas = textures.createCanvas('light_shaft', 128, 512);
        const sCtx = sCanvas.context;
        const sImg = sCtx.createImageData(128, 512);
        for (let y = 0; y < 512; y++) {
            const fall = Math.pow(1 - y / 511, 1.25) * (0.25 + 0.75 * Math.min(1, y / 70));
            for (let x = 0; x < 128; x++) {
                const beam = Math.pow(Math.sin(Math.PI * x / 127), 2.2);
                const idx = (y * 128 + x) * 4;
                sImg.data[idx] = 170;
                sImg.data[idx + 1] = 212;
                sImg.data[idx + 2] = 222;
                sImg.data[idx + 3] = Math.round(beam * fall * 0.55 * 255);
            }
        }
        sCtx.putImageData(sImg, 0, 0);
        sCanvas.refresh();
    }

    // Обломки на средней дистанции: рама, трос, сеть, обшивка.
    // Рисуются в локальных координатах контейнера, масштаб задаёт глубина z.
    function drawMidObject(gfx, type) {
        const body = 0x131c20;
        const edge = 0x3a4f58;

        if (type === 'frame') {
            // Обломок металлической рамы
            gfx.fillStyle(body, 0.95);
            gfx.fillRect(-170, -14, 340, 28);
            gfx.fillRect(-150, -110, 24, 220);
            gfx.fillRect(60, -90, 20, 180);
            gfx.lineStyle(2, edge, 0.55);
            gfx.strokeRect(-170, -14, 340, 28);
            gfx.strokeRect(-150, -110, 24, 220);
            gfx.strokeRect(60, -90, 20, 180);
            gfx.fillStyle(edge, 0.45);
            for (let x = -150; x <= 150; x += 30) gfx.fillCircle(x, 0, 2.5);
        } else if (type === 'rope') {
            // Провисший трос (кривая Безье из отрезков: у Graphics нет bezierCurveTo)
            const drawRope = (offsets, width, color) => {
                const pts = [[-240, 80], [-120, -90], [40, 130], [240, -70]];
                gfx.lineStyle(width, color, 0.95);
                gfx.beginPath();
                gfx.moveTo(pts[0][0], pts[0][1] + offsets);
                const steps = 16;
                for (let s = 1; s <= steps; s++) {
                    const t = s / steps;
                    const u = 1 - t;
                    const bx = u * u * u * pts[0][0] + 3 * u * u * t * pts[1][0] + 3 * u * t * t * pts[2][0] + t * t * t * pts[3][0];
                    const by = u * u * u * pts[0][1] + 3 * u * u * t * pts[1][1] + 3 * u * t * t * pts[2][1] + t * t * t * pts[3][1];
                    gfx.lineTo(bx, by + offsets);
                }
                gfx.strokePath();
            };
            drawRope(0, 7, body);
            drawRope(-6, 1.5, edge);
        } else if (type === 'net') {
            // Клочок сети
            gfx.lineStyle(2, edge, 0.5);
            for (let i = -4; i <= 4; i++) {
                gfx.beginPath();
                gfx.moveTo(i * 40 - 160, -150);
                gfx.lineTo(i * 40 + 160, 150);
                gfx.strokePath();
                gfx.beginPath();
                gfx.moveTo(i * 40 + 160, -150);
                gfx.lineTo(i * 40 - 160, 150);
                gfx.strokePath();
            }
        } else {
            // Рваный кусок обшивки
            gfx.fillStyle(body, 0.95);
            gfx.beginPath();
            gfx.moveTo(-160, -90);
            gfx.lineTo(150, -120);
            gfx.lineTo(180, 30);
            gfx.lineTo(90, 110);
            gfx.lineTo(-140, 80);
            gfx.closePath();
            gfx.fillPath();
            gfx.lineStyle(2, edge, 0.5);
            gfx.strokePath();
            gfx.fillStyle(edge, 0.35);
            gfx.fillCircle(-110, -40, 4);
            gfx.fillCircle(20, -70, 4);
            gfx.fillCircle(110, 10, 4);
        }
    }

    // Далёкий силуэт неизвестной твари: овальное тело и ломаные конечности.
    function drawAbyssHorror(gfx) {
        const Phaser = window.Phaser;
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
    }

    Kit.createTextures = createTextures;
    Kit.drawMidObject = drawMidObject;
    Kit.drawAbyssHorror = drawAbyssHorror;
})();
