# metasocli 0.2.7

2026-12-20 · [上一版 0.2.6](VERSION_0.2.6.md) · [八个视频入口与恢复](VIDEO_RECOVERY.md) · [智赢参数和配置](ZHIYING.md)

## 版本变化

- 保留 `$yingman2.5sd` 共同准备入口与萤漫按次、按秒入口。牛炸天提供狗子 2.5 和 Wan 3。旧 TT、小月只按原单取片。
- 新增智赢 2.6 专线 1、3 和 2.5 专线 1、2。四线分别核对模型、时长、素材和积分上限。平台开放状态以实际账号为准。
- 提交结果分列本次新受理、复用原单和已核实成片。原单失败或取消会保留历史状态。用 `accepted` 看本次新增，用 `verifiedOutputs` 或 `delivered` 核对成片，`submitted` 包含已有可信回执的原单。
- 补充跨平台按段取片、指定版本、续发原批、素材归属检查、超价暂停和重试授权记录。沿用原故事、原账号和原任务号。

## Windows 已有设备升级

使用安装时的 Windows 用户，先等当前提交和下载结束。进入已有 metasocli 仓库根目录，确认已安装 Git、Node.js 24 以上、npm、Codex CLI 和本机 FFmpeg。保留本机的 `.local`、用户级配置、运行记录、原故事和成片。独立故事目录不是源码升级目录。

以下 PowerShell 命令要求官方 HTTPS 远端、默认分支、干净工作区及能快进的版本。分支有分叉、本机有定制入口或锁文件安装失败时，保留现场并排查，避免强制覆盖或清理未跟踪文件。

```powershell
$ErrorActionPreference = 'Stop'
function Invoke-MetasocliUpgradeStep {
  param([string]$Program, [string[]]$Arguments)
  & $Program @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$Program failed ($LASTEXITCODE)" }
}
$origin = Invoke-MetasocliUpgradeStep git @('remote','get-url','origin')
if ($origin -cne 'https://github.com/3593297903/metasocli.git') { throw 'Check origin' }
if ((Invoke-MetasocliUpgradeStep git @('branch','--show-current')) -cne 'codex/bootstrap-metasocli') { throw 'Check branch' }
if (Invoke-MetasocliUpgradeStep git @('status','--porcelain')) { throw 'Preserve local changes first' }
foreach ($tool in @('node','npm.cmd','codex')) { Get-Command $tool -ErrorAction Stop | Out-Null }
Invoke-MetasocliUpgradeStep node @('-e','if(parseInt(process.versions.node,10)<24)process.exit(1)')
Invoke-MetasocliUpgradeStep git @('fetch','origin','tag','v0.2.7')
$target = Invoke-MetasocliUpgradeStep git @('rev-parse','--verify','refs/tags/v0.2.7^{commit}')
Invoke-MetasocliUpgradeStep git @('merge-base','--is-ancestor','HEAD',$target)
Invoke-MetasocliUpgradeStep git @('merge','--ff-only',$target)
if ((Invoke-MetasocliUpgradeStep git @('rev-parse','HEAD')) -ne $target) { throw 'Unexpected HEAD' }
Invoke-MetasocliUpgradeStep npm.cmd @('ci','--ignore-scripts')
Invoke-MetasocliUpgradeStep npm.cmd @('run','build')
$version = Invoke-MetasocliUpgradeStep node @('dist/cli/main.js','--version')
if ($version -ne '0.2.7') { throw 'Unexpected CLI version' }
foreach ($scope in @('--repo','--user')) {
  foreach ($group in @('--yingman','--zhiying')) {
    Invoke-MetasocliUpgradeStep node @('scripts/install-seedance-skills.mjs',$scope,$group)
  }
}
Write-Output "metasocli $version  $target"
```

`--yingman` 更新共同准备入口、萤漫两项和牛炸天两项。`--zhiying` 安装智赢四项。用户级入口用于独立故事目录。项目级同名入口可被安装器停用以免重复。若安装器报告自定义内容、来源不符或入口被禁用，请先核实原安装并保留本地修改。

升级完成后新开 Codex 对话，在项目目录和独立故事目录分别检查共同准备入口及[八个视频口令](VIDEO_RECOVERY.md)。使用以下命令只查本机配置。未配置的平台可按需要单独连接，不影响其他平台。

```powershell
node dist/cli/main.js --version
node dist/cli/main.js yingman auth-status
node dist/cli/main.js nzt auth-status
node dist/cli/main.js zhiying auth-status
```

需要开通智赢时，在本机安装根执行 `node scripts/connect-zhiying-local.mjs`，由使用者在本机临时页面填写密钥。不要跨设备复制加密凭据、原设备授权或运行目录。升级和核验都不需要提交视频或图片。

## 已知限制

这是当前项目的版本快照。验证使用本地模拟服务，真实站点生成、费用和可用性未经本次验证。

- 建议同一条消息写完整口令及范围。选型信息缺失、换故事或点选和手打不一致时，先核实目标平台。
- 若回执同时提示拒收与已扣费，或查询返回冲突的编号、失败说明、审核状态或原稿，应先核对平台原单。避免直接重试或交付有疑义的文件。
- 智赢超价暂停后不要通过重叠批次续发。重试授权写入时中断可能需要人工核实。
- 牛炸天与智赢的素材冲突记录丢失后，重传仍可能收到并使用旧冲突号。保留故事状态，遇到此情况暂停相关段。
- 此前全量测试复测后仍有两个 Windows 文件符号链接用例未通过，修复前版本也复现。
