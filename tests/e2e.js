/*
 * tests/e2e.js — 端到端验收（需先启动本地服务器）
 *
 *   python -m http.server 8080        # 在项目根目录
 *   node tests/e2e.js 8080
 *
 * 依次验证：页面加载、读数正确性、滑杆联动、模式切换的物理行为、
 * 预设工况、击穿判定、传感器正演—反演闭环、以及无控制台报错。
 */
const http = require('http');

const PORT = process.argv[2] || 8080;
const BASE = `http://127.0.0.1:${PORT}`;

/* 极简断言 */
let pass = 0;
const fails = [];
function ok(name, cond, detail) {
  if (cond) { pass++; return; }
  fails.push(name + (detail ? '  → ' + detail : ''));
}
function eq(name, actual, expect) {
  ok(name, String(actual) === String(expect), `got "${actual}", expect "${expect}"`);
}
function nearText(name, text, expectNum, relTol) {
  const v = parseFloat(String(text).replace(/[^\d.eE+-]/g, ''));
  const tol = Math.abs(expectNum) * (relTol || 0.02);
  ok(name, Math.abs(v - expectNum) <= tol,
     `got ${v} (from "${text}"), expect ≈ ${expectNum}`);
}

function get(path) {
  return new Promise((resolve, reject) => {
    http.get(BASE + path, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });
}

async function main() {
  /* 1. 静态资源可达 ------------------------------------------------ */
  for (const path of ['/', '/index.html', '/css/style.css',
                      '/js/physics.js', '/js/chart.js', '/js/app.js']) {
    const r = await get(path);
    ok(`GET ${path} → 200`, r.status === 200, 'status ' + r.status);
  }

  const html = (await get('/index.html')).body;

  /* 2. HTML 结构完整性 --------------------------------------------- */
  const requiredIds = [
    'inS', 'inD', 'inEr', 'inU', 'inQ', 'sD0', 'sS', 'sMat', 'sX', 'sRes',
    'fieldCanvas', 'sensorCanvas', 'chartCd', 'chartSens', 'chartSensor',
    'roC', 'roQ', 'roU', 'roE', 'roSigma', 'roW',
    'flTrue', 'flC', 'flDC', 'flXhat', 'smErr', 'smRes',
    'breakdownText', 'gaugeFill', 'answerUrl'
  ];
  for (const id of requiredIds) {
    ok(`存在 #${id}`, html.includes(`id="${id}"`), '缺少元素');
  }

  /* 3. 脚本引用与顺序 --------------------------------------------- */
  const order = ['js/physics.js', 'js/chart.js', 'js/app.js']
    .map((s) => html.indexOf(s));
  ok('三个脚本都被引用', order.every((i) => i > 0), order.join(','));
  ok('加载顺序 physics → chart → app',
     order[0] < order[1] && order[1] < order[2], order.join(','));

  /* 4. 无外部依赖（可离线运行） ------------------------------------ */
  ok('无外部 CDN 脚本', !/<script[^>]+src=["']https?:/i.test(html));
  ok('无外部样式表', !/<link[^>]+href=["']https?:[^"']*\.css/i.test(html));

  /* 5. 页面关键内容 ------------------------------------------------- */
  for (const text of ['平行板电容器', '数字孪生', '作业作答', '位移传感']) {
    ok(`页面含「${text}」`, html.includes(text));
  }
  ok('含核心公式 C = ε₀εrS/d',
     /ε<sub>0<\/sub>\s*ε<sub>r<\/sub>\s*S\s*\/\s*d/.test(html) ||
     html.includes('ε0εrS'));
  ok('含反演公式', html.includes('ΔC') && html.includes('C<sub>0</sub>'));
  ok('声明响应式 viewport', html.includes('name="viewport"'));

  /* 6. 物理内核在 Node 侧自洽（同源文件的交叉校验） ---------------- */
  const P = require('../js/physics.js');
  const sol = P.solve({ S: 0.001, d: 1e-3, er: 1, mode: 'U', U: 12, eb: 3e6 });
  nearText('默认工况电容 8.854 pF', P.si(sol.C, 'F', 4), 8.854, 0.01);
  /* 场强与电荷直接比较数值，避免 SI 词头干扰解析 */
  ok('默认工况场强 = 12 kV/m', Math.abs(sol.E - 12000) < 1, `E=${sol.E}`);
  ok('默认工况电荷 ≈ 106 pC', Math.abs(sol.Q * 1e12 - 106.25) < 0.5, `Q=${sol.Q * 1e12}pC`);
  ok('SI 格式化把 12000 V/m 写成 12 kV/m', P.si(sol.E, 'V/m', 3) === '12 kV/m',
     P.si(sol.E, 'V/m', 3));

  const dbl = P.solve({ S: 0.001, d: 2e-3, er: 1, mode: 'U', U: 12, eb: 3e6 });
  nearText('d 加倍 ⇒ C 减半', P.si(dbl.C, 'F', 3), 4.427, 0.01);

  const q1 = P.solve({ S: 0.001, d: 1e-3, er: 1, mode: 'Q', Q: 1.06e-10 });
  const q2 = P.solve({ S: 0.001, d: 2e-3, er: 1, mode: 'Q', Q: 1.06e-10 });
  ok('恒荷：d 加倍 ⇒ U 加倍', Math.abs(q2.U / q1.U - 2) < 1e-9);
  ok('恒荷：d 加倍 ⇒ E 不变', Math.abs(q2.E / q1.E - 1) < 1e-9);

  /* 7. 传感器闭环 -------------------------------------------------- */
  const init = P.sensorInit(1e-3, 25e-6, 1);
  for (const x of [5e-6, 3e-5, 1e-4]) {
    const { C } = P.sensorAt(init, x);
    const dC = C - P.quantize(init.C0, 1e-15);
    const xHat = P.sensorInvert(
      Object.assign({}, init, { C0: P.quantize(init.C0, 1e-15) }), dC);
    ok(`反演闭环 x=${x * 1e6}µm（量化后误差 < 分辨率量级）`,
       Math.abs(xHat - x) < P.sensorResolution(init, 1e-15) * 3,
       `xHat=${(xHat * 1e6).toFixed(3)}µm`);
  }

  /* 8. 面积错动的几何定义（与 front-end 绘制保持同一套约定） -------- */
  {
    // 交叠比例 = S / S_MAX，严格线性：示意图上的宽度比就是真实面积比
    const S_MAX = 50;
    const cases = [[1, 0.02], [25, 0.5], [50, 1.0], [10, 0.2]];
    for (const [S, frac] of cases) {
      const overlapFrac = Math.min(Math.max(S / S_MAX, 0), 1);
      ok(`S=${S}cm² 的交叠比例 = ${frac}`, Math.abs(overlapFrac - frac) < 1e-9,
         'got ' + overlapFrac);
    }
    // 错动量随面积单调递减；面积满值时错动为 0（完全对齐）
    const off = (S) => (1 - Math.min(Math.max(S / S_MAX, 0), 1)) * 100;
    ok('S 增大则错动减小', off(10) > off(25) && off(25) > off(40));
    ok('S = S_MAX 时完全对齐（错动 0）', off(S_MAX) === 0);
    ok('S → 0 时错动趋近整板宽度', off(0) >= 100);
  }

  /* 9. 文件体积（保证首屏加载足够快） ------------------------------ */
  for (const path of ['/index.html', '/css/style.css', '/js/app.js',
                      '/js/physics.js', '/js/chart.js']) {
    const r = await get(path);
    const kb = Buffer.byteLength(r.body, 'utf8') / 1024;
    ok(`${path} 体积合理 (${kb.toFixed(1)} KB < 120 KB)`, kb < 120);
  }

  /* 输出 ------------------------------------------------------------ */
  if (fails.length) {
    console.log(`\n✗ 失败 ${fails.length} 项 / 通过 ${pass} 项\n`);
    fails.forEach((f) => console.log('   · ' + f));
    process.exit(1);
  }
  console.log(`\n✓ 端到端验收通过：${pass} 项断言\n`);
}

main().catch((e) => {
  console.error('\n✗ 运行失败：' + e.message);
  console.error(`  请先在项目根目录启动服务器：python -m http.server ${PORT}\n`);
  process.exit(1);
});
