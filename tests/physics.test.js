/*
 * tests/physics.test.js — 物理内核的数值自检
 * 运行：node tests/physics.test.js
 * 断言全部通过时退出码为 0。
 */
const P = require('../js/physics.js');

let pass = 0;
const fails = [];

function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail ? '  → ' + detail : ''));
}

function near(name, actual, expect, relTol, absTol) {
  const tol = absTol != null ? absTol : Math.abs(expect) * (relTol || 1e-9);
  ok(name, Math.abs(actual - expect) <= tol,
     `got ${actual}, expect ${expect} ± ${tol}`);
}

/* 1. 基本公式 C = ε₀S/d ------------------------------------------------ */
{
  const S = 0.01, d = 1e-3, er = 1;
  const C = P.capacitance(S, d, er);
  // 手算：8.8541878128e-12 * 0.01 / 1e-3 = 8.8541878128e-11
  near('空气平板 1 cm² / 1 mm 的电容', C, 8.8541878128e-11, 1e-12);
  ok('电容单位为法拉量级合理', C > 1e-12 && C < 1e-9);
}

/* 2. 介电常数线性缩放 ------------------------------------------------ */
{
  const a = P.capacitance(0.02, 2e-3, 1);
  const b = P.capacitance(0.02, 2e-3, 4.4);
  near('εr 使电容按比例放大', b / a, 4.4, 1e-12);
}

/* 3. 恒压模式下 d 加倍 ⇒ C 减半、Q 减半、E 减半 ---------------------- */
{
  const base = { S: 0.01, er: 1, mode: 'U', U: 10 };
  const r1 = P.solve({ ...base, d: 1e-3 });
  const r2 = P.solve({ ...base, d: 2e-3 });
  near('U 恒定：d×2 ⇒ C×0.5', r2.C / r1.C, 0.5, 1e-12);
  near('U 恒定：d×2 ⇒ Q×0.5', r2.Q / r1.Q, 0.5, 1e-12);
  near('U 恒定：d×2 ⇒ E×0.5', r2.E / r1.E, 0.5, 1e-12);
  near('U 恒定：电压保持 10 V', r2.U, 10, 0, 1e-12);
}

/* 4. 恒电荷模式下 d 加倍 ⇒ U 加倍、E 不变 ---------------------------- */
{
  const base = { S: 0.01, er: 1, mode: 'Q', Q: 1e-10 };
  const r1 = P.solve({ ...base, d: 1e-3 });
  const r2 = P.solve({ ...base, d: 2e-3 });
  near('Q 恒定：d×2 ⇒ C×0.5', r2.C / r1.C, 0.5, 1e-12);
  near('Q 恒定：d×2 ⇒ U×2', r2.U / r1.U, 2, 1e-12);
  near('Q 恒定：d×2 ⇒ E 不变', r2.E / r1.E, 1, 1e-12);
  near('Q 恒定：电荷保持', r2.Q, 1e-10, 1e-12);
}

/* 5. 两条场强算法必须自洽 -------------------------------------------- */
{
  for (const er of [1, 2.1, 4.4, 100]) {
    const r = P.solve({ S: 0.02, d: 0.8e-3, er, mode: 'U', U: 12 });
    near(`E=U/d 与 E=σ/(ε₀εr) 自洽 (εr=${er})`, r.EfromSigma / r.E, 1, 1e-9);
  }
}

/* 6. 储能与能量密度自洽 W = u·S·d ------------------------------------ */
{
  const r = P.solve({ S: 0.015, d: 1.2e-3, er: 3.2, mode: 'U', U: 24 });
  near('W = u·(S·d)', r.energyDensity * r.S * r.d / r.W, 1, 1e-9);
  near('W = ½CU²', r.W, 0.5 * r.C * r.U * r.U, 1e-12);
}

/* 7. 灵敏度 dC/dd 与解析导数一致 ------------------------------------- */
{
  const S = 0.01, er = 4.4, d = 1.5e-3;
  const h = d * 1e-6;
  const num = (P.capacitance(S, d + h, er) - P.capacitance(S, d - h, er)) / (2 * h);
  const r = P.solve({ S, d, er, mode: 'U', U: 5 });
  near('dC/dd 解析导数', r.dCdd, num, 1e-6);
  ok('dC/dd 为负（间距增大电容减小）', r.dCdd < 0);
  near('相对灵敏度 = 1/d', r.relSens, 1 / d, 1e-12);
}

/* 8. 击穿判定 -------------------------------------------------------- */
{
  const safe = P.solve({ S: 0.01, d: 1e-3, er: 1, mode: 'U', U: 1000, eb: 3e6 });
  const bad  = P.solve({ S: 0.01, d: 1e-3, er: 1, mode: 'U', U: 5000, eb: 3e6 });
  ok('1 kV/mm 未击穿空气', safe.breakdown === false);
  ok('5 kV/mm 击穿空气', bad.breakdown === true);
}

/* 9. 位移传感：正演与精确反演互为逆运算 ------------------------------ */
{
  const init = P.sensorInit(1e-3, 0.01, 1);
  for (const x of [1e-6, 5e-6, 2e-5, 1e-4, 3e-4]) {
    const { dC } = P.sensorAt(init, x);
    near(`反演 x=${x} m`, P.sensorInvert(init, dC), x, 1e-9, Math.abs(x) * 1e-9 + 1e-15);
  }
}

/* 10. 线性近似的相对误差 ≈ x/d₀ -------------------------------------- */
{
  const init = P.sensorInit(1e-3, 0.01, 1);
  const x = 1e-5; // x/d₀ = 1 %
  const { dC } = P.sensorAt(init, x);
  const lin = P.sensorInvertLinear(init, dC);
  const relErr = Math.abs(lin - x) / x;
  near('线性近似误差约等于 x/d₀', relErr, x / init.d0, 0.2);
  ok('线性近似偏大（分母少算了 d₀-x）', lin > x);
}

/* 11. 电容随位移单调增 ----------------------------------------------- */
{
  const init = P.sensorInit(2e-3, 0.005, 2.1);
  let prev = -Infinity, mono = true;
  for (let i = 0; i <= 100; i++) {
    const { C } = P.sensorAt(init, (i / 100) * 1.5e-3);
    if (C < prev) mono = false;
    prev = C;
  }
  ok('C(x) 单调递增', mono);
}

/* 12. 分辨率换算 ----------------------------------------------------- */
{
  const init = P.sensorInit(1e-3, 0.01, 1);
  // Δx = resC·d²/(ε₀εrS)
  const resC = 1e-15; // 1 fF
  const dx = P.sensorResolution(init, resC);
  near('1 fF 对应的位移分辨率', dx, (1e-15 * 1e-6) / (P.EPS0 * 1 * 0.01), 1e-9);
  ok('分辨率在亚微米量级', dx > 1e-9 && dx < 1e-5);
}

/* 13. 量化函数 ------------------------------------------------------- */
{
  ok('量化到 0.5 台阶', P.quantize(1.24, 0.5) === 1.0);
  ok('量化到 0.5 台阶（进位）', P.quantize(1.26, 0.5) === 1.5);
  ok('台阶为 0 时原样返回', P.quantize(3.14159, 0) === 3.14159);
}

/* 14. SI 格式化 ------------------------------------------------------ */
{
  ok('88.5 pF', P.si(8.85e-11, 'F') === '88.5 pF', P.si(8.85e-11, 'F'));
  ok('4.4 nF', P.si(4.4e-9, 'F') === '4.4 nF', P.si(4.4e-9, 'F'));
  ok('0 值', P.si(0, 'F') === '0 F');
  ok('毫米长度', P.length(1.5e-3) === '1.5 mm', P.length(1.5e-3));
  ok('微米长度', P.length(2.5e-6) === '2.5 µm', P.length(2.5e-6));
  ok('浮点噪声被裁掉', P.trim(0.30000000000000004, 3) === '0.3');
}

/* 15. 材料表完整性 --------------------------------------------------- */
{
  ok('材料数量 ≥ 6', P.MATERIALS.length >= 6);
  ok('材料字段齐全', P.MATERIALS.every(m =>
    m.key && m.name && m.er > 0 && m.strength > 0 && /^#[0-9a-f]{6}$/i.test(m.color)));
  ok('含空气与陶瓷两端', P.MATERIALS.some(m => m.key === 'air') &&
     P.MATERIALS.some(m => m.key === 'ceramic'));
}

/* 输出 ---------------------------------------------------------------- */
if (fails.length) {
  console.log(`\n✗ 失败 ${fails.length} 项 / 通过 ${pass} 项\n`);
  fails.forEach(f => console.log('   · ' + f));
  process.exit(1);
} else {
  console.log(`\n✓ 全部通过：${pass} 项断言\n`);
}
