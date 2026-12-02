/*
 * app.js — 交互层
 * 所有物理量都来自 CapPhysics.solve()，界面只负责把参数传进去、把结果画出来。
 */
(function () {
  'use strict';

  const P = window.CapPhysics;
  const $ = (id) => document.getElementById(id);
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ══════════════════════════ 状态 ══════════════════════════ */

  const DEFAULT = { S: 25, d: 1, er: 1, matKey: 'air', mode: 'U', U: 12, Q: 1 };

  /* U 与 Q 的滑杆用对数手感：滑杆位置 t ∈ [SLIDER_LO, SLIDER_HI] → 物理量 */
  const SLIDER_LO = 1, SLIDER_HI = 32;
  const U_MIN = 0.5, U_MAX = 1000;      // V
  const Q_MIN = 0.02, Q_MAX = 500;      // nC

  const toSlider = (value, lo, hi) =>
    SLIDER_LO + (Math.log(value / lo) / Math.log(hi / lo)) * (SLIDER_HI - SLIDER_LO);
  const fromSlider = (pos, lo, hi) =>
    lo * Math.pow(hi / lo, (pos - SLIDER_LO) / (SLIDER_HI - SLIDER_LO));
  const uFromSlider = (p) => fromSlider(p, U_MIN, U_MAX);
  const qFromSlider = (p) => fromSlider(p, Q_MIN, Q_MAX);
  const uToSlider = (v) => toSlider(v, U_MIN, U_MAX);
  const qToSlider = (v) => toSlider(v, Q_MIN, Q_MAX);

  const state = Object.assign({}, DEFAULT);

  const sstate = {
    d0: 1,        // mm
    S: 25,        // mm²
    matKey: 'air',
    er: 1,
    xFrac: 0,     // 0..1 归一化位移
    res: 1e-15,   // 读数分辨率 F
    noise: true
  };

  /* ══════════════════════════ 工具 ══════════════════════════ */

  function matByKey(key) {
    return P.MATERIALS.find((m) => m.key === key) || P.MATERIALS[0];
  }

  function setFill(el) {
    const min = parseFloat(el.min), max = parseFloat(el.max), v = parseFloat(el.value);
    const pct = ((v - min) / (max - min)) * 100;
    el.style.setProperty('--pct', Math.max(0, Math.min(100, pct)).toFixed(2) + '%');
  }

  /* 结构稳定的伪随机，保证同一输入得到同一噪声 */
  function hash01(n) {
    const s = Math.sin(n * 12.9898) * 43758.5453;
    return s - Math.floor(s);
  }

  /* ══════════════════════════ 电场画布 ══════════════════════════ */

  const fieldCanvas = $('fieldCanvas');
  const fctx = fieldCanvas.getContext('2d');
  let fW = 0, fH = 0;

  const GAP_PX_MIN = 24;
  const GAP_PX_MAX = 140;
  const D_LO = 0.02, D_HI = 5;

  /** 面积滑杆上限（cm²）：此时两块板完全对齐，交叠面积最大 */
  const S_MAX = 50;

  /**
   * 下极板的横向错动量（px）。由 S 目标值驱动，逐帧缓动逼近，
   * 于是拖动面积滑杆时看到的是"板在滑动"，而不是"板被拉长"。
   */
  let slideOffset = null;

  function gapPx(dmm) {
    const lo = Math.log10(D_LO), hi = Math.log10(D_HI);
    const t = (Math.log10(Math.max(dmm, D_LO)) - lo) / (hi - lo);
    return GAP_PX_MIN + Math.max(0, Math.min(1, t)) * (GAP_PX_MAX - GAP_PX_MIN);
  }

  function sizeField() {
    const dpr = window.devicePixelRatio || 1;
    const cw = fieldCanvas.clientWidth;
    const ch = fieldCanvas.clientHeight;
    if (!cw || !ch) return;
    fW = cw;
    fH = ch;
    if (fieldCanvas.width !== Math.round(cw * dpr) ||
        fieldCanvas.height !== Math.round(ch * dpr)) {
      fieldCanvas.width = Math.round(cw * dpr);
      fieldCanvas.height = Math.round(ch * dpr);
    }
    fctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /** 当前要画的场图数据 */
  let fieldInfo = {
    gapPx: 60, S: 10, E: 1e4, sigma: 0, C: 0, U: 0,
    breakdown: false, er: 1, matColor: '#7dd3fc'
  };

  function drawField(t) {
    if (!fW) sizeField();
    const ctx = fctx;
    const w = fW, h = fH;
    ctx.clearRect(0, 0, w, h);

    const gap = fieldInfo.gapPx;
    const cx = w / 2;
    const cy = h / 2 + 6;
    const yTop = cy - gap / 2 - 4;
    const yBot = cy + gap / 2 + 4;
    const TH = 9;

    /* ── 错动几何 ──────────────────────────────────────────────
       两块极板尺寸固定（各占 PLATE_W），下极板右移 overlapShift 像素。
       交叠区宽度 = PLATE_W − overlapShift，它就是"正对面积"的直观来源。
       拖动 S 时只有下极板在平移，极板本身不被拉长/压扁。 */
    const PLATE_W = Math.min(w * 0.52, 460);
    /* 交叠比例严格线性等于 S/S_MAX：示意图上的宽度比就是真实的面积比 */
    const overlapFrac = P.clamp(fieldInfo.S / S_MAX, 0, 1);
    const targetOffset = (1 - overlapFrac) * PLATE_W;
    if (slideOffset === null) slideOffset = targetOffset;
    /* 缓动：拖动时跟随，松手后收敛 */
    slideOffset += (targetOffset - slideOffset) * (reduceMotion ? 1 : 0.28);
    if (Math.abs(targetOffset - slideOffset) < 0.15) slideOffset = targetOffset;

    const upperX1 = cx - (PLATE_W + slideOffset) / 2;
    const upperX2 = upperX1 + PLATE_W;
    const lowerX1 = cx - (PLATE_W - slideOffset) / 2;
    const lowerX2 = lowerX1 + PLATE_W;

    /* 交叠区（真正有电场的地方） */
    const ovX1 = Math.max(upperX1, lowerX1);
    const ovX2 = Math.min(upperX2, lowerX2);
    const ovW = Math.max(ovX2 - ovX1, 0);

    /* 背景网格 */
    ctx.save();
    ctx.strokeStyle = 'rgba(148,163,184,0.055)';
    ctx.lineWidth = 1;
    for (let gx = 0; gx < w; gx += 28) {
      ctx.beginPath(); ctx.moveTo(gx + 0.5, 0); ctx.lineTo(gx + 0.5, h); ctx.stroke();
    }
    for (let gy = 0; gy < h; gy += 28) {
      ctx.beginPath(); ctx.moveTo(0, gy + 0.5); ctx.lineTo(w, gy + 0.5); ctx.stroke();
    }
    ctx.restore();

    /* 场强归一化 0..1（用于亮度与流速） */
    const eNorm = P.clamp(
      (Math.log10(Math.max(fieldInfo.E, 1)) - 2) / 5.2, 0.08, 1);

    /* 场线：只画在交叠区，数量随重叠宽度变化 */
    const LINES = Math.max(2, Math.min(gap < 40 ? 7 : 11,
      Math.round(ovW / 34)));
    const lineAlpha = 0.16 + eNorm * 0.6;
    const lineW = gap < 40 ? 1 : 1.3;
    ctx.save();
    ctx.lineWidth = lineW;
    for (let i = 0; i < LINES; i++) {
      const lx = ovX1 + (ovW * (i + 0.5)) / LINES;
      const grad = ctx.createLinearGradient(0, yTop, 0, yBot);
      grad.addColorStop(0, `rgba(34,211,238,${lineAlpha * 0.95})`);
      grad.addColorStop(0.5, `rgba(56,189,248,${lineAlpha * 0.65})`);
      grad.addColorStop(1, `rgba(34,211,238,${lineAlpha * 0.95})`);
      ctx.strokeStyle = grad;
      ctx.beginPath();
      ctx.moveTo(lx, yTop + TH);
      ctx.lineTo(lx, yBot - TH);
      ctx.stroke();

      /* 箭头：指向下极板（E 从正到负）；间隙太窄时不画，免得糊住 */
      const arrows = gap < 34 ? 1 : Math.max(1, Math.round(gap / 46));
      for (let a = 0; a < arrows; a++) {
        const ay = yTop + TH + ((a + 0.5) / arrows) * (yBot - yTop - TH * 2);
        ctx.beginPath();
        ctx.moveTo(lx - 4, ay - 5);
        ctx.lineTo(lx, ay + 3);
        ctx.lineTo(lx + 4, ay - 5);
        ctx.strokeStyle = `rgba(56,189,248,${lineAlpha})`;
        ctx.lineWidth = 1.4;
        ctx.stroke();
      }
    }

    /* 流动的"场粒子"，速度 ∝ E */
    if (!reduceMotion) {
      const speed = 0.55 + eNorm * 1.6;
      for (let i = 0; i < LINES; i++) {
        const lx = ovX1 + (ovW * (i + 0.5)) / LINES;
        for (let k = 0; k < 2; k++) {
          const phase = (t * speed * 0.001 + i * 0.19 + k * 0.5) % 1;
          const py = yTop + TH + phase * (yBot - yTop - TH * 2);
          const fade = Math.sin(phase * Math.PI);
          ctx.beginPath();
          ctx.arc(lx, py, 2.1, 0, Math.PI * 2);
          ctx.fillStyle = `rgba(165,243,252,${0.15 + fade * 0.75})`;
          ctx.fill();
        }
      }
    }
    ctx.restore();

    /* 交叠区背景高亮：让"有效面积"一眼可见 */
    if (ovW > 0) {
      ctx.save();
      const rg = ctx.createLinearGradient(0, yTop, 0, yBot);
      rg.addColorStop(0, 'rgba(251,113,133,0.10)');
      rg.addColorStop(0.5, 'rgba(56,189,248,0.13)');
      rg.addColorStop(1, 'rgba(56,189,248,0.10)');
      ctx.fillStyle = rg;
      ctx.fillRect(ovX1, yTop - TH, ovW, (yBot - yTop) + TH * 2);
      ctx.restore();
    }

    /* 下极板（先画，上极板压在上面，体现推导里的观察方向） */
    drawPlate(lowerX1, yBot, PLATE_W, TH, '#38bdf8', '#0ea5e9');
    /* 上极板 (+Q) */
    drawPlate(upperX1, yTop - TH, PLATE_W, TH, '#fb7185', '#f43f5e');

    /* 未交叠部分加斜纹遮罩，表示"这里没有场、也不贡献电容" */
    ctx.save();
    ctx.strokeStyle = 'rgba(7,10,20,0.55)';
    ctx.lineWidth = 1;
    const hatched = [
      [upperX1, upperX2, yTop - TH],
      [upperX1, upperX2, yBot]
    ];
    for (const [px1, px2, py] of hatched) {
      const segs = [];
      if (ovX1 > px1) segs.push([px1, Math.min(ovX1, px2)]);
      if (ovX2 < px2) segs.push([Math.max(ovX2, px1), px2]);
      for (const [sx1, sx2] of segs) {
        if (sx2 - sx1 <= 0.5) continue;
        ctx.fillStyle = 'rgba(7,10,20,0.5)';
        ctx.fillRect(sx1, py, sx2 - sx1, TH);
        for (let hx = sx1; hx < sx2; hx += 6) {
          ctx.beginPath();
          ctx.moveTo(hx, py + TH);
          ctx.lineTo(hx + TH, py);
          ctx.stroke();
        }
      }
    }
    ctx.restore();

    /* 极板上的电荷符号：只标在交叠区内（电荷只分布在正对面上） */
    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const nCharge = Math.max(2, Math.min(18, Math.round(ovW / 30)));
    for (let i = 0; i < nCharge; i++) {
      const px = ovX1 + (ovW * (i + 0.5)) / nCharge;
      ctx.font = 'bold 15px ui-monospace, monospace';
      ctx.fillStyle = 'rgba(254,205,211,0.95)';
      ctx.fillText('+', px, yTop - TH - 11);
      ctx.fillStyle = 'rgba(186,230,253,0.95)';
      ctx.fillText('−', px, yBot + TH + 12);
    }
    ctx.restore();

    /* S 标注：刻度线画在交叠区宽度上；文字太宽时收短为箭头样式 */
    ctx.save();
    ctx.strokeStyle = 'rgba(148,163,184,0.6)';
    ctx.fillStyle = '#94a3b8';
    ctx.lineWidth = 1;
    const sy = yTop - TH - 34;
    ctx.beginPath();
    ctx.moveTo(ovX1, sy + 5); ctx.lineTo(ovX1, sy - 3);
    ctx.moveTo(ovX2, sy + 5); ctx.lineTo(ovX2, sy - 3);
    ctx.moveTo(ovX1, sy); ctx.lineTo(ovX2, sy);
    ctx.stroke();
    ctx.font = 'italic 13px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    const sLabel = `S = ${P.trim(fieldInfo.S, 3)} cm²（正对区）`;
    ctx.fillText(sLabel, (ovX1 + ovX2) / 2, sy - 5);
    /* 交叠区窄于文字时，用细引线把标注连到刻度中点，避免误读 */
    const lblW = ctx.measureText(sLabel).width;
    if (ovW < lblW) {
      ctx.strokeStyle = 'rgba(148,163,184,0.28)';
      ctx.setLineDash([2, 3]);
      const midX = (ovX1 + ovX2) / 2;
      ctx.beginPath();
      ctx.moveTo(midX, sy - 2);
      ctx.lineTo(midX, sy + 6);
      ctx.stroke();
      ctx.setLineDash([]);
    }
    ctx.restore();

    /* 错动箭头：标出下极板相对上极板的平移量 */
    if (slideOffset > 1.5) {
      ctx.save();
      ctx.strokeStyle = 'rgba(52,211,153,0.75)';
      ctx.fillStyle = 'rgba(52,211,153,0.95)';
      ctx.lineWidth = 1.2;
      const ay2 = yBot + TH + 26;
      ctx.beginPath();
      ctx.moveTo(upperX1, ay2);
      ctx.lineTo(lowerX1, ay2);
      ctx.moveTo(upperX1 + 7, ay2 - 4);
      ctx.lineTo(upperX1, ay2);
      ctx.lineTo(upperX1 + 7, ay2 + 4);
      ctx.stroke();
      ctx.font = '11px ui-monospace, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText('极板错动', upperX1 + 10, ay2 + 5);
      ctx.restore();
    }

    /* d 标注（左侧） */
    ctx.save();
    ctx.strokeStyle = 'rgba(251,191,36,0.75)';
    ctx.fillStyle = '#fbbf24';
    ctx.lineWidth = 1.2;
    const dx = upperX1 - 26;
    ctx.beginPath();
    ctx.moveTo(dx, yTop); ctx.lineTo(dx, yBot);
    ctx.moveTo(dx - 4, yTop + 6); ctx.lineTo(dx, yTop);
    ctx.lineTo(dx + 4, yTop + 6);
    ctx.moveTo(dx - 4, yBot - 6); ctx.lineTo(dx, yBot);
    ctx.lineTo(dx + 4, yBot - 6);
    ctx.stroke();
    ctx.save();
    ctx.translate(dx - 9, cy);
    ctx.rotate(-Math.PI / 2);
    ctx.font = 'italic 13px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`d = ${P.length(state.d * 1e-3)}`, 0, 0);
    ctx.restore();
    ctx.restore();

    /* E / εr 读数：右上角，避开下方的错动标注 */
    ctx.save();
    ctx.textAlign = 'right';
    ctx.textBaseline = 'top';
    ctx.font = '12px ui-monospace, monospace';
    ctx.fillStyle = fieldInfo.breakdown ? '#fb7185' : 'rgba(165,243,252,0.92)';
    ctx.fillText(`E = ${P.si(fieldInfo.E, 'V/m', 3)}`, w - 18, 14);
    ctx.fillStyle = 'rgba(148,163,184,0.85)';
    ctx.fillText(`εr = ${P.trim(fieldInfo.er, 3)}`, w - 18, 32);
    ctx.restore();

    /* 击穿警示：框住交叠区 */
    if (fieldInfo.breakdown) {
      ctx.save();
      ctx.strokeStyle = 'rgba(251,113,133,0.85)';
      ctx.lineWidth = 2;
      ctx.setLineDash([7, 5]);
      ctx.strokeRect(ovX1 - 8, yTop - TH - 8, ovW + 16,
                     (yBot - yTop) + TH * 2 + 16);
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(251,113,133,0.95)';
      ctx.font = 'bold 12px ui-monospace, monospace';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText('⚠ 介质击穿风险', ovX1 - 6, yTop - TH - 26);
      ctx.restore();
    }
  }

  function drawPlate(x, y, w, h, c1, c2) {
    const ctx = fctx;
    const g = ctx.createLinearGradient(0, y, 0, y + h);
    g.addColorStop(0, c1);
    g.addColorStop(1, c2);
    ctx.save();
    ctx.shadowColor = c1;
    ctx.shadowBlur = 16;
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.roundRect ? ctx.roundRect(x, y, w, h, 4) : ctx.rect(x, y, w, h);
    ctx.fill();
    ctx.restore();
  }

  /* ══════════════════════════ 传感器画布 ══════════════════════════ */

  const sensorCanvas = $('sensorCanvas');
  const sctx = sensorCanvas.getContext('2d');
  let sW = 0, sH = 0;
  let sensorInfo = { gapPx: 40, xPx: 0, d0: 1, x: 0, dC: 0, ratio: 0 };

  function sizeSensor() {
    const dpr = window.devicePixelRatio || 1;
    sW = sensorCanvas.clientWidth;
    sH = sensorCanvas.clientHeight;
    if (sensorCanvas.width !== Math.round(sW * dpr) ||
        sensorCanvas.height !== Math.round(sH * dpr)) {
      sensorCanvas.width = Math.round(sW * dpr);
      sensorCanvas.height = Math.round(sH * dpr);
    }
    sctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function drawSensor() {
    if (!sW) sizeSensor();
    const ctx = sctx;
    const w = sW, h = sH;
    ctx.clearRect(0, 0, w, h);

    const cy = h / 2;
    const gap = sensorInfo.gapPx;
    const xPx = sensorInfo.xPx;

    /* 组织（右侧靶区） */
    const tissueX = w - 46;
    const g = ctx.createRadialGradient(tissueX, cy, 4, tissueX, cy, 62);
    g.addColorStop(0, 'rgba(244,114,182,0.4)');
    g.addColorStop(1, 'rgba(190,24,93,0.05)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.ellipse(tissueX, cy, 54, h * 0.42, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(244,114,182,0.38)';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    /* 器械本体（左侧固定） */
    const bodyW = Math.max(64, w * 0.24);
    const bodyX = 16;
    ctx.save();
    const bg = ctx.createLinearGradient(0, cy - 20, 0, cy + 20);
    bg.addColorStop(0, '#334155');
    bg.addColorStop(0.5, '#64748b');
    bg.addColorStop(1, '#334155');
    ctx.fillStyle = bg;
    ctx.beginPath();
    if (ctx.roundRect) ctx.roundRect(bodyX, cy - 20, bodyW, 40, 10);
    else ctx.rect(bodyX, cy - 20, bodyW, 40);
    ctx.fill();
    ctx.restore();

    /* 固定极板贴在组织表面，位置固定 */
    const fixedPlateX = tissueX - 62;
    /* 动极板随器械尖端推进，间隙 = fixedPlateX - movingPlateX */
    const movingPlateX = fixedPlateX - gap;

    /* 器械杆：从本体连到动极板 */
    ctx.save();
    ctx.fillStyle = '#94a3b8';
    ctx.beginPath();
    ctx.moveTo(bodyX + bodyW, cy - 7);
    ctx.lineTo(movingPlateX, cy - 4);
    ctx.lineTo(movingPlateX, cy + 4);
    ctx.lineTo(bodyX + bodyW, cy + 7);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    drawSmallPlate(movingPlateX, cy - 26, 6, 52, '#fb7185');
    drawSmallPlate(fixedPlateX, cy - 26, 6, 52, '#38bdf8');

    /* 极板间的场线，数量随间隙变化 */
    ctx.save();
    ctx.strokeStyle = 'rgba(34,211,238,0.5)';
    ctx.lineWidth = 1.1;
    ctx.setLineDash([3, 4]);
    for (let i = 0; i < 5; i++) {
      const yy = cy - 20 + i * 10;
      ctx.beginPath();
      ctx.moveTo(movingPlateX + 6, yy);
      ctx.lineTo(fixedPlateX, yy);
      ctx.stroke();
    }
    ctx.restore();

    /* 位移标注：从"零位"到动极板 */
    ctx.save();
    const ay = cy + 44;
    ctx.strokeStyle = 'rgba(251,191,36,0.8)';
    ctx.fillStyle = '#fbbf24';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(sensorInfo.zeroX, ay);
    ctx.lineTo(movingPlateX + 3, ay);
    ctx.moveTo(movingPlateX + 8, ay - 4);
    ctx.lineTo(movingPlateX + 3, ay);
    ctx.lineTo(movingPlateX + 8, ay + 4);
    ctx.stroke();
    ctx.font = '11px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillText(`x = ${P.length(sensorInfo.x)}`, (sensorInfo.zeroX + movingPlateX) / 2, ay + 4);
    ctx.restore();

    /* 间隙标注 */
    ctx.save();
    ctx.fillStyle = 'rgba(148,163,184,0.92)';
    ctx.font = '11px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.fillText(`d = ${P.length(sensorInfo.d0 - sensorInfo.x)}`,
                 (movingPlateX + fixedPlateX) / 2 + 3, cy - 32);
    ctx.restore();

    /* 间隙被压得很小时提示 */
    if (gap < 12) {
      ctx.save();
      ctx.fillStyle = 'rgba(251,113,133,0.95)';
      ctx.font = 'bold 11px ui-monospace, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillText('间隙趋零 · 灵敏度极高', fixedPlateX - 30, cy + 66);
      ctx.restore();
    }
  }

  function drawSmallPlate(x, y, w, h, color) {
    const ctx = sctx;
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = 10;
    ctx.fillStyle = color;
    ctx.fillRect(x, y, w, h);
    ctx.restore();
  }

  /* ══════════════════════════ 实验台：求解 + 渲染 ══════════════════════════ */

  let chartCd, chartSens, chartSensor;
  let curSolution = null;

  function solveState() {
    const mat = matByKey(state.matKey);
    const sol = P.solve({
      S: state.S * 1e-4,       // cm² → m²
      d: state.d * 1e-3,       // mm → m
      er: state.er,
      mode: state.mode,
      U: state.U,
      Q: state.Q * 1e-9,       // nC → C
      eb: mat.strength
    });
    sol.mat = mat;
    return sol;
  }

  function renderLab() {
    const sol = solveState();
    curSolution = sol;

    /* ── 读数 ── */
    $('heroC').textContent = P.si(sol.C, 'F', 3);
    $('roC').textContent = P.si(sol.C, 'F', 4);
    $('roCsub').textContent = `ε₀εrS/d`;
    $('roQ').textContent = P.si(sol.Q, 'C', 3);
    $('roQsub').textContent = state.mode === 'U' ? 'Q = CU（电源补充）' : 'Q 被锁定';
    $('roU').textContent = P.si(sol.U, 'V', 3);
    $('roUsub').textContent = state.mode === 'U' ? 'U 恒定' : 'U = Q/C（随 d 变）';
    $('roE').textContent = P.si(sol.E, 'V/m', 3);
    $('roEsub').textContent = `= σ/(ε₀εr) = ${P.si(sol.EfromSigma, 'V/m', 3)}`;
    $('roSigma').textContent = P.si(sol.sigma, 'C/m²', 3);
    $('roW').textContent = P.si(sol.W, 'J', 3);

    /* ── 击穿仪表 ── */
    const ratio = P.clamp(sol.fieldRatio, 0, 1.6);
    const pct = Math.min(ratio / 1.2, 1) * 100;
    $('gaugeFill').style.transform = `scaleX(${(100 - pct) / 100})`;
    $('gaugeMark').style.left = `${pct}%`;
    $('ebLabel').textContent = `Eb = ${P.si(sol.eb, 'V/m', 2)} (${sol.mat.name})`;

    const bdText = $('breakdownText');
    if (sol.breakdown) {
      bdText.textContent = `⚠ 已超过击穿场强 (${(sol.fieldRatio * 100).toFixed(0)}%)`;
      bdText.className = 'mono danger';
    } else if (sol.fieldRatio > 0.7) {
      bdText.textContent = `接近极限 ${(sol.fieldRatio * 100).toFixed(0)}%`;
      bdText.className = 'mono warn';
    } else {
      bdText.textContent = `安全 ${(sol.fieldRatio * 100).toFixed(0)}%`;
      bdText.className = 'mono';
    }

    /* ── 画面 ── */
    fieldInfo = {
      gapPx: gapPx(state.d),
      S: state.S,
      E: sol.E,
      sigma: sol.sigma,
      C: sol.C,
      U: sol.U,
      breakdown: sol.breakdown,
      er: sol.er,
      matColor: sol.mat.color
    };
    $('foMode').textContent = state.mode === 'U'
      ? '接电源 · U 恒定'
      : '已断开 · Q 恒定';
    $('foMode').style.color = state.mode === 'U' ? '#22d3ee' : '#fbbf24';

    updateCharts(sol);
  }

  function updateCharts(sol) {
    if (!chartCd) return;

    /* C–d */
    const pts = [];
    for (let i = 0; i <= 140; i++) {
      const dmm = D_LO * Math.pow(D_HI / D_LO, i / 140);
      pts.push({ x: dmm, y: P.capacitance(state.S * 1e-4, dmm * 1e-3, state.er) });
    }
    chartCd.setSeries([{ points: pts, color: '#22d3ee', width: 2.2, fill: 'rgba(34,211,238,0.13)' }]);
    chartCd.setMarkers([{
      x: state.d, y: sol.C, color: '#fb7185', ring: true, guide: true,
      label: `${P.si(sol.C, 'F', 3)}`
    }]);
    chartCd.setOptions({
      hoverText: (p) => [`d = ${P.trim(p.x, 3)} mm`, `C = ${P.si(p.y, 'F', 3)}`]
    });
    chartCd.draw();

    /* 灵敏度 */
    const sp = [];
    for (let i = 0; i <= 140; i++) {
      const dmm = D_LO * Math.pow(D_HI / D_LO, i / 140);
      const d = dmm * 1e-3;
      sp.push({ x: dmm, y: (P.EPS0 * state.er * state.S * 1e-4) / (d * d) });
    }
    chartSens.setSeries([{ points: sp, color: '#a78bfa', width: 2.2, fill: 'rgba(167,139,250,0.13)' }]);
    chartSens.setMarkers([{
      x: state.d, y: Math.abs(sol.dCdd), color: '#fb7185', ring: true, guide: true,
      label: `${P.si(Math.abs(sol.dCdd), 'F/m', 2)}`
    }]);
    chartSens.setOptions({
      hoverText: (p) => [`d = ${P.trim(p.x, 3)} mm`, `|dC/dd| = ${P.si(p.y, 'F/m', 2)}`]
    });
    chartSens.draw();
  }

  /* ══════════════════════════ 实验台：事件绑定 ══════════════════════════ */

  const inS = $('inS'), inD = $('inD'), inEr = $('inEr'), inU = $('inU'), inQ = $('inQ');

  function syncOutputs() {
    $('outS').textContent = `${P.trim(state.S, 3)} cm²`;
    $('outD').textContent = P.length(state.d * 1e-3);
    $('outEr').textContent = P.trim(state.er, 3);
    $('outU').textContent = `${P.trim(state.U, 3)} V`;
    $('outQ').textContent = `${P.trim(state.Q, 3)} nC`;

    /* 正对面积占比（S / S_MAX），占比条居中对称增长 */
    const frac = P.clamp(state.S / S_MAX, 0, 1);
    $('overlapPct').textContent = `${Math.round(frac * 100)} %`;
    const fill = $('overlapBar').firstElementChild;
    fill.style.width = `${frac * 100}%`;

    const mat = matByKey(state.matKey);
    $('erBar').firstElementChild.style.width =
      `${P.clamp((Math.log10(state.er) / 2) * 100, 3, 100)}%`;
    $('erBar').firstElementChild.style.background =
      `linear-gradient(90deg, ${mat.color}, #a78bfa)`;

    [inS, inD, inU, inQ].forEach(setFill);
  }

  /* 材料下拉 */
  P.MATERIALS.forEach((m) => {
    const o = document.createElement('option');
    o.value = m.key;
    o.textContent = `${m.name}　εr = ${m.er}`;
    inEr.appendChild(o);
  });
  inEr.value = state.matKey;

  inS.addEventListener('input', () => {
    state.S = parseFloat(inS.value);
    syncOutputs(); renderLab();
  });

  inD.addEventListener('input', () => {
    state.d = parseFloat(inD.value);
    syncOutputs(); renderLab();
  });

  inEr.addEventListener('change', () => {
    state.matKey = inEr.value;
    state.er = matByKey(state.matKey).er;
    syncOutputs(); renderLab();
  });

  inU.addEventListener('input', () => {
    state.U = uFromSlider(parseFloat(inU.value));
    syncOutputs(); renderLab();
  });

  inQ.addEventListener('input', () => {
    state.Q = qFromSlider(parseFloat(inQ.value));
    syncOutputs(); renderLab();
  });

  /* 模式切换：保持物理量连续，避免跳变 */
  document.querySelectorAll('.segmented button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.mode;
      if (mode === state.mode) return;

      const sol = curSolution || solveState();
      if (mode === 'Q') {
        state.Q = P.clamp(parseFloat((sol.Q * 1e9).toPrecision(4)), Q_MIN, Q_MAX);
        inQ.value = qToSlider(state.Q);
      } else {
        state.U = P.clamp(parseFloat(sol.U.toPrecision(4)), U_MIN, U_MAX);
        inU.value = uToSlider(state.U);
      }
      state.mode = mode;

      document.querySelectorAll('.segmented button').forEach((b) => {
        const on = b === btn;
        b.classList.toggle('active', on);
        b.setAttribute('aria-checked', String(on));
      });
      $('groupU').hidden = mode !== 'U';
      $('groupQ').hidden = mode !== 'Q';

      syncOutputs(); renderLab();
    });
  });

  /* 复位 */
  $('btnReset').addEventListener('click', () => applyPreset(DEFAULT));

  /* 预设 */
  const PRESETS = {
    default: { S: 25, d: 1, er: 1, matKey: 'air', mode: 'U', U: 12, Q: 1 },
    sensor:  { S: 4, d: 0.2, er: 2.9, matKey: 'silicone', mode: 'U', U: 5, Q: 1 },
    ceramic: { S: 20, d: 0.5, er: 100, matKey: 'ceramic', mode: 'U', U: 10, Q: 1 },
    vacuum:  { S: 50, d: 0.02, er: 1, matKey: 'air', mode: 'U', U: 30, Q: 1 },
    breakdown: { S: 25, d: 0.02, er: 1, matKey: 'air', mode: 'U', U: 900, Q: 1 }
  };

  document.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => applyPreset(PRESETS[btn.dataset.preset]));
  });

  function applyPreset(p) {
    Object.assign(state, p);
    inS.value = state.S;
    inD.value = state.d;
    inU.value = uToSlider(state.U);
    inQ.value = qToSlider(state.Q);
    inEr.value = state.matKey;

    document.querySelectorAll('.segmented button').forEach((b) => {
      const on = b.dataset.mode === state.mode;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', String(on));
    });
    $('groupU').hidden = state.mode !== 'U';
    $('groupQ').hidden = state.mode !== 'Q';

    syncOutputs();
    fitChartRanges();
    renderLab();
  }

  /* ══════════════════════════ 传感器：计算 + 渲染 ══════════════════════════ */

  const sD0 = $('sD0'), sS = $('sS'), sMat = $('sMat'), sX = $('sX'), sRes = $('sRes'), sNoise = $('sNoise');

  P.MATERIALS.forEach((m) => {
    const o = document.createElement('option');
    o.value = m.key;
    o.textContent = `${m.name}　εr = ${m.er}`;
    sMat.appendChild(o);
  });
  sMat.value = sstate.matKey;

  function sensorXMax() {
    return sstate.d0 * 1e-3 * 0.12; // 最大位移取间隙的 12%
  }

  function sensorState() {
    const d0 = sstate.d0 * 1e-3;
    const S = sstate.S * 1e-6;   // mm² → m²
    const init = P.sensorInit(d0, S, sstate.er);
    const xMax = sensorXMax();
    const xTrue = (parseFloat(sX.value) / 100) * xMax;   // 滑杆为 0–100 %

    const truth = P.sensorAt(init, xTrue);

    /* 测量链：零点标定 → 噪声 → 量化
       真实传感器会先测得零位读数 C₀_meas 作为基准（同样被量化），
       所以 ΔC = C_meas − C₀_meas，零点处天然为 0。 */
    const C0meas = P.quantize(init.C0, sstate.res);
    let noiseF = 0;
    if (sstate.noise) {
      const seed = xTrue * 1e9 + sstate.d0 * 7.3 + sstate.S * 0.11 + sstate.res * 1e18;
      noiseF = (hash01(seed) + hash01(seed + 17.7) - 1) * sstate.res * 0.6;
    }
    const Cmeas = P.quantize(truth.C + noiseF, sstate.res);
    const dC = Cmeas - C0meas;

    const xHat = P.sensorInvert({ ...init, C0: C0meas }, dC);
    const xLin = P.sensorInvertLinear({ ...init, C0: C0meas }, dC);
    const err = xHat - xTrue;
    const dxRes = P.sensorResolution({ ...init, C0: C0meas }, sstate.res);

    return {
      init, C0meas, xMax, xTrue, truth, Cmeas, dC, xHat, xLin, err, dxRes
    };
  }

  function renderSensor() {
    const r = sensorState();
    const init = r.init;

    /* 输出标签 */
    $('outD0').textContent = P.length(init.d0);
    $('outSS').textContent = `${P.trim(sstate.S, 3)} mm²`;
    $('outSMat').textContent = `εr = ${P.trim(sstate.er, 3)}`;
    $('outX').textContent = P.length(r.xTrue);
    $('xMaxLabel').textContent = P.length(r.xMax);
    $('outRes').textContent = P.si(sstate.res, 'F', 1);

    [sD0, sS, sX].forEach(setFill);

    /* 流程 */
    $('flTrue').textContent = P.length(r.xTrue);
    $('flC').textContent = P.si(r.Cmeas, 'F', 4);
    $('flDC').textContent = P.si(r.dC, 'F', 3);
    $('flXhat').textContent = P.length(r.xHat);

    /* 指标 */
    const errAbs = Math.abs(r.err);
    $('smErr').textContent = errAbs < 1e-12 ? '≈ 0' : P.length(errAbs);
    $('smLin').textContent = P.length(r.xLin);
    $('smRes').textContent = P.length(r.dxRes);
    $('smSens').textContent = `${P.trim(init.sensitivityPFperMM, 3)} pF/mm`;
    $('smC0').textContent = P.si(r.C0meas, 'F', 4);
    $('smNonlin').textContent = `${P.trim((r.xMax / init.d0) * 100, 2)} %`;

    const st = $('sensorStatus');
    if (errAbs * 3 < r.dxRes) {
      st.textContent = '测量可信';
      st.style.color = '#34d399';
    } else if (errAbs < r.dxRes * 8) {
      st.textContent = '受分辨率限制';
      st.style.color = '#fbbf24';
    } else {
      st.textContent = '误差偏大';
      st.style.color = '#fb7185';
    }

    /* 传感器示意图布局参数（与 drawSensor 保持一致） */
    const visW = sW || sensorCanvas.clientWidth || 360;
    const fixedPlateX = visW - 46 - 62;
    const zeroX = fixedPlateX - 50;                  // x=0 时动极板的固定参考位置
    const gapPxVis = 16 + (1 - (r.xTrue / r.xMax)) * 34;
    sensorInfo = {
      gapPx: Math.max(gapPxVis, 3),
      zeroX,
      d0: init.d0,
      x: r.xTrue,
      dC: r.dC
    };

    /* 曲线 */
    if (chartSensor) {
      const pts = [], lin = [];
      const slope = r.C0meas / init.d0;     // 用标定后的零点斜率，与反演链一致
      for (let i = 0; i <= 120; i++) {
        const x = (i / 120) * r.xMax;
        const at = P.sensorAt(init, x);
        pts.push({ x, y: at.C - r.C0meas });
        lin.push({ x, y: slope * x });
      }
      chartSensor.setSeries([
        { points: lin, color: '#94a3b8', width: 1.4, dash: [5, 4], interactive: false },
        { points: pts, color: '#f472b6', width: 2.2, fill: 'rgba(244,114,182,0.12)' }
      ]);
      chartSensor.setMarkers(r.xTrue > 0 ? [{
        x: r.xTrue, y: r.dC, color: '#22d3ee', ring: true, guide: true,
        label: `ΔC = ${P.si(r.dC, 'F', 2)}`
      }] : []);
      chartSensor.setOptions({
        x: { format: (v) => P.trim(v * 1e6, 3) },
        hoverText: (p) => [`x = ${P.length(p.x)}`, `ΔC = ${P.si(p.y, 'F', 3)}`]
      });
      chartSensor.draw();
    }
  }

  sD0.addEventListener('input', () => {
    sstate.d0 = parseFloat(sD0.value);
    renderSensor();
  });

  sS.addEventListener('input', () => {
    sstate.S = parseFloat(sS.value);
    renderSensor();
  });

  sMat.addEventListener('change', () => {
    sstate.matKey = sMat.value;
    sstate.er = matByKey(sstate.matKey).er;
    renderSensor();
  });

  sX.addEventListener('input', () => {
    sstate.xFrac = parseFloat(sX.value) / 1000;
    renderSensor();
  });

  sRes.addEventListener('change', () => {
    sstate.res = parseFloat(sRes.value);
    renderSensor();
  });

  sNoise.addEventListener('change', () => {
    sstate.noise = sNoise.checked;
    renderSensor();
  });

  /* ══════════════════════════ 图表初始化 ══════════════════════════ */

  function initCharts() {
    chartCd = new window.Chart($('chartCd'), {
      x: { min: D_LO, max: D_HI, log: true, label: 'd / mm （对数）', format: (v) => P.trim(v, 3) },
      y: { min: 1e-13, max: 1e-8, log: true, label: 'C / F （对数）', format: (v) => P.si(v, 'F', 1) },
      interactive: true
    });

    chartSens = new window.Chart($('chartSens'), {
      x: { min: D_LO, max: D_HI, log: true, label: 'd / mm （对数）', format: (v) => P.trim(v, 3) },
      y: { min: 1e-9, max: 1e-4, log: true, label: '|dC/dd| / (F·m⁻¹)', format: (v) => P.si(v, 'F/m', 1) },
      interactive: true
    });

    chartSensor = new window.Chart($('chartSensor'), {
      x: { min: 0, max: sensorXMax(), log: false, label: 'x / µm', format: (v) => P.trim(v * 1e6, 3) },
      y: { min: 0, max: 1e-12, log: false, label: 'ΔC / F', format: (v) => P.si(v, 'F', 2) },
      interactive: true
    });

    /* 调试句柄：便于控制台检查图表状态，也供端到端验收脚本使用 */
    window.__capCharts = { chartCd, chartSens, chartSensor };
  }

  /** 曲线纵轴范围随参数自适应（避免曲线被裁掉） */
  function fitChartRanges() {
    const Cmax = P.capacitance(state.S * 1e-4, D_LO * 1e-3, state.er);
    const Cmin = P.capacitance(state.S * 1e-4, D_HI * 1e-3, state.er);
    chartCd.setY({
      min: Math.pow(10, Math.floor(Math.log10(Cmin)) - 0.4),
      max: Math.pow(10, Math.ceil(Math.log10(Cmax)) + 0.4)
    });

    const Smax = (P.EPS0 * state.er * state.S * 1e-4) / Math.pow(D_LO * 1e-3, 2);
    const Smin = (P.EPS0 * state.er * state.S * 1e-4) / Math.pow(D_HI * 1e-3, 2);
    chartSens.setY({
      min: Math.pow(10, Math.floor(Math.log10(Smin)) - 0.4),
      max: Math.pow(10, Math.ceil(Math.log10(Smax)) + 0.4)
    });
  }

  function fitSensorRange() {
    const r = sensorState();
    const maxDC = P.sensorAt(r.init, r.xMax).C - r.C0meas;
    chartSensor.setX({ min: 0, max: r.xMax });
    chartSensor.setY({ min: 0, max: maxDC * 1.15 });
  }

  /* ══════════════════════════ 主循环 ══════════════════════════ */

  let rafId = null;
  let lastT = 0;
  let visible = true;

  function loop(t) {
    if (!visible) { rafId = null; return; }
    if (t - lastT > 32) {          // 约 30 fps，足够顺滑且省电
      lastT = t;
      drawField(t);
      drawSensor();
    }
    rafId = requestAnimationFrame(loop);
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    } else if (!rafId) {
      rafId = requestAnimationFrame(loop);
    }
  });

  /* ══════════════════════════ 部署地址回填 ══════════════════════════ */

  function fillAnswerUrl() {
    const el = $('answerUrl');
    const base = location.href.split('#')[0];
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      if (base.includes('github.io') || base.includes('github.com')) {
        el.textContent = base;
      } else {
        el.textContent = base + '　（本地预览）';
      }
    } else {
      el.textContent = '部署到 GitHub Pages 后自动显示';
    }
  }

  /* ══════════════════════════ 启动 ══════════════════════════ */

  function boot() {
    /* 滑杆位置由状态反算，保证 HTML 里的静态值与对数映射一致 */
    inS.value = state.S;
    inD.value = state.d;
    inU.value = uToSlider(state.U);
    inQ.value = qToSlider(state.Q);
    inEr.value = state.matKey;

    syncOutputs();
    renderLab();
    initCharts();
    fitChartRanges();
    renderLab();          // 图表范围确定后再画一次，保证标记点吸附
    renderSensor();
    fitSensorRange();
    renderSensor();
    fillAnswerUrl();

    sizeField();
    sizeSensor();
    drawField(0);
    drawSensor();
    if (!reduceMotion && !window.__noAnim) rafId = requestAnimationFrame(loop);

    window.addEventListener('resize', () => {
      sizeField();
      sizeSensor();
      drawField(performance.now());
      drawSensor();
      fitSensorRange();
      renderSensor();
    });

    /* 图表纵轴随 S、εr 变化而自适应 */
    let fitTimer = null;
    function scheduleFit() {
      clearTimeout(fitTimer);
      fitTimer = setTimeout(() => {
        fitChartRanges();
        fitSensorRange();
        renderLab();
        renderSensor();
      }, 60);
    }
    inS.addEventListener('input', scheduleFit);
    inEr.addEventListener('change', scheduleFit);
    sD0.addEventListener('input', () => { fitSensorRange(); renderSensor(); });
    sS.addEventListener('input', () => { fitSensorRange(); renderSensor(); });
    sMat.addEventListener('change', () => { fitSensorRange(); renderSensor(); });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
