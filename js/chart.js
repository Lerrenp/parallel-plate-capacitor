/*
 * chart.js — 极简 Canvas 2D 绘图工具
 * 支持线性 / 对数坐标轴、曲线、标记点、悬停十字线。
 * 不依赖任何第三方库，适配 devicePixelRatio。
 */
(function (root) {
  'use strict';

  const FONT = '12px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

  function niceStep(range, targetTicks) {
    const raw = range / Math.max(targetTicks, 1);
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const norm = raw / mag;
    let mult;
    if (norm <= 1) mult = 1;
    else if (norm <= 2) mult = 2;
    else if (norm <= 2.5) mult = 2.5;
    else if (norm <= 5) mult = 5;
    else mult = 10;
    return mult * mag;
  }

  function linTicks(min, max, target) {
    if (!(max > min)) return [min];
    const want = (typeof target === 'number' && target > 0) ? target : 5;
    const step = niceStep(max - min, want);
    if (!(step > 0) || !isFinite(step)) return [min, max];
    const start = Math.ceil(min / step) * step;
    const out = [];
    for (let v = start; v <= max + step * 1e-6; v += step) {
      out.push(Math.abs(v) < step * 1e-6 ? 0 : v);
    }
    return out;
  }

  function logTicks(min, max) {
    const lo = Math.floor(Math.log10(min));
    const hi = Math.ceil(Math.log10(max));
    const out = [];
    for (let e = lo; e <= hi; e++) {
      const v = Math.pow(10, e);
      if (v >= min * 0.999 && v <= max * 1.001) out.push(v);
    }
    return out;
  }

  class Chart {
    constructor(canvas, opts) {
      this.canvas = canvas;
      this.ctx = canvas.getContext('2d');
      this.opts = Object.assign({
        padding: { top: 20, right: 18, bottom: 38, left: 62 },
        x: { min: 0, max: 1, log: false, ticks: 6, label: '', format: null },
        y: { min: 0, max: 1, log: false, ticks: 5, label: '', format: null },
        grid: 'rgba(148,163,184,0.16)',
        axis: 'rgba(148,163,184,0.45)',
        text: '#94a3b8',
        bg: null
      }, opts || {});
      /* 保证分轴字段一定带回刻度数量与默认值 */
      this.opts.x = Object.assign({ min: 0, max: 1, log: false, ticks: 6, label: '', format: null }, this.opts.x);
      this.opts.y = Object.assign({ min: 0, max: 1, log: false, ticks: 5, label: '', format: null }, this.opts.y);
      this.series = [];
      this.markers = [];
      this.hover = null;

      this._onMove = this._onMove.bind(this);
      this._onLeave = this._onLeave.bind(this);
      canvas.addEventListener('pointermove', this._onMove);
      canvas.addEventListener('pointerleave', this._onLeave);

      if (typeof ResizeObserver === 'function') {
        this._ro = new ResizeObserver(() => this.draw());
        this._ro.observe(canvas);
      } else {
        /* 旧版浏览器兜底：窗口尺寸变化时重绘 */
        this._onResize = () => this.draw();
        window.addEventListener('resize', this._onResize);
      }
      this.draw();
    }

    /** 浅合并会整块覆盖 x / y / padding，这里对这三个对象做深合并 */
    setOptions(patch) {
      const next = Object.assign({}, this.opts, patch);
      ['x', 'y'].forEach((k) => {
        if (patch[k]) next[k] = Object.assign({}, this.opts[k], patch[k]);
      });
      if (patch.padding) {
        next.padding = Object.assign({}, this.opts.padding, patch.padding);
      }
      this.opts = next;
      return this;
    }

    setX(cfg) { this.opts.x = Object.assign({}, this.opts.x, cfg); return this; }
    setY(cfg) { this.opts.y = Object.assign({}, this.opts.y, cfg); return this; }

    setSeries(series) {
      this.series = series;
      return this;
    }

    setMarkers(markers) {
      this.markers = markers;
      return this;
    }

    /** 尺寸与绘图区 */
    _layout() {
      const canvas = this.canvas;
      const dpr = window.devicePixelRatio || 1;
      const cssW = canvas.clientWidth || 320;
      const cssH = canvas.clientHeight || 200;
      if (canvas.width !== Math.round(cssW * dpr) ||
          canvas.height !== Math.round(cssH * dpr)) {
        canvas.width = Math.round(cssW * dpr);
        canvas.height = Math.round(cssH * dpr);
      }
      const ctx = this.ctx;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const p = this.opts.padding;
      return {
        w: cssW, h: cssH,
        left: p.left,
        top: p.top,
        right: Math.max(cssW - p.right, p.left + 10),
        bottom: Math.max(cssH - p.bottom, p.top + 10)
      };
    }

    _sx(v, box) {
      const x = this.opts.x;
      if (x.log) {
        const t = (Math.log10(v) - Math.log10(x.min)) / (Math.log10(x.max) - Math.log10(x.min));
        return box.left + t * (box.right - box.left);
      }
      const t = (v - x.min) / (x.max - x.min);
      return box.left + t * (box.right - box.left);
    }

    _sy(v, box) {
      const y = this.opts.y;
      if (y.log) {
        const t = (Math.log10(v) - Math.log10(y.min)) / (Math.log10(y.max) - Math.log10(y.min));
        return box.bottom - t * (box.bottom - box.top);
      }
      const t = (v - y.min) / (y.max - y.min);
      return box.bottom - t * (box.bottom - box.top);
    }

    /** 屏幕 x → 数据 x（悬停用） */
    dataX(px, box) {
      const x = this.opts.x;
      const t = (px - box.left) / (box.right - box.left);
      if (x.log) {
        const lo = Math.log10(x.min), hi = Math.log10(x.max);
        return Math.pow(10, lo + t * (hi - lo));
      }
      return x.min + t * (x.max - x.min);
    }

    _fmt(v, axis) {
      const f = axis.format;
      if (f) return f(v);
      if (v === 0) return '0';
      const abs = Math.abs(v);
      if (abs >= 1e4 || abs < 1e-3) return v.toExponential(1).replace('e+', 'e');
      return String(parseFloat(v.toPrecision(3)));
    }

    draw() {
      const ctx = this.ctx;
      const box = this._layout();
      const o = this.opts;
      ctx.clearRect(0, 0, box.w, box.h);

      if (o.bg) {
        ctx.fillStyle = o.bg;
        ctx.fillRect(0, 0, box.w, box.h);
      }

      const xTicks = o.x.log
        ? logTicks(o.x.min, o.x.max)
        : linTicks(o.x.min, o.x.max, o.x.ticks);
      const yTicks = o.y.log
        ? logTicks(o.y.min, o.y.max)
        : linTicks(o.y.min, o.y.max, o.y.ticks);

      ctx.font = FONT;
      ctx.textBaseline = 'middle';

      /* 网格 + 刻度 */
      ctx.lineWidth = 1;
      ctx.strokeStyle = o.grid;
      for (const v of yTicks) {
        const y = Math.round(this._sy(v, box)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(box.left, y);
        ctx.lineTo(box.right, y);
        ctx.stroke();
      }
      for (const v of xTicks) {
        const x = Math.round(this._sx(v, box)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, box.top);
        ctx.lineTo(x, box.bottom);
        ctx.stroke();
      }

      /* 轴文字 */
      ctx.fillStyle = o.text;
      ctx.textAlign = 'right';
      for (const v of yTicks) {
        const y = this._sy(v, box);
        if (y < box.top - 1 || y > box.bottom + 1) continue;
        ctx.fillText(this._fmt(v, o.y), box.left - 8, y);
      }
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      for (const v of xTicks) {
        const x = this._sx(v, box);
        if (x < box.left - 1 || x > box.right + 1) continue;
        ctx.fillText(this._fmt(v, o.x), x, box.bottom + 8);
      }

      /* 轴标题（y 轴单位放在卡片头部，避免与刻度文字重叠） */
      if (o.x.label) {
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        ctx.fillStyle = o.text;
        ctx.fillText(o.x.label, box.right, box.h - 2);
      }

      /* 轴线 */
      ctx.strokeStyle = o.axis;
      ctx.beginPath();
      ctx.moveTo(box.left + 0.5, box.top);
      ctx.lineTo(box.left + 0.5, box.bottom + 0.5);
      ctx.lineTo(box.right, box.bottom + 0.5);
      ctx.stroke();

      /* 曲线（裁剪在绘图区内） */
      ctx.save();
      ctx.beginPath();
      ctx.rect(box.left, box.top, box.right - box.left, box.bottom - box.top);
      ctx.clip();
      for (const s of this.series) this._drawSeries(s, box);
      for (const m of this.markers) this._drawMarker(m, box);
      if (this.hover) this._drawCrosshair(box);
      ctx.restore();

      /* 标记点的文字放在裁剪之外，避免贴边被切 */
      for (const m of this.markers) this._drawMarkerLabel(m, box);
    }

    _drawSeries(s, box) {
      const ctx = this.ctx;
      const pts = s.points;
      if (!pts || pts.length === 0) return;

      if (s.fill && pts.length > 1) {
        ctx.beginPath();
        let started = false;
        for (const p of pts) {
          if (!isFinite(p.y)) continue;
          const X = this._sx(p.x, box), Y = this._sy(p.y, box);
          if (!started) { ctx.moveTo(X, Y); started = true; }
          else ctx.lineTo(X, Y);
        }
        const base = this._sy(
          this.opts.y.log ? Math.max(this.opts.y.min, 1e-30) : this.opts.y.min, box);
        ctx.lineTo(this._sx(pts[pts.length - 1].x, box), base);
        ctx.lineTo(this._sx(pts[0].x, box), base);
        ctx.closePath();
        const g = ctx.createLinearGradient(0, box.top, 0, box.bottom);
        g.addColorStop(0, s.fill);
        g.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = g;
        ctx.fill();
      }

      ctx.beginPath();
      ctx.strokeStyle = s.color || '#38bdf8';
      ctx.lineWidth = s.width || 2;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      if (s.dash) ctx.setLineDash(s.dash);
      let started = false;
      for (const p of pts) {
        if (!isFinite(p.y)) { started = false; continue; }
        const X = this._sx(p.x, box), Y = this._sy(p.y, box);
        if (!started) { ctx.moveTo(X, Y); started = true; }
        else ctx.lineTo(X, Y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }

    _drawMarker(m, box) {
      const ctx = this.ctx;
      const X = this._sx(m.x, box);
      const Y = this._sy(m.y, box);
      const r = m.r || 4.5;

      if (m.guide) {
        ctx.save();
        ctx.setLineDash([4, 4]);
        ctx.strokeStyle = m.color ? m.color + '66' : 'rgba(148,163,184,0.5)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(box.left, Y);
        ctx.lineTo(X, Y);
        ctx.moveTo(X, box.bottom);
        ctx.lineTo(X, Y);
        ctx.stroke();
        ctx.restore();
      }

      if (m.ring) {
        ctx.beginPath();
        ctx.arc(X, Y, r + 4, 0, Math.PI * 2);
        ctx.fillStyle = (m.color || '#38bdf8') + '33';
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(X, Y, r, 0, Math.PI * 2);
      ctx.fillStyle = m.color || '#38bdf8';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = '#0b1020';
      ctx.stroke();
    }

    _drawMarkerLabel(m, box) {
      if (!m.label) return;
      const ctx = this.ctx;
      const X = this._sx(m.x, box);
      const Y = this._sy(m.y, box);
      ctx.font = FONT;
      ctx.textBaseline = 'bottom';
      const pad = 6;

      const right = X + 10 + ctx.measureText(m.label).width < box.right;
      ctx.textAlign = right ? 'left' : 'right';
      const lx = right ? X + 10 : X - 10;
      const ly = Math.max(Y - 8, box.top + 12);

      /* 底板，避免压住曲线 */
      const w = ctx.measureText(m.label).width;
      const bx = right ? lx - pad / 2 : lx - w - pad / 2;
      ctx.fillStyle = 'rgba(9,13,26,0.82)';
      ctx.beginPath();
      const hgt = 17;
      const by = ly - hgt + 3;
      const rr = 4;
      ctx.moveTo(bx + rr, by);
      ctx.arcTo(bx + w + pad, by, bx + w + pad, by + hgt, rr);
      ctx.arcTo(bx + w + pad, by + hgt, bx, by + hgt, rr);
      ctx.arcTo(bx, by + hgt, bx, by, rr);
      ctx.arcTo(bx, by, bx + w + pad, by, rr);
      ctx.fill();

      ctx.fillStyle = m.labelColor || '#e2e8f0';
      ctx.fillText(m.label, lx, ly);
    }

    _drawCrosshair(box) {
      const ctx = this.ctx;
      const h = this.hover;
      const X = this._sx(h.x, box);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = 'rgba(226,232,240,0.45)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(X, box.top);
      ctx.lineTo(X, box.bottom);
      ctx.stroke();
      ctx.restore();

      for (const p of h.points) {
        const Y = this._sy(p.y, box);
        ctx.beginPath();
        ctx.arc(X, Y, 4, 0, Math.PI * 2);
        ctx.fillStyle = p.color;
        ctx.fill();
        ctx.strokeStyle = '#0b1020';
        ctx.lineWidth = 2;
        ctx.stroke();
      }

      /* 悬浮读数：贴右边界时改为左对齐，留出空间给数据线 */
      if (h.text) {
        ctx.font = FONT;
        ctx.textBaseline = 'top';
        const lines = h.text;
        const lw = Math.max(...lines.map((l) => ctx.measureText(l).width));
        const bw = lw + 14;
        const bh = lines.length * 16 + 10;

        let boxX = X + 12;
        if (boxX + bw > box.right - 4) boxX = X - 12 - bw;
        if (boxX < box.left + 4) boxX = box.left + 4;
        const boxY = box.top + 6;

        ctx.fillStyle = 'rgba(9,13,26,0.92)';
        ctx.beginPath();
        const rr = 5;
        ctx.moveTo(boxX + rr, boxY);
        ctx.arcTo(boxX + bw, boxY, boxX + bw, boxY + bh, rr);
        ctx.arcTo(boxX + bw, boxY + bh, boxX, boxY + bh, rr);
        ctx.arcTo(boxX, boxY + bh, boxX, boxY, rr);
        ctx.arcTo(boxX, boxY, boxX + bw, boxY, rr);
        ctx.fill();
        ctx.strokeStyle = 'rgba(148,163,184,0.28)';
        ctx.lineWidth = 1;
        ctx.stroke();

        ctx.textAlign = 'left';
        ctx.fillStyle = '#e2e8f0';
        lines.forEach((t, i) => ctx.fillText(t, boxX + 7, boxY + 6 + i * 16));
      }
    }

    _onMove(ev) {
      if (!this.opts.interactive) return;
      const box = this._layout();
      const rect = this.canvas.getBoundingClientRect();
      const px = ev.clientX - rect.left;
      if (px < box.left || px > box.right) { this._onLeave(); return; }
      const x = this.dataX(px, box);

      const points = [];
      let best = null;
      for (const s of this.series) {
        if (!s.points || s.interactive === false) continue;
        let bestPt = null, bestDist = Infinity;
        for (const p of s.points) {
          const dist = Math.abs(
            this.opts.x.log ? Math.log10(p.x) - Math.log10(x) : p.x - x);
          if (dist < bestDist) { bestDist = dist; bestPt = p; }
        }
        if (bestPt) {
          points.push({ y: bestPt.y, color: s.color });
          if (!best || bestDist < best.dist) best = { x: bestPt.x, dist: bestDist, pt: bestPt };
        }
      }
      if (!best) { this._onLeave(); return; }

      const text = this.opts.hoverText ? this.opts.hoverText(best.pt) : null;
      this.hover = { x: best.pt.x, points, text };
      this.draw();
    }

    _onLeave() {
      if (!this.hover) return;
      this.hover = null;
      this.draw();
    }
  }

  root.Chart = Chart;
})(typeof globalThis !== 'undefined' ? globalThis : this);
