# 智赢四条视频专线

在独立故事目录里，用 `$yingman2.5sd` 准备剧本、成品提示词和素材。已准备好的故事直接复用。已有萤漫、狗子和 Wan 3 入口保持独立。生成时点选一个完整候选，或手打下表中的完整口令。两个 348 对应不同型号。中文括号包住“满血”或“特价”，半角括号包住积分。只输入口令只选型，仅在[本机宿主能核实同一故事紧接的下一轮](YINGMAN.md#临时选型)时，才接受单独点名范围。跨故事、隔轮或用过的选择无效。

| 完整口令 | 型号与创建路径 | 原秒数 | 提示词字符数 | 图／音／视频上限 | 合计 | 每条／最低余额（积分） |
|---|---|---|---|---|---|---|
| `$zhiying2.6专线1（满血）-720p9:16(348)` | `seedance-2.6-line1` · `/v1/seedance26-line1/generations` | 4–30 | 10–20000 | 30／10／10 | 50 | 348／348 |
| `$zhiying2.6专线3（特价）-720p9:16(258)` | `seedance-2.6-line3` · `/v1/seedance26-line3/generations` | 4–30 | 1–15000 | 10／5／0 | 15 | 258／258 |
| `$zhiying2.5专线1（满血）-720p9:16(348)` | `sd-2.5-fullblood-line1` · `/v1/sd25-line1/generations` | 5–30 | 1–20000 | 30／10／10 | 30 | 348／348 |
| `$zhiying2.5专线2（特价）-720p9:16(268)` | `sd-2.5-fullblood-line2` · `/v1/generations` | 5–30 | 1–15000 | 10／5／5 | 20 | 268／500 |

固定 720p、9:16。按原始目标验时长，再向上取整。5.6 秒发 6 秒，4.9 秒不能发给 2.5。新稿中 4 至不足 5 秒的段可用 `seedance.shortDuration: true`，旧 `yingmanSeconds` 仍可读。仅用户明确要求全剧按某线设计时才按该线编排新稿。已有故事不自动重写、删图、截短或切换线路。

[公开 API](https://zhiyingai.org/api/docs) 和 [OpenAPI](https://zhiyingai.org/api/openapi) 的 2026-12-19 核对快照中，2.6 满血列为维护，2.5 特价未列在开放目录。菜单始终保留四条。实际以原账号的模型目录、价格、计费单位和余额为准。维护、条件冲突、报价上涨或信息不足时停止对应新发。预览、原单查询和下载独立可用。缺少费用或退款回执会标为待核实。

## 首次配置和本地预览

在本机安装根运行 `node dist/cli/main.js zhiying auth-status`。如果 `configured` 为 `true`，可直接沿用现有配置。如果未配置，运行 `node scripts/connect-zhiying-local.mjs`，在这台电脑上打开本次输出的 `setupUrl`，10 分钟内填写智赢 Key 并点击「连接并加密保存」。看到「连接凭据已加密保存」后再查本机状态。此操作不验证远端权限。

若在 v0.2.7 点击保存后看到 `Denied`，请先[升级到 v0.2.8](VERSION_0.2.8.md)。关闭旧页，按上面的步骤检查状态并按需生成新链接。旧页面仍使用原来的浏览器设置。

页面仅监听本机，保存后关闭。在 Windows 上凭据由当前用户加密保存在安装根的 `.local/zhiying-video-credentials.json`，已有文件不会被覆盖。也可在运行环境中预先设置独立变量 `METASOCLI_ZHIYING_VIDEO_API_KEY`，它优先于文件。不要把密钥写入故事、聊天、命令行参数或日志。

无密钥也能离线预览。下面的手打示例不上传或创建视频。

```text
$zhiying2.6专线3（特价）-720p9:16(258)预览第17集
```

CLI 示例在含 `metasocli.yaml` 的独立故事目录执行。集 ID、段 ID 使用故事里的真实值。整集可用 `--episodes ep-17`。精确到段可保存 UTF-8 的 `selection.json`，内容如 `{"schemaVersion":1,"episodes":[{"episodeId":"ep-17","segmentIds":["s080"]}]}`。

```powershell
$cli = 'D:/metasocli/dist/cli/main.js'
node $cli zhiying auth-status
node $cli yingman checklist --root . --episode ep-17
$model = 'seedance-2.6-line3'
$preview = node $cli video run --root . --provider zhiying --model $model --selection .\selection.json | ConvertFrom-Json
$preview | ConvertTo-Json -Depth 12
```

清单的 `zhiyingEligibility` 分线报告本地资格。预览检查源号、秒数、原文、实发词、图音视频顺序和 SHA-256，并给出原单或预计新增积分。单段不符会标出原因，其他合规段仍可提交。要**联网只读诊断**时单独执行 `node $cli zhiying auth-status --remote`，会调用本站模型和用量接口。

登记图片在前，额外图片在后，已绑定的旁白占音频第一位。原文可反序提图，素材分类数组按绑定排序。强制首尾帧、重复绑定、编号缺失或越界会被拦截。合法原始标记及引号内台词保留。各线实际理解人物和音频编号的效果仍需实单核验。

- 接收 JPEG、PNG、WAV、MP3、MP4。通用上传上限依次按图、音频、视频计为 30、50、100 MiB，模型有更严限制时取较小值。
- 两条满血线对直链说明采用保守本地预检，图片小于 30 MB，音频不超过 15 MB，视频每件不超过 32 MiB。2.6 满血每段音频 2–45 秒，视频累计不超过 45 秒。2.6 特价每件最多 32 MiB，禁传参考视频。
- 2.5 两线的音频、视频总时长各不超过 30 秒。2.5 特价有音频时须同时有图或视频。纯文本跳过素材上传。
- 上传走本站 R2 申请、无鉴权头的原字节 PUT、原票据确认。同批、同故事、同账号、同类型和相同哈希才复用文件 ID，上传完成顺序不改变引用顺序。

## 明确提交与续发会产生费用

只在确认范围与成本后选用下列一条命令。每次冻结一个型号及范围，按顺序提交，拿到受理凭据后接下一段。最后一个回执落盘即返回。只单独输入完整口令时，下一轮可说“生成第17集第5段视频”。

```text
$zhiying2.6专线1（满血）-720p9:16(348) 生成第17集第4段视频
$zhiying2.6专线3（特价）-720p9:16(258)生成第17集第5段视频
$zhiying2.5专线1（满血）-720p9:16(348) 生成第17集第1至4段视频
$zhiying2.5专线2（特价）-720p9:16(268) 生成第17集第3段视频
```

用前面核过的预览值生成 PowerShell 参数，核对 `batchId` 和 `scopeHash` 后执行。

```powershell
$submit = @('video','run','--root','.','--provider','zhiying','--model',$model,'--batch',$preview.batchId,'--expect-scope',$preview.scopeHash,'--submit-only','--confirm')
node $cli @submit
```

- 中断后说“继续提交上次批次中剩余的段”，或按原账号、原批次和原范围运行 `node $cli @submit --continue-submission`。只补确定未发段。预览不会授予续发权限。多批有歧义时先核对批次号。
- 同段已有其他在途单，普通选择会报告原操作。如明确换线或换稿另做一版，在完整新口令后说“再生成第17集第5段一版”。CLI 使用新预览的提交参数，明确新授权后用 `$grant = [guid]::NewGuid().ToString()` 保存当次 UUID，再用 `node $cli @submit --new-version --authorization-id $grant`。同一授权重放沿用该 UUID。
- 同型号、同输入的额外付费尝试需指明原操作号和原批次。用 `node $cli @submit --retry-of <原操作号>`。仅在原操作受理待查且用户明确接受可能重复计费时附加 `--accept-unknown-result`。同一原操作的重试授权只对应一个后继。提交断线先恢复原回执，不自动重发。
- 一台机器同一运行目录内按账号串行。不要在不同设备并行提交同一授权。

## 按原单取片

智赢核对每条回执与原批授权价。超过上限时先保留已受理原号，再暂停该批其余新单，仍可按原号取片。退款和恢复原价不会自动解除暂停。核对 `costPause` 和未发范围，另有明确授权后，使用原提交参数追加 `--continue-submission --review-cost <costPause.hash> --authorization-id <本次新UUID>`。重放保留同一个授权号。普通续发不能提高授权。268 线余额门槛 500 与单价上限分开处理。

一份上传编号与另一份素材的类型、MIME、大小或哈希冲突时，同一故事、同一账号内的智赢四条线路都隔离该编号，直至收到可核实的新号。已发单保留并提示检查。原批未发段按原授权续发。状态 `review` 且只是等待审核说明时，保留可信任务号，稍后按原号取片。受理不明确时不得自行猜号或创建新单。参阅[恢复和费用核对](VIDEO_RECOVERY.md)。

无需重新选线。可直接说“取回第17集”“取回第17集第1、5段”“取回第17集第5段的第二版”“都取回第17集第5段”或“等第17集生成完再取回”。以下操作不创建视频。

```powershell
node $cli seedance collect --root . --episodes ep-17
node $cli seedance collect --root . --selection .\selection.json --version 2
node $cli seedance collect --root . --selection .\selection.json --all-versions
node $cli seedance collect --root . --selection .\selection.json --wait
node $cli seedance collect --root . --operation <原操作号>
```

默认混收每段最新发起的一版，只查一轮并提醒未取旧版。仅收萤漫用 `yingman collect`。原账号和任务号用于核对归属。改稿重排后遇到多份可能的旧单，用操作号区分。平台 `review` 表示已受理、待平台确认。未知状态、费用缺失、退款未确认分别保留。成功后尽快在 48 小时内取片，退出程序后没有后台轮询。

成片在 `outputs/<集ID>/<段ID>-<操作号>.mp4`。完整解码和身份验证通过才归档，时长、声音、画幅等偏差随片说明。文件损坏、归属不符会单独报告。重取校验通过的本地文件不会重复下载。

## 在其他设备安装

已装好 v0.2.7 的设备只需执行 [v0.2.8 补丁升级](VERSION_0.2.8.md)。从 v0.2.6 或更早版本升级时，先完成 [v0.2.7 完整升级步骤](VERSION_0.2.7.md) 中的构建和入口安装，再升级至 v0.2.8 后配置智赢。下方的局部刷新流程仅供单独更新准备入口和智赢四项时使用。

使用带这些改动的源码、Node.js 24 以上及本机 FFmpeg。进入自己的 metasocli 安装根，按项目锁文件安装依赖并构建。先核对目标路径和安装归属，保留原包装和启用状态，不覆盖自定义 Skill。全新机器需要共同准备入口时按项目[萤漫说明](YINGMAN.md)安装基础入口。已有兼容安装只刷新必要的准备包装和智赢四项。

```powershell
npm ci --ignore-scripts
npm run build
node scripts/install-seedance-skills.mjs --repo --yingman-prep
node scripts/install-seedance-skills.mjs --user --yingman-prep
node scripts/install-seedance-skills.mjs --repo --zhiying
node scripts/install-seedance-skills.mjs --user --zhiying
node scripts/seedance-skill-smoke.mjs --zhiying
```

每一步成功后再执行下一步。开启新会话检查候选。Windows 目录名为 `zy26l1`、`zy26l3`、`zy25l1`、`zy25l2`。手打时宿主可能只识别到 `zhiying2`，入口脚本再逐字核对原始完整口令。不要发送短名。用户级启用后，相同的项目级包装保留并停用以免重复。异机需要独立配置本站密钥，不复制原设备凭据。
