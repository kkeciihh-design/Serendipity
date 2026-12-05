# 审阅导出与页面的稳定接口

页面可以更换 CSS、文案、包装层、日期数量和分栏顺序。以下标记代表功能身份，不属于样式，改版时应保留或转移到相同功能的新元素。

| 标记 | 所属元素与要求 |
| --- | --- |
| `data-review="open-saved-trips"` / `saved-trips-dialog` | 首页已存旅程按钮与原生右侧 dialog；按钮的 aria-expanded/aria-controls 指向抽屉，Esc、关闭按钮和遮罩关闭后焦点回到入口；列表加载期间保留 data-review-loading |
| `data-review="sample-scroll"` / `sample-planning-footer` | 示范弹窗中间滚动区与独立、不收缩的底部操作栏；滚动到末尾后 sample-trip-details 最后说明须完整位于操作栏上方 |
| `data-review="refinement-dock"` | 正式行程底部 AI 微调岛；保留原有接口、输入与快捷操作；展开按钮用 aria-controls 指向快捷区；全文导出将它恢复为正常文档流并清除定位变换，首屏截图保留悬浮态 |
| `data-review="refinement-confirmation"` | 微调岛内的室内替换待确认区，失焦不关闭；逐项 checkbox 默认不勾选，全部勾选后才能确认应用；取消调用 cancel。独立滚动和按钮区域须适配 1440px / 390px |
| `data-review="open-studio"` | 首页打开造景弹窗的唯一可点击控件 |
| `data-review="studio-dialog"` | 造景弹窗，保留原生 dialog 语义 |
| `data-review="open-sample"` | 每条轻量示范旅程文字链的打开控件；导出选择第一条 |
| `data-testid="sample-trip-dialog"` / `sample-trip-details` | 样本弹窗及合并静态内容的容器 |
| `data-review="sample-sections"` / `sample-days` | 样本内容和日期的 tablist；所有 tab 用 aria-controls 指向真实 panel，用 aria-selected 表示选中状态 |
| `data-review="sample-day-footer"` | 日期导航页脚，静态展开时隐藏，真实首屏保留 |
| `data-review="plan-days"` | 旅行日期按钮容器，按钮用 aria-pressed 标记当前日期 |
| `data-review="plan-day-content"` | 当前日期的正文容器，不包含伴随地图；允许外部任意增加包装层 |
| `plan-tab-{view}` / `plan-panel-{view}` | 计划视图 tab/panel 的稳定 ID，保留 aria-controls；强校验只切换 budget、map、checklist，其他计划视图不属于强校验范围 |
| `data-review="preparation-advisories"` | 行前准备顶部的天气与关键行动轻卡片；无提醒也保留简洁空态，随 checklist 视图一起收录 |
| `panel-{view}` | 设置页稳定 panel ID，保留对应 hash 导航；view 为 ai-service、sources、gallery、data-management、runtime-logs |
| `tab-runtime-logs` / `panel-runtime-logs` / `data-review="runtime-logs"` | 运行日志独立只读标签页，保留 aria-controls/aria-labelledby；加载期间保留 data-review-loading，明确空态或错误态后移除；审阅只打开标签并等待，不搜索、不刷新、不触发模型请求 |
| `data-review-loading` | 尚在加载、不能作为完整内容截图的占位元素；包括旅行详情的骨架与地图设置读取提示（均保留 role="status"）；完成或进入明确错误态后移除 |
| `data-review="mobile-export-options"` / `mobile-export-date` / `mobile-export-privacy` / `mobile-export-generate` | 手机 HTML 导出设置区、日期 select、唯一的“隐藏住址与座位号”checkbox（默认 checked=true）与生成入口；审阅等待资料读取完成，检查唯一性、可见性和可用性，只读当前日期与隐私勾选状态，不切换选项、不生成或登记文件 |
| `data-review="open-attraction-candidates"` / `open-restaurant-candidates` | 时间轴每项景点/餐饮的详情入口；审阅按日期寻找并打开首个对应入口 |
| `data-review="attraction-candidates-dialog"` / `restaurant-candidates-dialog` | 对应原生详情 dialog，保留语义与关闭行为 |
| `data-review="candidate-search-form"` | 两类详情中的来源候选搜索表单；仅用户提交时搜索，审阅只检查表单可见且不提交外网查询 |
| `data-testid="home-gallery"` / `hero-landscape` / `compact-trip-header`、`trips-title` ID | 既有首页、预览、旅行标题的身份标记，导出依赖它们判断页面就绪 |

控件放进折叠菜单时，使用原生 details/summary，或以 button 的 aria-expanded 与 aria-controls 明确声明展开关系。导出器只展开目标控件的祖先区域，不点击无关按钮，不 force-click，不调用业务事件处理函数。任意 CSS 隐藏、没有声明关系的自定义菜单、全新路由或删除功能仍需同步适配。

全长截图只将功能性固定控件移入文档流。带 `aria-hidden="true"` 且 `pointer-events:none` 的固定装饰背景保持脱离文档流，导出时改为贴合容器的绝对定位，避免首页出现空白占位或横向溢出；原态截图保留其固定定位。此规则不新增强校验入口。

每次完整导出自动先检查桌面与手机首页造景、精选样本弹窗的全部分栏和日期、旅行详情的全部日期与景点／餐厅详情入口、预算／地图／出发前清单视图、设置面板及基础路由。手机导出选项仍检查资料读取状态与控件可用性。检查失败会列出具体页面与入口，写入本次 `导出报告.json` 的 `uiChecks`，并以非零状态结束，不标记为完整材料。

第 5 批精简后，预算不再包含独立的 `budget-adoption` / `budget-check` 检查更新面板，继续收录总计、`budget-category-bar` 分类柱图与 `budget-cost-list` 可编辑明细。天气与关键行动提示并入行前准备；不要求独立天气折叠说明或下雨备选面板。

第 6 批精简后，四个导出页设置只保留日期、“隐藏住址与座位号”开关和生成按钮。手机离线地图固定默认包含，不再提供或检查地图复选框；手机导出设置仍是强校验入口，使用以上日期与隐私标记。

维护验证：

瓷白改版后的设置页取消照片头图，h1 为「偏好设置」；原四个 panel ID 不变。Step 1B 新增第五项运行日志，沿用设置面板检查，收录桌面全长和手机首屏。计划视图与版本/导出操作在桌面同一行，日期与正文 hook 不变。首页已存旅程抽屉加入总览首屏收录，样本末尾可见性加入原有样本入口检查；不扩展其它业务面板的强校验范围。

1. `npm run test:export-ui`：浏览器夹具模拟改文案、改类名、嵌套折叠、增加分栏、日期栏换位置、缺少/重复/禁用标记。
2. `npm run export:check`：检查最新桌面构建；默认可能构建并重启桌面服务。指定 `-- --url http://127.0.0.1:PORT` 可检查隔离实例，需自行确认它对应最新源码。
3. `npm run export:review`：布局或收录范围变更后验证完整截图、源码和十个附件；检查报告的状态、图片加载、展开数量，并目视检查受影响图片。

第三阶段全量导出新增桌面和手机的室内待确认截图：在截图浏览器内拦截 preview，注入明确标注的演示响应，禁止向服务器发送模型或 apply 请求；不修改旅行数据、不勾选、不提交。正常微调态仍收录在详情首屏。该演示用于视觉覆盖，不作为真实模型或服务验收，也不扩展既有强校验入口范围。

新增页面/功能时同步更新 `scripts/export-for-review.mjs` 的总览清单及 `scripts/export-review-ui.mjs` 的兼容检查，不能把“原有入口通过”当作新增页面已被收录。若改变以上接口，应在同一修改中更新导出器、文档及验证。

M6新增 `mobile-export-options` 收录在“地图与出行准备”，并检查 1440px 与 390px 的导出日期、隐私开关和生成入口。日期必须有可用的当前选项；隐私开关默认勾选，审阅读取当前勾选状态，已有未勾选状态也保持原样。审阅不改变日期或复选框、不点击生成；固定包含的离线地图、实际文件降级与快照需单独服务测试验收。
