param(
  [string]$ShortcutDirectory = (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Serendipity 日常使用'),
  [string]$ConfigPath = (Join-Path ([Environment]::GetFolderPath('UserProfile')) 'SerendipityData\runtime\launcher.json')
)
$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
if (-not (Test-Path -LiteralPath $ConfigPath -PathType Leaf)) { throw '桌面应用入口配置不存在，请先安装旅行助手入口。' }
New-Item -ItemType Directory -Path $ShortcutDirectory -Force | Out-Null
$reviewShell = New-Object -ComObject WScript.Shell
$shortcutPath = Join-Path $ShortcutDirectory '一键导出审阅材料.lnk'
$shortcut = $reviewShell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$shortcut.Arguments = '-NoLogo -NoProfile -ExecutionPolicy Bypass -File "' + (Join-Path $projectRoot 'scripts\windows\export-review.ps1') + '" -ConfigPath "' + [IO.Path]::GetFullPath($ConfigPath) + '" -OutputRoot "' + (Join-Path ([IO.Path]::GetFullPath($ShortcutDirectory)) 'AAA') + '"'
$shortcut.WorkingDirectory = $projectRoot
$shortcut.WindowStyle = 1
$shortcut.Description = '一次上传最多 10 个文件：完整源码自动分卷、全站总览与说明；原图和小分卷另存'
$shortcut.IconLocation = (Join-Path $env:SystemRoot 'System32\shell32.dll') + ',46'
$shortcut.Save()
$guide = @"
Serendipity 一键导出审阅材料

1. 保存项目里尚未保存的源码编辑。
2. 双击“一键导出审阅材料”，等待进度窗口完成；无需先手动打开旅行助手。
3. 完成后自动打开 AAA\北京时间戳\上传给AI（最多10个文件） 文件夹。
4. 在自动打开的文件夹内全选 10 个文件，一次上传给第三方 AI 即可。以后每次点击都会创建新目录，不覆盖上次结果。

默认上传包（恰好 10 个文件，不需要上传压缩包）：
00：审阅说明 TXT，标明范围、截图模式、源码指纹与审阅要求。
源码 TXT：前端 CSS、页面与布局、UI 组件与客户端视觉钩子、界面展示与导出模板相关依赖、公开构建配置。
总览 JPG：覆盖首页、弹窗、核心内页、设置各分类、详情子面板与手机首屏。
源码份数按实际体积自动计算，总览相应合并排版，保留全部页面画面；加上说明始终共 10 个附件。

上传版源码按完整文件均衡分卷，不删减、不摘要，每份含标题和标记严格小于 280000 字节。
如果第三方 AI 读不完，可用“补充材料\分批审阅”内默认每卷最多 80000 字节、每批 1～2 卷的材料，按读取清单分次审阅；“补充材料\源码分卷”另保留每卷最多 300000 字节的完整依赖源码。
“补充材料”另存 2 倍像素 PNG 原图、长图阅读分段和 00-材料索引.html，用于本机细读或后续按需补图，无需全部上传。
导出报告.json 和导出日志.log 仅供本机排错，不占用上传名额。
精选样本包含全部日期和三个内容分栏；旅行详情包含全部日期的时间轴。
短列底部会留白，以最长列确定整张总览高度，属于正常情况。
没有有效旅行计划、页面打不开或截图不完整时会提示失败；查看同目录的导出报告.json 与导出日志.log。
每次导出会先自动检查桌面、手机弹窗和各个视图。改文字、换样式、调整日期数量或将入口移入标准折叠菜单时，导出按稳定标记继续工作。
如果功能被删除或交互完全重做，检查会列出具体不兼容入口，停止生成完整包；无需反复双击重试，把报告交给本次改版的维护者即可。
维护者应在改版时保留导出标记，并运行 npm run test:export-ui 与 npm run export:check；详细约定见项目 docs\review-export-contract.md。
全长图为静态展开，另附保留滚动边界、弹窗尺寸的桌面及 390px 手机真实首屏。
设置页按本机当前访问状态截图；密码框清空，不会读取运行时密钥或自动生成新的 AI 计划。
旅行截图取自最近的有效计划，仍包含实际行程内容；交给第三方前请核对私人地址、姓名、联系方式与备注。
这些材料用于界面、响应式布局与前端实现审阅；不含 API 路由、测试、环境文件或数据库，不能代替后端安全审查。

应用目录：$projectRoot
默认输出：$(Join-Path $ShortcutDirectory 'AAA')
维护命令：在应用目录运行 npm run export:review
可用参数：npm run export:review -- --help；--sources-only 仅导出按实际体积计算份数的完整源码 TXT 与说明，不含截图。
"@
[IO.File]::WriteAllText((Join-Path $ShortcutDirectory '导出使用说明.txt'), $guide, [Text.UTF8Encoding]::new($true))
Write-Output $shortcutPath
