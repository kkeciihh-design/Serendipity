# Serendipity

本机运行的 AI 旅行规划工具。输入一段旅行需求后，应用会整理需求、生成可编辑的每日行程，并管理计划版本、预算、地图、交通票据、住宿、清单、执行进度和导出文件。

## 环境要求

- Node.js 24+
- npm 10+
- Windows、macOS 或 Linux
- 可选：Microsoft Edge 或 Chromium，用于浏览器端长图/PDF 渲染

## 安装与启动

```bash
npm ci
npm run dev
```

打开 <http://127.0.0.1:3000>。

生产模式：

```bash
npm run build
npm run start -- -p 3003
```

`dev` 和 `start` 会先执行数据库迁移，再启动 Next.js。默认只监听 `127.0.0.1`，不对外网开放。

Windows 日常使用可双击“启动旅行助手”。启动器会先验证新版，再切换服务；更新失败时继续使用原版。每次启动成功后会自动清理项目中的旧 Next 构建，保留当前版本、最近两个可回退版本和最近一次失败构建。运行中的版本、带锁的开发目录及当前类型检查引用的目录会保留，旅行数据库与备份不参与清理。“运行状态”会显示最近清理的目录数和回收空间。

本机正式启动使用项目根目录的 `.env.production.local`，其中已固定 `SERENDIPITY_PLAN_ENGINE=staged`。直接双击 `Serendipity 日常使用/启动旅行助手.lnk` 即可，无需手动设置环境变量。配置范本为 `.env.example`；本地 `.env.production.local` 不提交到 Git。以后需要回退规划引擎时，由维护者将该值改为 `legacy`，先停止应用，再从同一快捷方式启动；无需改动旅行数据库。恢复代码版本时也应核对这个本地配置。

`output/`、`Serendipity 日常使用/AAA/` 和 `ui-audit-shots*/` 中的验收材料只保留在本机，不进入 Git；确认无需保留报告后可以删除这些报告目录。

## 数据目录

默认数据目录：

- Windows：`%LOCALAPPDATA%\Serendipity`
- 其他系统：建议显式设置 `SERENDIPITY_DATA_DIR`

自定义数据目录：

```powershell
$env:SERENDIPITY_DATA_DIR = "D:\SerendipityData"
npm run dev
```

```bash
SERENDIPITY_DATA_DIR=/path/to/serendipity-data npm run dev
```

数据库位于 `<数据目录>/data/serendipity.db`。首次启动会自动创建数据库并执行 Prisma 迁移；设置密码和 AI 密钥后，密钥材料保存在 `<数据目录>/security.key`。

## 首次配置

1. 打开 <http://127.0.0.1:3000/settings>。
2. 设置本机访问密码。
3. 配置 AI 服务：Provider、Base URL、模型名称和 API Key，并执行连接测试。
4. 根据需要配置地图、天气、搜索来源。
5. 回到首页创建旅行，或在设置页的“数据管理”中恢复备份。

API Key 只保存在本机数据库，并使用本机 `security.key` 加密；不会写入仓库。

## 备份与导出

- 设置页“数据管理”支持 JSON 旅行备份与恢复。
- 行程详情页支持文字、Markdown、手机一页版 HTML、长图和 PDF 导出。
- 导出文件和备份默认保存在本机数据目录或浏览器下载目录，不会自动提交到 Git。
- 桌面“一键导出审阅材料”（或 `npm run export:review`）会核对最新构建，按北京时间创建新目录并自动打开“上传给AI（最多10个文件）”。完整导出恰好 10 个附件：1 份说明、按容量自动分配的源码 TXT 和合并排版的总览 JPG。上传源码收录全部 app CSS/TSX、客户端 UI 钩子、视觉展示与导出模板相关 lib 及公开构建配置；保持原文、按完整文件边界均衡分包，每份连同标题和标记严格小于 280000 字节。源码增加时合并总览 JPG，全部画面保留；若无法在十个附件内容纳则明确失败，不截断或静默遗漏。说明中列出每份实际字节数、收录路径和 SHA256。服务层、数据库与代理辅助代码、静态 JSON 仅保留在“补充材料”的完整依赖源码中；每卷不超过 300000 字节的小分卷、独立 PNG、长图阅读分段和本机索引也留在补充材料。`--sources-only` 只导出所需源码份数和说明，不包含截图。API 路由、测试和运行时数据不在源码导出范围内，旅行截图仍需在分享前核对私人信息。
- 每次完整导出先自动检查页面兼容性。入口按稳定标记和 ARIA 关系定位，自动展开目标所在折叠菜单；样本按实际分栏和日期收集。改版后运行 `npm run test:export-ui` 和 `npm run export:check`，维护约定见 [审阅导出接口](docs/review-export-contract.md)。后者默认检查并可能构建、重启桌面版本；可用 `-- --url http://127.0.0.1:PORT` 检查隔离实例。
- AI 只读到附件前半卷时，使用“补充材料/分批审阅”：默认每卷不超过 80000 字节、每批 1～2 卷，附同版源码指纹、文件/分片/行号/字节范围读取清单及卷尾边界标记。每批开新会话，保存实际读取回执后再汇总；不能用旧版内容补读。小分卷不保证模型完整读取，仍截断可一次只传一卷，或执行 `npm run export:review -- --sources-only --reading-limit 40000` 生成更小批次。导出器只验证材料完整性，不替 AI 确认已读。

## 开发验证

```bash
npm test
npm run typecheck
npm run lint
npm run test:e2e
```

端到端测试默认使用本机 Microsoft Edge。若改用 Chromium，先执行 `npx playwright install chromium`，再通过 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指定浏览器可执行文件。

## 仓库约定

- `.env`、`security.key`、数据库、备份、测试输出和本地数据目录均已加入 `.gitignore`。
- `public/**/ATTRIBUTION.md` 是图片和地点资料的许可署名，发布或再分发时请保留。
- 本项目仅用于本机个人使用；远程部署、多用户和公网访问不在当前支持范围内。
