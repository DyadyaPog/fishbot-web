(function () {
    const Proto = (window.AbyssKit && window.AbyssKit.HorrorAbyssScene) ? window.AbyssKit.HorrorAbyssScene.prototype : null;
    if (!Proto) return;

    Proto.drawDepthGauge = function() {
        const Phaser = window.Phaser;
        const { width, height } = this.scale;
        const g = this.gauge;
        if (!g) return;

        const gaugeRightOffset = 30;
        const gaugeMarginRatio = 0.2;
        const gaugeMinMargin = 120;
        const gaugeMinLength = 80;
        const x = width - gaugeRightOffset;
        const top = Math.max(gaugeMinMargin, height * gaugeMarginRatio);
        const bottom = height - Math.max(gaugeMinMargin, height * gaugeMarginRatio);
        const len = Math.max(gaugeMinLength, bottom - top);

        g.clear();
        g.lineStyle(1, 0x2c3f44, 0.8);
        g.beginPath();
        g.moveTo(x, top);
        g.lineTo(x, bottom);
        g.strokePath();

        // Деления каждые 10% шкалы, крупные — каждые 50%
        const gaugeTicks = 10;
        const gaugeMajorEvery = 5;
        const gaugeMajorTick = 8;
        const gaugeMinorTick = 4;
        for (let i = 0; i <= gaugeTicks; i++) {
            const y = top + (len * i) / 10;
            const tick = i % gaugeMajorEvery === 0 ? gaugeMajorTick : gaugeMinorTick;
            g.beginPath();
            g.moveTo(x, y);
            g.lineTo(x - tick, y);
            g.strokePath();
        }

        const depthScale = 12000;
        const k = Phaser.Math.Clamp(this.depth / depthScale, 0, 1);
        const my = top + len * k;
        const gaugeFillAlpha = 0.25;
        g.fillStyle(0x9fb6ba, gaugeFillAlpha);
        const gaugeBarWidth = 2;
        const gaugeBarOffset = 1;
        g.fillRect(x - gaugeBarOffset, top, gaugeBarWidth, len * k);
        const markerAlpha = 0.95;
        g.fillStyle(0x9fb6ba, markerAlpha);
        const markerWidth = 14;
        const markerHeight = 3;
        const markerOffsetX = 10;
        const markerOffsetY = 1.5;
        g.fillRect(x - markerOffsetX, my - markerOffsetY, markerWidth, markerHeight);
    }

    Proto.drawSonar = function(g, rightX, panelW, fs, fsSmall, tSec, barsBottom) {
        const Phaser = window.Phaser;
        const sonarRadiusRatio = 3.2;
        const sonarVerticalOffset = 24;
        const sonarTextOffset = 8;
        const sweepSpeed = 1.7;
        const innerCircleRatio = 0.55;
        const crosshairAlpha = 0.45;
        const sweepAlpha = 0.55;
        const centerDotSize = 2;
        const centerDotAlpha = 0.7;
        const blipRange = 900;
        const glowFalloff = 2.5;
        const glowBase = 0.25;
        const glowScale = 0.75;
        const blipRadiusRatio = 0.88;
        const horrorBlipSize = 3.5;
        const horrorBlipBright = 1;
        const midBlipSize = 2.2;
        const midBlipBright = 0.8;
        const sonarR = Math.round(fs * sonarRadiusRatio);
        const sonarCX = rightX - panelW / 2;
        const sonarCY = barsBottom + fsSmall + sonarVerticalOffset + sonarR;
        const contacts = this.horrors.length + this.midObjects.length;
        this.hudSonarText.setPosition(rightX, barsBottom + sonarTextOffset);
        this.hudSonarText.setText(`ГИДРОЛОКАТОР · КОНТАКТЫ: ${contacts}`);

        const sweep = tSec * sweepSpeed;
        g.lineStyle(1, 0x2f4449, 0.9);
        g.strokeCircle(sonarCX, sonarCY, sonarR);
        g.lineStyle(1, 0x24363a, 0.6);
        g.strokeCircle(sonarCX, sonarCY, sonarR * innerCircleRatio);
        g.lineStyle(1, 0x24363a, crosshairAlpha);
        g.beginPath();
        g.moveTo(sonarCX - sonarR, sonarCY);
        g.lineTo(sonarCX + sonarR, sonarCY);
        g.moveTo(sonarCX, sonarCY - sonarR);
        g.lineTo(sonarCX, sonarCY + sonarR);
        g.strokePath();
        g.lineStyle(2, 0x8fb6bb, sweepAlpha);
        g.beginPath();
        g.moveTo(sonarCX, sonarCY);
        g.lineTo(sonarCX + Math.cos(sweep) * sonarR, sonarCY + Math.sin(sweep) * sonarR);
        g.strokePath();
        g.fillStyle(0x8fb6bb, centerDotAlpha);
        g.fillCircle(sonarCX, sonarCY, centerDotSize);

        const drawBlip = (wx, wy, size, bright) => {
            const range = blipRange;
            const bx = Phaser.Math.Clamp(wx / range, -1, 1);
            const by = Phaser.Math.Clamp(wy / range, -1, 1);
            let diff = Math.atan2(by, bx) - sweep;
            while (diff > Math.PI) diff -= Math.PI * 2;
            while (diff < -Math.PI) diff += Math.PI * 2;
            const glow = Math.exp(-diff * diff * glowFalloff);
            g.fillStyle(0x9fd0d6, (glowBase + glow * glowScale) * bright);
            g.fillCircle(sonarCX + bx * sonarR * blipRadiusRatio, sonarCY + by * sonarR * blipRadiusRatio, size);
        };
        for (let i = 0; i < this.horrors.length; i++) {
            const h = this.horrors[i];
            drawBlip(h.x / h.z, h.y / h.z, horrorBlipSize, horrorBlipBright);
        }
        for (let i = 0; i < this.midObjects.length; i++) {
            const m = this.midObjects[i];
            drawBlip(m.x / m.z, m.y / m.z, midBlipSize, midBlipBright);
        }
        return { sonarR, sonarCY };
    }

    Proto.drawEchoSounder = function(g, x0, ew, fsL, ey, eh, tSec, fsLS) {
        const Phaser = window.Phaser;
        g.lineStyle(1, 0x24363a, 0.6);
        g.strokeRect(x0, ey, ew, eh);
        const headOffsetRatio = 0.22;
        const headOffset = ew * headOffsetRatio;
        const halfW = ew / 2;
        const markPxRatio = 0.9;
        const yHeadRatio = 0.62;
        const dropSpanRatio = 0.6;
        const reliefRatio = 0.15;
        const cursorWobbleX1 = 0.005;
        const cursorWobbleX2 = 0.0025;
        const markPx = Math.max(6, Math.round(fsL * markPxRatio));
        const pxPerMeter = markPx / 100;
        const markX = (dep) => x0 + halfW - (this.depth - dep) * pxPerMeter;
        const bottomX = (dep) => markX(dep) + headOffset;
        const spanMeters = (halfW + headOffset) / pxPerMeter;
        const firstMark = Math.floor((this.depth - halfW / pxPerMeter) / 500) * 500;
        const points = this.echoPoints;
        if (points.length > 0) {
            const n = points.length;
            const pts = [];
            for (let i = 0; i < n; i++) {
                const px = bottomX(points[i].depth);
                if (px < x0 - 12) continue;
                pts.push({ x: px, h: points[i].height, rock: points[i].rock, dep: points[i].depth });
            }
            for (let dep = Math.max(0, firstMark); dep <= this.depth; dep += 500) {
                const mx = markX(dep);
                if (mx < x0 + 1 || mx > x0 + ew - 1) continue;
                const big = (dep % 500 === 0) && dep > 0;
                g.lineStyle(1, big ? 0x4f6a70 : 0x2c4046, big ? 0.85 : 0.55);
                g.beginPath();
                g.moveTo(mx, ey + 1);
                g.lineTo(mx, ey + eh - 1);
                g.strokePath();
                if (big) {
                    g.fillStyle(0x7d9498, 0.9);
                    g.fillRect(mx - 1, ey + eh - 5, 2, 4);
                }
            }
            if (pts.length > 1) {
                const smooth = (idx) => {
                    const a = pts[Math.max(0, idx - 1)].h;
                    const b = pts[idx].h;
                    const c = pts[Math.min(pts.length - 1, idx + 1)].h;
                    return (a + b * 2 + c) / 4;
                };
                const yHead = ey + eh * yHeadRatio;
                const dropSpan = eh * dropSpanRatio;
                const rawY = pts.map((_, idx) => Phaser.Math.Clamp(
                    yHead - ((this.depth - pts[idx].dep) / spanMeters) * dropSpan + (0.5 - smooth(idx)) * (eh * reliefRatio),
                    ey + 4, ey + eh - 4
                ));
                for (let i = 1; i < rawY.length; i++) {
                    if (rawY[i] < rawY[i - 1]) rawY[i] = rawY[i - 1];
                }
                const yOf = (idx) => rawY[idx];
                g.fillStyle(0x16252a, 0.55);
                g.beginPath();
                g.moveTo(Math.max(x0, pts[0].x), Math.min(ey + eh, yOf(0)));
                for (let i = 1; i < pts.length; i++) g.lineTo(pts[i].x, Math.min(ey + eh, Math.max(ey, yOf(i))));
                g.lineTo(Math.min(x0 + ew, pts[pts.length - 1].x), ey + eh);
                g.lineTo(Math.max(x0, pts[0].x), ey + eh);
                g.closePath();
                g.fillPath();
                g.lineStyle(1, 0x8aa3a8, 0.9);
                g.beginPath();
                g.moveTo(Math.max(x0, pts[0].x), yOf(0));
                for (let i = 1; i < pts.length; i++) g.lineTo(pts[i].x, yOf(i));
                g.strokePath();
            }
            let mi = 0;
            for (let dep = Math.max(500, firstMark); dep <= this.depth && mi < this.echoLabels.length; dep += 500) {
                const mx = markX(dep);
                if (mx < x0 + 14 || mx > x0 + ew - 6) continue;
                const lbl = this.echoLabels[mi++];
                lbl.setPosition(mx, ey + eh + 2);
                lbl.setText(String(dep));
            }
            for (let j = mi; j < this.echoLabels.length; j++) this.echoLabels[j].setText('');
        }
        const bx = x0 + halfW + ew * cursorWobbleX1 * Math.sin(tSec * 0.45) + ew * cursorWobbleX2 * Math.sin(tSec * 1.1);
        const by = ey + 12 + eh * 0.005 * Math.sin(tSec * 0.6);
        g.fillStyle(0x9fb6ba, 0.9);
        g.fillTriangle(bx - 6, by - 6, bx + 6, by - 6, bx, by + 6);
        this.hudLeftLabel2.setFontSize(fsLS);
        this.hudLeftLabel2.setPosition(x0, ey - fsLS - 6);
        for (let i = 0; i < this.echoLabels.length; i++) this.echoLabels[i].setFontSize(Math.max(9, fsLS - 3));
    }

    Proto.drawLeftHud = function(fs, fsSmall, tSec, d, rollTxt, energy, oxygen, hull, hydroTxt) {
        const Phaser = window.Phaser;
        const g = this.hudGraphics;
        const fsL = Math.min(22, fs + 4);
        const fsLS = Math.min(17, fsL - 4);
        const leftMargin = 40;
        const panelMinWidth = 230;
        const panelMaxWidth = 340;
        const panelWidthFactor = 14.5;
        const echoWidthRatio = 0.78;
        const x0 = leftMargin;
        const w = Math.min(panelMaxWidth, Math.max(panelMinWidth, Math.round(fsL * panelWidthFactor)));
        const ew = Math.round(w * echoWidthRatio);
        const sec = Math.floor(this.depth / 2.2);
        const mm = String(Math.floor(sec / 60)).padStart(2, '0');
        const ss = String(sec % 60).padStart(2, '0');
        const rollRad = Phaser.Math.DegToRad(parseFloat(rollTxt) || 0);
        const pitch = -12 + Math.sin(tSec * 0.3) * 6;
        const barH = Math.max(7, Math.round(fsL * 0.4));

        this.hudLeftText.setFontSize(fsL);
        this.hudLeftText.setPosition(x0, 52);
        this.hudLeftText.setText(
            `СЕАНС     : ${mm}:${ss}\n` +
            `КУРС      : ${Phaser.Math.Wrap(Math.round(180 + Math.sin(tSec * 0.07) * 24 + this.depth * 0.004), 0, 360)}°\n` +
            `ДИФФЕРЕНТ : ${(pitch >= 0 ? '+' : '') + pitch.toFixed(1)}°\n` +
            `ВИНТЫ     : ${Math.round(42 + this.currentSpeed * 0.35)} об/мин\n` +
            `БАЛЛАСТ   : ${Math.round(48 + Math.sin(tSec * 0.2) * 14 + this.depth * 0.003)}%\n` +
            `ТРИМ     : ${rollTxt}°\n` +
            `СПУСК    : ${pitch.toFixed(1)}°`
        );

        // Полоса корпуса под текстом (ширина как у колонки)
        const y = 52 + Math.round(this.hudLeftText.height) + 10;
        g.fillStyle(0x1b292d, 0.8);
        g.fillRect(x0, y, ew, 4);
        g.fillStyle(0x7fa2a8, 0.85);
        const hullBarHeight = 4;
        const hullScale = 100;
        g.fillRect(x0, y, ew * Phaser.Math.Clamp(hull / hullScale, 0, 1), hullBarHeight);

        // Маркер крена/тангажа (авиагоризонт)
        const horizonRadiusFactor = 2.2;
        const hr = Math.round(fsL * horizonRadiusFactor);
        const hx = x0 + hr;
        const hy = y + 14 + hr;
        g.lineStyle(1, 0x2f4449, 0.9);
        g.strokeCircle(hx, hy, hr);
        g.lineStyle(1, 0x24363a, 0.5);
        g.beginPath();
        g.moveTo(hx - hr, hy);
        g.lineTo(hx + hr, hy);
        g.moveTo(hx, hy - hr);
        g.lineTo(hx, hy + hr);
        g.strokePath();
        g.lineStyle(2, 0x9fb6ba, 0.9);
        g.beginPath();
        const horizonArmInset = 8;
        g.moveTo(hx - Math.cos(rollRad) * (hr - horizonArmInset), hy - Math.sin(rollRad) * (hr - horizonArmInset));
        g.lineTo(hx + Math.cos(rollRad) * (hr - horizonArmInset), hy + Math.sin(rollRad) * (hr - horizonArmInset));
        g.strokePath();
        g.fillStyle(0x8fb6bb, 0.9);
        g.fillCircle(hx, hy, 3);

        const eh = Math.round(fsL * 4.5);
        const ey = hy + hr + fsL + 10;
        this.drawEchoSounder(g, x0, ew, fsL, ey, eh, tSec, fsLS);

        // Мини-бары слева (энергия/кислород/корпус)
        const my = ey + eh + 18;
        const vals = [energy / 100, oxygen / 100, hull / 100];
        for (let i = 0; i < vals.length; i++) {
            const yy = my + i * (barH + 9);
            g.fillStyle(0x1b292d, 0.8);
            g.fillRect(x0, yy, ew, barH);
            g.fillStyle(i === 2 && hull < 60 ? 0xa08a3a : 0x7fa2a8, 0.85);
            g.fillRect(x0, yy, ew * Phaser.Math.Clamp(vals[i], 0, 1), barH);
        }
    }

    Proto.drawBottomHud = function(fs, fsSmall, tSec, d) {
        const Phaser = window.Phaser;
        const { width, height } = this.scale;
        const g = this.hudGraphics;
        const bottomMarginBase = 58;
        const bottomMarginRatio = 3.4;
        const centerRatio = 0.5;
        const halfWidthCap = 300;
        const halfWidthRatio = 0.26;
        const cy = height - Math.max(bottomMarginBase, Math.round(fs * bottomMarginRatio));
        const cx = width * centerRatio;
        const halfW = Math.min(halfWidthCap, Math.round(width * halfWidthRatio));

        // Шкала курса: деления и подписи каждые 15°
        g.lineStyle(1, 0x2f4449, 0.85);
        g.beginPath();
        g.moveTo(cx - halfW, cy);
        g.lineTo(cx + halfW, cy);
        g.strokePath();
        const depthHeadingFactor = 0.004;
        const heading = Phaser.Math.Wrap(180 + Math.sin(tSec * 0.07) * 24 + this.depth * depthHeadingFactor, 0, 360);
        // Деления привязаны к абсолютным градусам курса и скользят по шкале
        const spanDeg = 90;
        const headingStep = 15;
        const majorEvery = 45;
        const labelEvery = 90;
        const tickMajor = 8;
        const tickMinor = 4;
        const labelOffsetY = 16;
        const hullDepthFactor = 0.0016;
        let labelIdx = 0;
        for (let deg = 0; deg < 360; deg += headingStep) {
            let delta = deg - heading;
            while (delta > 180) delta -= 360;
            while (delta < -180) delta += 360;
            if (Math.abs(delta) > spanDeg) continue;
            const tx = cx + (delta / spanDeg) * halfW;
            const major = (deg % majorEvery) === 0;
            g.lineStyle(1, major ? 0x8fb6bb : 0x3a5055, major ? 0.95 : 0.8);
            g.beginPath();
            g.moveTo(tx, cy);
            g.lineTo(tx, cy - (major ? tickMajor : tickMinor));
            g.strokePath();
            if ((deg % labelEvery) === 0 && labelIdx < this.hudBottomLabels.length) {
                const label = this.hudBottomLabels[labelIdx++];
                label.setPosition(tx, cy - fsSmall - labelOffsetY);
                label.setText(String(deg).padStart(3, '0'));
            }
        }
        for (let i = labelIdx; i < this.hudBottomLabels.length; i++) this.hudBottomLabels[i].setText('');
        // центральный указатель
        g.fillStyle(0x9fb6ba, 0.95);
        const pointerHalf = 5;
        const pointerTop = 10;
        const pointerBottom = 1;
        g.fillTriangle(cx - pointerHalf, cy - pointerTop, cx + pointerHalf, cy - pointerTop, cx, cy - pointerBottom);

        this.hudBottomText.setPosition(cx, cy + 8);
        this.hudBottomText.setText(
            `КУРС ${String(Math.round(heading) % 360).padStart(3, '0')}°   ГЛУБИНА ${d} м   КОРПУС ${Phaser.Math.Clamp(Math.round(100 - this.depth * hullDepthFactor), 0, 100)}%`
        );
    }

})();