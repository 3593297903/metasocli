# metasocli 0.2.8

2026-12-20 · [上一版 0.2.7](VERSION_0.2.7.md) · [智赢配置](ZHIYING.md) · [八个视频入口与订单恢复](VIDEO_RECOVERY.md)

## 智赢本机密钥页

v0.2.7 的页面可以打开，但部分浏览器提交表单时会把来源设为 `null`，导致本机在保存前返回 `403 Denied`。v0.2.8 把页面的 `Referrer-Policy` 调整为 `strict-origin`，保留同源提交所需的来源信息，避免在引用地址中携带一次性路径。表单仍拒绝空来源和外站提交。

本次保留本机地址、随机路径、10 分钟有效期、一次性提交和 Windows 当前用户加密。已有密钥不会被覆盖。九个入口、依赖版本、模型、计费、素材、订单和取片逻辑均未变。v0.2.7 记录的其他限制仍适用。

## 已安装 v0.2.7 的 Windows 设备

等现有任务结束，关闭旧的密钥页。以原 Windows 用户进入现有 metasocli 源码根目录，确认使用 Node.js 24 或更高版本。以下 PowerShell 命令适用于官方默认分支、工作区干净、依赖已安装的设备。保留本地修改和未跟踪文件，遇到分叉、版本不符或命令失败时先停止升级并排查原因。

```powershell
$ErrorActionPreference = 'Stop'
function Invoke-MetasocliPatchStep {
  param([string]$Program, [string[]]$Arguments)
  & $Program @Arguments
  if ($LASTEXITCODE -ne 0) { throw "$Program failed ($LASTEXITCODE)" }
}
$base = '8b35c521476d1bdf1e26c69d55203ce2afb3af05'
if ((Invoke-MetasocliPatchStep git @('remote','get-url','origin')) -cne 'https://github.com/3593297903/metasocli.git') { throw 'Check origin' }
if ((Invoke-MetasocliPatchStep git @('branch','--show-current')) -cne 'codex/bootstrap-metasocli') { throw 'Check branch' }
if (Invoke-MetasocliPatchStep git @('status','--porcelain')) { throw 'Preserve local changes first' }
Invoke-MetasocliPatchStep node @('-e','if(parseInt(process.versions.node,10)<24)process.exit(1)')
Invoke-MetasocliPatchStep git @('fetch','origin','tag','v0.2.8')
$target = Invoke-MetasocliPatchStep git @('rev-parse','--verify','refs/tags/v0.2.8^{commit}')
if ((Invoke-MetasocliPatchStep git @('rev-parse',"$target^")) -ne $base) { throw 'Unexpected patch base' }
$head = Invoke-MetasocliPatchStep git @('rev-parse','HEAD')
if ($head -eq $base) { Invoke-MetasocliPatchStep git @('merge','--ff-only',$target) }
if ((Invoke-MetasocliPatchStep git @('rev-parse','HEAD')) -ne $target) { throw 'Unexpected HEAD' }
Invoke-MetasocliPatchStep npm.cmd @('run','build')
$version = Invoke-MetasocliPatchStep node @('dist/cli/main.js','--version')
if ($version -ne '0.2.8') { throw 'Unexpected CLI version' }
Invoke-MetasocliPatchStep npm.cmd @('test','--','tests/zhiying-connect.test.ts')
Invoke-MetasocliPatchStep node @('dist/cli/main.js','zhiying','auth-status')
Write-Output "metasocli $version  $target"
```

无需重装 Skill。仅在依赖缺失或损坏时用 `npm.cmd ci --ignore-scripts` 恢复锁定依赖，再执行构建和核验。保留本机的 `.local`、用户设置、运行目录、故事、素材、订单和成片。

- `configured: true` 表示本机已配置。沿用原有配置，无需重填。
- `configured: false` 时运行 `node scripts/connect-zhiying-local.mjs`，在本机打开新链接并填写密钥，看到「连接凭据已加密保存」后再运行 `node dist/cli/main.js zhiying auth-status`。不要复用旧页面或从其他电脑复制加密文件。

## 验证范围

在隔离安装中通过 Codex 内置浏览器提交模拟密钥，验证了 Windows 加密保存、读回及拒绝覆盖。项目和独立目录都能识别九个入口，每项只启用一次。未验证远端权限、余额或付费生成。

Windows 文件符号链接替换的两个用例在 v0.2.7 和本版都未通过，详见 `tests/storage-path-retry.test.ts`。本补丁未更改文件路径检查。
