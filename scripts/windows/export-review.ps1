param(
  [string]$ConfigPath = (Join-Path ([Environment]::GetFolderPath('UserProfile')) 'SerendipityData\runtime\launcher.json'),
  [string]$OutputRoot = (Join-Path ([Environment]::GetFolderPath('Desktop')) 'Serendipity 日常使用\AAA'),
  [switch]$NoUI,
  [switch]$SourcesOnly,
  [switch]$NoStart
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$reviewMutex = $null
$reviewLockHeld = $false
$reviewProcess = $null
$reviewExit = 1
try {
  $hasher = [Security.Cryptography.SHA256]::Create()
  try { $identity = [BitConverter]::ToString($hasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($projectRoot.ToLowerInvariant()))).Replace('-', '') }
  finally { $hasher.Dispose() }
  $reviewMutex = [Threading.Mutex]::new($false, ('Local\SerendipityReview-' + $identity))
  try { $reviewLockHeld = $reviewMutex.WaitOne(0) }
  catch [Threading.AbandonedMutexException] { $reviewLockHeld = $true }
  if (-not $reviewLockHeld) { throw '已有导出任务正在运行。请等待该窗口完成，避免重复导出。' }

  if (Test-Path -LiteralPath $ConfigPath -PathType Leaf) {
    $config = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
    $reviewNode = $config.nodePath
  } else {
    $reviewNode = (Get-Command node.exe -ErrorAction Stop).Source
  }
  if (-not (Test-Path -LiteralPath $reviewNode -PathType Leaf)) { throw 'Node.js 运行程序找不到，请检查桌面应用安装。' }
  $scriptPath = Join-Path $projectRoot 'scripts\export-for-review.mjs'
  foreach ($reviewFile in @($scriptPath, (Join-Path $projectRoot 'scripts\export-review-core.mjs'), (Join-Path $projectRoot 'scripts\export-review-ui.mjs'))) {
    if (-not (Test-Path -LiteralPath $reviewFile -PathType Leaf)) {
      throw ('导出程序文件缺失：' + $reviewFile + '。请恢复该文件后重试。')
    }
  }
  $arguments = '"' + $scriptPath + '" --config "' + [IO.Path]::GetFullPath($ConfigPath) + '" --output "' + [IO.Path]::GetFullPath($OutputRoot).TrimEnd('\') + '"'
  if ($SourcesOnly) { $arguments += ' --sources-only' }
  if ($NoStart) { $arguments += ' --no-start' }
  Write-Host 'Serendipity · 一键导出审阅材料' -ForegroundColor Cyan
  Write-Host '正在导出，窗口会显示进度。首次构建可能需要几分钟。'
  $reviewProcess = [Diagnostics.Process]::new()
  $reviewProcess.StartInfo.FileName = $reviewNode
  $reviewProcess.StartInfo.Arguments = $arguments
  $reviewProcess.StartInfo.WorkingDirectory = $projectRoot
  $reviewProcess.StartInfo.UseShellExecute = $false
  $reviewProcess.StartInfo.CreateNoWindow = $true
  $reviewProcess.StartInfo.WindowStyle = 'Hidden'
  $reviewProcess.StartInfo.RedirectStandardOutput = $true
  $reviewProcess.StartInfo.RedirectStandardError = $true
  $reviewProcess.StartInfo.StandardOutputEncoding = [Text.UTF8Encoding]::new($false)
  $reviewProcess.StartInfo.StandardErrorEncoding = [Text.UTF8Encoding]::new($false)
  if (-not $reviewProcess.Start()) { throw '未能启动导出脚本。' }
  $errorTask = $reviewProcess.StandardError.ReadToEndAsync()
  $result = $null
  while ($null -ne ($line = $reviewProcess.StandardOutput.ReadLine())) {
    if ($line.StartsWith('[result] ')) { $result = $line.Substring(9) | ConvertFrom-Json }
    else { Write-Host $line }
  }
  $reviewProcess.WaitForExit()
  $errorText = $errorTask.GetAwaiter().GetResult()
  if ($reviewProcess.ExitCode -ne 0 -or -not $result -or $result.status -ne 'success') {
    if ($result) { Write-Host ('本次输出目录：' + $result.outputDirectory) }
    throw $(if ($errorText.Trim()) { $errorText.Trim() } else { '导出未完成。请查看本次目录中的导出报告.json 和导出日志.log。' })
  }
  Write-Host ''
  Write-Host ('完成！上传文件夹：' + $result.uploadDirectory) -ForegroundColor Green
  Write-Host ('在此文件夹内全选 {0} 个文件，即可一次上传给第三方 AI。' -f $result.uploadFileCount) -ForegroundColor Green
  foreach ($artifact in $result.artifacts | Where-Object { $_.kind -like 'upload-*' }) { Write-Host ('  {0}  {1:N1} KB ({2} 字节)' -f ([IO.Path]::GetFileName($artifact.filename)), ($artifact.bytes / 1000), $artifact.bytes) }
  Write-Host ('原图、阅读分段、每卷不超过 300 KB 的源码另存：' + $result.supplementaryDirectory)
  $sourceCount = @($result.artifacts | Where-Object { $_.kind -eq 'upload-source' }).Count
  Write-Host ('上传版源码按完整文件均衡分为 {0} 份，每份严格小于 280000 字节；总览画面合并排版，分享前核对行程中的私人信息。' -f $sourceCount)
  if (-not $NoUI) { Invoke-Item -LiteralPath $result.uploadDirectory }
  $reviewExit = 0
} catch {
  Write-Host ('导出失败：' + $_.Exception.Message) -ForegroundColor Red
} finally {
  if ($reviewProcess) { $reviewProcess.Dispose() }
  if ($reviewLockHeld) { $reviewMutex.ReleaseMutex() }
  if ($reviewMutex) { $reviewMutex.Dispose() }
}
if (-not $NoUI) { $null = Read-Host '按 Enter 关闭窗口' }
exit $reviewExit
