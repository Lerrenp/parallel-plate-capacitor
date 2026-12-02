# 平行板电容器 · 数字孪生实验平台

一个可直接托管到 GitHub Pages 的纯静态交互页面：拖动滑杆，电场、电荷、电容、储能实时重算。

## 页面内容

| 区块 | 说明 |
| --- | --- |
| 作业原题 | 题面 + 两无限大带电平面的场强叠加推导 |
| 01 数字孪生实验台 | 参数控制台（S / d / εr / 恒压·恒荷双模式）+ 实时电场剖面 + 六项读数 + 击穿安全仪表 || 02 关系曲线 | C–d 双对数曲线、灵敏度 \|dC/dd\|–d 曲线，鼠标悬停读数 |
| 03 位移传感 | 微创手术机器人电容式位移传感器：真实位移 → 测量电容 → ΔC → 反演位移 |
| 04 作业作答 | 三问逐条作答，附核心公式清单 |

## 核心物理

```
C = ε₀ εr S / d            电容（唯一的核心公式）
Q = C U                    恒压模式由 C 求 Q；恒荷模式由 C 求 U
E = U/d = σ/(ε₀εr)         匀强场强，两种算法在代码中互校
σ = Q/S                    面电荷密度
W = ½CU²,  u = ½ε₀εrE²     储能与能量密度（满足 W = u·S·d）
E_单面 = σ/(2ε₀εr)         两板之间同向叠加 ⇒ E = σ/(ε₀εr)
```

## 面积的错动模型

真实系统改变正对面积，靠的是**极板横向滑移**，不是把板拉长。
页面按此建模：

- 两块极板**尺寸固定**，下极板横向平移 `(1 − S/S_MAX) × 板宽`；
- 只有**交叠区**才有场线和电荷符号，未交叠部分用斜纹遮罩表示"不贡献电容"；
- 交叠区宽度与 `S/S_MAX` **严格线性对应**，示意图上的宽度比就是真实面积比；
- 平移带缓动（约 0.28/帧），拖动面积滑杆时看到的是板在滑动，松手后收敛；
- 控制台的占比条从中心对称展开，与画布交叠区同步。

这样 `C ∝ S` 不再是一个抽象的倍数关系，而是"重叠得越多、交叠区越宽、场线越密"的直观结果。

位移传感反演：

```
C(x) = ε₀εrS / (d₀ − x)
x̂    = d₀ · ΔC / (C₀ + ΔC)          精确反演
x    ≈ d₀ · ΔC / C₀                 线性近似，相对误差 ≈ x/d₀
```

## 目录结构

```
capacitor-twin/
├── index.html          页面结构
├── css/style.css       深色实验室主题样式
├── js/physics.js       物理内核（纯函数，可 Node 直接测试）
├── js/chart.js         Canvas 图表模块（对数/线性轴、悬停读数）
├── js/app.js           交互层（滑杆、场图、曲线、传感器）
├── tests/physics.test.js  44 项数值自检
├── tests/e2e.js           62 项端到端验收（需服务器）
├── .github/workflows/pages.yml  GitHub Actions 部署
└── .nojekyll           让 GitHub Pages 跳过 Jekyll 处理
```

## 本地运行

直接用浏览器打开 `index.html` 即可（无需构建、无外部依赖）。  
若想用本地服务器：

```bash
python -m http.server 8000
# 然后访问 http://127.0.0.1:8000
```

## 运行测试

```bash
# 物理内核数值自检（44 项断言，无需服务器）
node tests/physics.test.js

# 端到端验收（62 项断言，需先启动服务器）
python -m http.server 8080
node tests/e2e.js 8080
```

`physics.test.js` 覆盖：电容公式、介电常数缩放、恒压/恒荷两种模式下 d 变化对 C/Q/U/E 的影响、
E 两种算法自洽、能量密度自洽、解析导数与数值导数一致、击穿判定、
传感正演与反演互逆、线性近似误差量级、电容单调性、分辨率换算、SI 格式化。

`e2e.js` 覆盖：静态资源可达、页面元素完整、脚本加载顺序、无外部依赖（可离线）、
关键文案与公式存在、物理内核数值交叉校验、传感器闭环、文件体积。

## 部署到 GitHub Pages

### 方式一：直接上传（最简单）

1. 新建一个 GitHub 仓库。
2. 把本目录下**所有文件**（含 `.nojekyll`）推送到仓库根目录。
3. 仓库 → Settings → Pages → Source 选 `Deploy from a branch`
   → Branch 选 `main`，目录选 `/ (root)` → Save。
4. 等 1–2 分钟，访问 `https://<用户名>.github.io/<仓库名>/`。

页面会自动把当前网址填进"作业作答 (1)"的"网址"一栏。

### 方式二：GitHub Actions

仓库中添加 `.github/workflows/pages.yml`：

```yaml
name: Deploy to GitHub Pages
on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: pages
  cancel-in-progress: true

jobs:
  deploy:
    environment:
      name: github-pages
      url: ${{ steps.deployment.outputs.page_url }}
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - name: Run physics tests
        run: node tests/physics.test.js
      - uses: actions/configure-pages@v5
      - uses: actions/upload-pages-artifact@v3
        with:
          path: .
      - id: deployment
        uses: actions/deploy-pages@v4
```

然后在 Settings → Pages → Source 选 `GitHub Actions`。

## 实现说明

- **零依赖**：不使用任何框架、CDN 或外部字体，离线可用，加载即渲染。
- **单一事实源**：所有读数都来自 `CapPhysics.solve()`，界面只负责显示，不存在"某个数字是硬编码"的情况。
- **物理正确性可验证**：`tests/physics.test.js` 用独立手算值、解析导数、量纲自洽关系交叉校验。
- **零点标定**：传感器模块先量化零位读数作为 ΔC 基准，符合真实 ADC 的工作方式，位移为 0 时 ΔC 恰为 0。
- **击穿判定**：每种介质带真实击穿场强，仪表显示当前场强占击穿场强的比例。
- **无障碍**：滑杆有 `label`/`aria-describedby`，模式切换用 `role="radio"`，尊重 `prefers-reduced-motion`。

## 模型假设

- 理想无限大平行板，忽略边缘效应（这是推导 E = σ/(ε₀εr) 的前提）。
- 介质均匀充满极板之间，无漏电、无边缘场。
- 传感示意图中的极板为平行平板结构，实际 MEMS 传感器多为梳齿或差动结构，
  但**位移—电容关系与反演公式同源**，教学目的相同。
