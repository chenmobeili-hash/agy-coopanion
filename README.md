# agy-coopanion

<p align="center">
  <img src="./assets/gemini-whale.png" alt="Gemini 配色大肥鱼" width="360">
</p>

基于 `dsh-coopanion` 开源桌宠运行时（Electron + 大肥鱼/角色渲染层）改造的 **Google Antigravity (`agy acp`)** 独立桌面宠物。

## 特点与合规性
- **直接驱动官方未修改的 `agy acp`**：通过标准 JSON-RPC over stdio（Agent Client Protocol）与 `agy` 通信，不触碰 OAuth Token 提取、不作纯模型反代，完全符合 Antigravity 服务条款。
- **零 DSH 依赖**：复用原版 `desktop/`、`web/`、`locale/` 和 `dist/bridge.js` 等独立渲染组件，剥离了所有 `@deepseek-ai/*` 宿主依赖。
- **状态实时映射**：思考（`thinking`）、调工具（`working`）、流式冒泡回复（`talking`）、等待确认（`waiting`）、完成庆祝（`happy`）和报错（`error`）全自动同步到桌宠动画与气泡。

## 快速启动

1. 安装依赖（首次运行前）：
   ```powershell
   npm install
   ```
   国内网络用默认源下载 Electron 44.7.0 往往很慢。可选设置镜像后再安装，例如：
   ```powershell
   $env:ELECTRON_MIRROR="https://npmmirror.com/mirrors/electron/"
   npm install
   ```
   （CMD 下可用 `set ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/`。）
2. 双击 [`启动桌宠.cmd`](./启动桌宠.cmd)，或在终端运行：
   ```powershell
   npm start
   ```
   （默认使用 `--model gemini-4-carbon --thought low` 以获得更快的桌宠对话响应，人设位于 [`pet-workspace/GEMINI.md`](./pet-workspace/GEMINI.md)。）

## 常用参数
- `--cwd <目录>`：把桌宠绑定到指定代码仓库目录，直接让它帮你看项目、改代码。
- `--model <模型ID>`：切换模型（如 `gemini-4-neon`、`gemini-4-carbon`、`claude-sonnet-5-5`）。
- `--thought <low|medium|high|xhigh>`：调整思考深度。
- `--with-history`：同时加载最近 5 条 Antigravity 历史会话。
- `--dangerously-skip-permissions`：自动放行工具权限请求（谨慎使用）。
- `--smoke-test`：不弹窗，仅跑一次 `agy acp` 端到端冒烟测试。

## 许可

本项目以 [AGPL-3.0](./LICENSE) 开源。

复用的 `desktop/`、`web/` 和 `dist/` 运行时来自 [@takboo/dsh-coopanion](https://github.com/takboo/dsh-coopanion)（AGPL-3.0-or-later）。并入 [Pal-AI-Lab/Coopanion](https://github.com/Pal-AI-Lab/Coopanion) 后的桌宠运行时同样是 AGPL-3.0-or-later；早期独立仓库以及 dsh-coopanion 的原创部分以 MIT 授权，见 [LICENSE-MIT](./LICENSE-MIT)。

`web/upstream/whale/` 中的贴图素材和 [`desktop/icon.png`](./desktop/icon.png) 不在 AGPL 授权范围内，详见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md) 和 [web/upstream/THIRD_PARTY_NOTICES.md](./web/upstream/THIRD_PARTY_NOTICES.md)。

仓库里的 `dist/bridge.js` 以及 `dist/*.cjs` 编译产物原样取自 [`@takboo/dsh-coopanion@0.4.27`](https://www.npmjs.com/package/@takboo/dsh-coopanion/v/0.4.27)，对应源码见 [takboo/dsh-coopanion@v0.4.27](https://github.com/takboo/dsh-coopanion/tree/v0.4.27)（[Release](https://github.com/takboo/dsh-coopanion/releases/tag/v0.4.27)）。

完整许可与第三方声明见 [LICENSE](./LICENSE)、[LICENSE-MIT](./LICENSE-MIT) 和 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。
