# Serendipity

本机运行的 AI 旅行规划工具。输入一段旅行需求后，应用会整理需求、生成可编辑的每日行程，并管理计划版本、预算、地图、交通票据、住宿、清单、执行进度和导出文件。

当前界面统一使用瓷白视觉；分阶段规划先生成骨架，再逐日生成。行程中的“下雨改室内”等微调若返回待确认候选，会展示逐项说明，所有复选框初始未选，逐项勾选后才能确认应用；可放弃候选，应用后可撤销。合成回放与审阅演示不代表真实模型验收。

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

## 目录结构与日常维护

```text
app/          页面、路由和 API
lib/          领域逻辑、服务与共享组件
prisma/       数据模型与迁移
public/       静态资源
scripts/      构建、导出、测试和工作区维护脚本
tests/        单元、集成、端到端与回放测试
test-data/    保留的 phase16-samples 与本机临时测试数据
docs/         受控审阅契约及本机文档归档
```

预览清理清单并运行工作区清理：

```powershell
npm.cmd run clean -- --dry-run
npm.cmd run clean
npm.cmd run test:clean
```

清理脚本处理项目根目录的 Next.js 构建缓存、`output/`、`test-results/`、`playwright-report/`、`tsconfig.tsbuildinfo`，以及 `test-data/` 中除 `phase16-samples/` 外的直接子项。脚本会逐层检查 Junction 并只移除联接点本身。它不会操作环境文件、正式数据目录或 `Serendipity 日常使用/`。旧审计材料与验收截图应先归档文字报告，再按阶段治理方案清理。

Windows 日常使用可双击“启动旅行助手”。启动器会先验证新版，再切换服务；更新失败时继续使用原版。每次启动成功后会自动清理项目中的旧 Next 构建，保留当前版本、最近两个可回退版本和最近一次失败构建。运行中的版本、带锁的开发目录及当前类型检查引用的目录会保留，旅行数据库与备份不参与清理。“运行状态”会显示最近清理的目录数和回收空间。

本机正式启动使用项目根目录的 `.env.production.local`，其中已固定 `SERENDIPITY_PLAN_ENGINE=staged`。直接双击 `Serendipity 日常使用/启动旅行助手.lnk` 即可，无需手动设置环境变量。配置范本为 `.env.example`；本地 `.env.production.local` 不提交到 Git。以后需要回退规划引擎时，由维护者将该值改为 `legacy`，先停止应用，再从同一快捷方式启动；无需改动旅行数据库。恢复代码版本时也应核对这个本地配置。

`test-data/phase16-samples/` 是票据与 OCR 测试使用的静态样本，必须保留。其余测试运行副本可用 `npm run clean` 清理。审计和阶段验收的历史文字归档留在本机 `docs/archive/`，`output/`、`Serendipity 日常使用/AAA/` 和 `ui-audit-shots*/` 不进入 Git。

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
- 全站导出包含瓷白页面、桌面/手机微调常规态及室内替换待确认态。待确认截图在浏览器内注入明确标注的演示响应，不请求真实模型、不提交计划、不扩展既有强检查范围。超长历史运行日志的全长截图仍受浏览器位图内存限制；清洁夹具导出成功不代表任意日志规模均可导出。
- AI 只读到附件前半卷时，使用“补充材料/分批审阅”：默认每卷不超过 80000 字节、每批 1～2 卷，附同版源码指纹、文件/分片/行号/字节范围读取清单及卷尾边界标记。每批开新会话，保存实际读取回执后再汇总；不能用旧版内容补读。小分卷不保证模型完整读取，仍截断可一次只传一卷，或执行 `npm run export:review -- --sources-only --reading-limit 40000` 生成更小批次。导出器只验证材料完整性，不替 AI 确认已读。

## 开发验证

```bash
npm test
npm run test:clean
npm run typecheck
npm run lint
npm run test:export-ui
node --test scripts/export-review-core.test.mjs
npm run test:e2e
```

| 命令 | 实际行为与隔离约定 |
| --- | --- |
| `npm test` | `run-isolated-tests.mjs` 经受保护的 runner 创建临时数据根，执行单元/集成测试；全量运行成功后还执行审阅源码打包契约测试。筛选时传明确的测试文件路径。 |
| `npm run test:clean` | 在临时目录验证工作区清理脚本的白名单、干跑预览和 Junction 保护。 |
| `npm run typecheck` | `tsc --noEmit`，检查源码类型，不启动服务、不调用模型。 |
| `npm run lint` | `eslint .`；交付要求 0 error、0 warning。 |
| `npm run test:export-ui` | Node 测试运行器启动浏览器夹具，检查稳定标记、折叠关系及缺失/重复/禁用控件；不启动日常桌面服务。 |
| `node --test scripts/export-review-core.test.mjs` | 验证源码收录、分包、十附件布局、指纹与错误处理。 |
| `npm run test:e2e` | 先执行 `next build --webpack`，再运行 Playwright；固定使用 `127.0.0.1:3100` 和 `test-data/e2e`，先清理隔离库，拒绝复用已有服务。 |
| `npm run export:check` | 只做真实页面的核心入口强检查并写报告；默认可构建、重启日常桌面版。传 `-- --url ...` 后只访问指定实例，不构建或切换服务。 |
| `npm run export:review` | 全量收录截图、源码和十附件，先执行相同强检查；布局或收录范围变化后需检查报告并目视核验受影响截图。 |

Windows 可用 `npm.cmd` / `npx.cmd` 避免 PowerShell 执行策略影响。构建和 E2E 应显式选择隔离目录，避免覆盖日常版构建：

```powershell
$env:SERENDIPITY_DATA_DIR = Join-Path $PWD 'test-data/e2e'
$env:SERENDIPITY_BUILD_DIR = '.next-e2e'
$env:SERENDIPITY_PLAN_ENGINE = 'staged'
npm.cmd run test:e2e
```

单独审阅时，先在专用终端启动已构建的隔离实例，再从另一终端检查；审阅库需已准备好一条有效的合成旅行计划：

```powershell
$env:SERENDIPITY_DATA_DIR = Join-Path $PWD 'test-data/review-check'
$env:SERENDIPITY_BUILD_DIR = '.next-review'
$env:SERENDIPITY_PLAN_ENGINE = 'staged'
npm.cmd run build
npm.cmd run start:test -- --port 3103
```

```powershell
npm.cmd run export:check -- --url http://127.0.0.1:3103 --output audit/review-check
npm.cmd run export:review -- --url http://127.0.0.1:3103 --output audit/review
```

Next 构建/启动会自动加载项目环境文件；数据目录隔离不能替代模型凭据隔离。若要求完全不读取本机 `.env.*`，应在仅包含 Git 已跟踪源码的独立副本中验证，并仅注入显式提供的测试配置。没有隔离测试用 `baseUrl` / `model` / `apiKey` 时跳过真模型流程，不读取正式库获取密钥，不把合成记录标为 `live-model`。回放协议见 [staged 录制说明](tests/helpers/staged-recordings.md)。真模型闭环留待正式端上线后由维护者实测；Android/iOS 真机离线 HTML 打开方式仍待核验。

测试结束后，先停止自己启动的隔离服务，再指定 `SERENDIPITY_DATA_DIR` 执行 `node scripts/clean-test-data.mjs`。脚本只清理经路径保护验证的 `test-data` 子目录中的 `data/` 运行数据；它不会清除外层凭据文件，临时目录整体移除仍需单独核对。遇到删除策略拦截即停止，记录路径和体积供手动处理。

端到端测试默认使用本机 Microsoft Edge。若改用 Chromium，先执行 `npx playwright install chromium`，再通过 `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` 指定浏览器可执行文件。

## 仓库约定

- `.env`、`security.key`、数据库、备份、测试输出和本地数据目录均已加入 `.gitignore`。
- `docs/` 的本地文档默认忽略，受控接口文档 `docs/review-export-contract.md` 显式例外；`PROJECT_STATUS.md` 保持本地忽略，不强制添加。
- `Serendipity 日常使用/*.lnk` 属于本机快捷方式，不纳入 Git；移除历史索引跟踪不删除磁盘快捷方式。
- 本地提交与远端推送分开进行；阶段收尾不自动执行 `git push`，桌面切换由用户双击启动快捷方式或明确授权维护者通过桌面控制器执行。
- `public/**/ATTRIBUTION.md` 是图片和地点资料的许可署名，发布或再分发时请保留。
- 本项目仅用于本机个人使用；远程部署、多用户和公网访问不在当前支持范围内。
