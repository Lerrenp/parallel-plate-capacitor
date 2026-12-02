/*
 * physics.js — 平行板电容器数字孪生的物理内核
 * 只做纯计算，不接触 DOM，便于用 Node 做单元测试。
 * 浏览器中挂载为 window.CapPhysics，Node 中通过 module.exports 导出。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.CapPhysics = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /** 真空介电常数 ε₀ (F/m) */
  const EPS0 = 8.8541878128e-12;

  /** 常用介质：相对介电常数 εr 与击穿场强 Eb (V/m) */
  const MATERIALS = [
    { key: 'air',      name: '空气 / 真空', er: 1.0,    strength: 3.0e6,   color: '#7dd3fc' },
    { key: 'ptfe',     name: '聚四氟乙烯',  er: 2.1,    strength: 60e6,    color: '#a78bfa' },
    { key: 'mylar',    name: '聚酯薄膜',    er: 3.2,    strength: 280e6,   color: '#f472b6' },
    { key: 'silicone', name: '硅橡胶',      er: 2.9,    strength: 20e6,    color: '#fbbf24' },
    { key: 'fr4',      name: '环氧 FR-4',   er: 4.4,    strength: 20e6,    color: '#34d399' },
    { key: 'mica',     name: '云母',        er: 5.4,    strength: 100e6,   color: '#22d3ee' },
    { key: 'ceramic',  name: '陶瓷 (X7R)',  er: 100,    strength: 8e6,     color: '#fb923c' }
  ];

  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  /** 平行板电容器的核心公式：C = ε₀·εr·S / d */
  function capacitance(S, d, er) {
    return (EPS0 * er * S) / d;
  }

  /**
   * 求解一个工作点。
   * @param {object} p
   * @param {number} p.S   极板正对面积 (m²)
   * @param {number} p.d   板间距离 (m)
   * @param {number} p.er  相对介电常数
   * @param {'U'|'Q'} p.mode 约束方式：U 恒压（接电源）/ Q 恒电荷（断开电源）
   * @param {number} p.U   电源电压 (V)，mode='U' 时有效
   * @param {number} p.Q   极板电荷量 (C)，mode='Q' 时有效
   * @param {number} [p.eb] 介质击穿场强 (V/m)，仅用于判定
   */
  function solve(p) {
    const S = p.S;
    const d = p.d;
    const er = p.er;
    const C = capacitance(S, d, er);

    let U, Q;
    if (p.mode === 'Q') {
      Q = p.Q;
      U = Q / C;                    // 电荷守恒 ⇒ 改变 d 时电压随之变化
    } else {
      U = p.U;
      Q = C * U;                    // 电压恒定 ⇒ 改变 d 时电荷被电源补充/抽走
    }

    const sigma = Q / S;                 // 面电荷密度 σ = Q/S
    const E = U / d;                     // 场强 = 电压 / 间距
    const EfromSigma = sigma / (EPS0 * er); // 同一场强的另一种算法（用于自检）
    const W = 0.5 * C * U * U;           // 储能 W = ½CU²
    const energyDensity = 0.5 * EPS0 * er * E * E; // 能量密度 u = ½ε₀εrE²

    const dCdd = -C / d;                 // 灵敏度 dC/dd < 0，d 越小越灵敏
    const relSens = 1 / d;               // 相对灵敏度 (1/C)|dC/dd| = 1/d

    const eb = p.eb || 3.0e6;
    const breakdown = E >= eb;

    return {
      S, d, er, C, U, Q, sigma, E, EfromSigma, W, energyDensity,
      dCdd, relSens, eb, breakdown,
      // 便于展示的中间量
      fieldRatio: E / eb,
      plateGapMm: d * 1e3,
      areaCm2: S * 1e4
    };
  }

  /* ------------------------------------------------------------------ *
   *  微创手术机器人的电容式位移传感模型
   *  被测器械带动一块极板平移 x，间隙由 d₀ 变为 d₀ - x：
   *      C(x) = ε₀εrS / (d₀ - x)
   *  测得 ΔC 后反推位移：
   *      x̂ = d₀ · ΔC / (C₀ + ΔC)
   *  小位移线性近似：
   *      x_lin = d₀ · ΔC / C₀ ，相对误差 ≈ x/d₀
   * ------------------------------------------------------------------ */

  function sensorInit(d0, S, er) {
    const C0 = capacitance(S, d0, er);
    return {
      d0, S, er, C0,
      /** 每米位移产生的电容相对变化，d₀ 处：|dC/dx| = C₀/d₀ */
      sensitivityPFperMM: (C0 / d0) * 1e12 * 1e-3
    };
  }

  /** 给定真实位移 x (m)，返回电容与电容变化量 */
  function sensorAt(init, x) {
    const d = Math.max(init.d0 - x, init.d0 * 1e-3);
    const C = capacitance(init.S, d, init.er);
    return { C, dC: C - init.C0, d };
  }

  /** 由测得的 ΔC 反推位移（精确反演） */
  function sensorInvert(init, dC) {
    return (init.d0 * dC) / (init.C0 + dC);
  }

  /** 由 ΔC 用线性近似反推位移 */
  function sensorInvertLinear(init, dC) {
    return (init.d0 * dC) / init.C0;
  }

  /**
   * 给定电容读数分辨率 resC (F)，估算位移分辨率 Δx_min。
   * Δx_min = resC · d² / (ε₀εrS)，在 x=0（间隙最小灵敏度最低）处取值。
   */
  function sensorResolution(init, resC) {
    const dCdx = init.C0 / init.d0; // = ε₀εrS/d₀²
    return resC / dCdx;
  }

  /** 把真实电容读数按分辨率量化，模拟 ADC 的离散台阶 */
  function quantize(value, step) {
    if (!(step > 0)) return value;
    return Math.round(value / step) * step;
  }

  /* ------------------------------------------------------------------ *
   *  数值格式化（面向中文界面，SI 词头）
   * ------------------------------------------------------------------ */

  const SI_PREFIX = [
    { exp: 12, sym: 'T' }, { exp: 9, sym: 'G' }, { exp: 6, sym: 'M' },
    { exp: 3, sym: 'k' }, { exp: 0, sym: '' }, { exp: -3, sym: 'm' },
    { exp: -6, sym: 'µ' }, { exp: -9, sym: 'n' }, { exp: -12, sym: 'p' },
    { exp: -15, sym: 'f' }, { exp: -18, sym: 'a' }
  ];

  /** 有效数字裁剪：避免 0.30000000000000004 之类的浮点噪声 */
  function trim(v, sig) {
    if (!isFinite(v)) return String(v);
    if (v === 0) return '0';
    const s = v.toPrecision(sig || 3);
    return String(parseFloat(s));
  }

  /** 带 SI 词头的格式化，例如 88.5 pF */
  function si(value, unit, sig) {
    if (!isFinite(value)) return '—';
    if (value === 0) return '0 ' + unit;
    const abs = Math.abs(value);
    let pick = SI_PREFIX[SI_PREFIX.length - 1];
    for (let i = 0; i < SI_PREFIX.length; i++) {
      const p = SI_PREFIX[i];
      if (abs >= Math.pow(10, p.exp)) { pick = p; break; }
    }
    const scaled = value / Math.pow(10, pick.exp);
    return trim(scaled, sig || 3) + ' ' + pick.sym + unit;
  }

  /** 固定单位、自动选择倍率（用于 mm / µm 等工程量） */
  function length(meters) {
    const mm = meters * 1e3;
    if (Math.abs(mm) >= 1) return trim(mm, 3) + ' mm';
    const um = meters * 1e6;
    if (Math.abs(um) >= 1) return trim(um, 3) + ' µm';
    return trim(meters * 1e9, 3) + ' nm';
  }

  return {
    EPS0, MATERIALS, clamp,
    capacitance, solve,
    sensorInit, sensorAt, sensorInvert, sensorInvertLinear, sensorResolution, quantize,
    trim, si, length
  };
});
