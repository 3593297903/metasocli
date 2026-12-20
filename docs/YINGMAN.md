# 萤漫 Seedance 2.5

智赢共用 `$yingman2.5sd` 准备入口。使用智赢时明确选择[完整专线口令](ZHIYING.md)，按原平台取回请用 `seedance collect`。`yingman collect` 保持只取萤漫。

在独立故事目录发下面四条消息。第一条附上本故事各集的完整提示词。已有故事直接复用分镜和登记好的素材。

```text
$yingman2.5sd 请按这些提示词准备故事
生成这部故事需要的全部资产图
生成第一集至第十六集的视频
取回第一集第一段和第十六集第三段
```

也可以只说“生成第一集第一段视频”“取回第十六集”“取回第十六集第一、三段”。跨集分别点段时，每集只处理它自己点名的段。生成和取回均保留原分镜顺序。已建立的故事在 `.metasocli/yingman-selection.json` 保存入口、真实根和 projectId。新对话从同一故事恢复选择。本故事的准备选择与临时视频选型分别处理。选型、整理、预览和查状态均为零视频创建。

## 四个生成入口

| 用户口令 | 实发型号 | 计费 | 原目标时长 | 参考图上限 | 参考音频上限 | 参考视频上限 |
| --- | --- | --- | --- | --- | --- | --- |
| `$ym2.5sd720p9:16` | `seedance-2.5-max` | 按次 | 5–30 秒 | 20 张 | 5 条 | 5 段 |
| `$ym2.5sd720p9:16:s` | `guan-seedance-2.5` | 按秒 | 4–30 秒 | 30 张 | 10 条 | 10 段 |
| `$nzt2.5gouzi720pi9:16(398)` | `m-1b16a005c2` | 按条 | 5–30 秒 | 30 张 | 10 条 | 10 段 |
| `$nzt-wan3-720p9:16(68)` | `m-4ba856d394` | 按条 | 5–15 秒 | 10 张 | 5 条 | 5 段 |

```text
$ym2.5sd720p9:16 生成第17集第1至4段视频
$ym2.5sd720p9:16:s 生成第17集第5段视频
$nzt2.5gouzi720pi9:16(398) 生成第17集第6段
取回第17集
```

也可以单独发送 `$ym2.5sd720p9:16:s`，看到“已选 720p 竖屏按秒”后，下一轮在同一故事说“生成第17集第5段视频”。两个冒号均为英文半角，末尾是小写 s。本会话在该故事从未临时改选时，已登记的故事仍默认按次。段长、价格或型号不可用均不会触发自动换型。旧型号 `seedance-2.5-special1` 只用于历史收片。旧批次已提交的段按原操作号或集段取回，未发段请重新点名。旧授权不能转给新型号。

### 临时选型

八个视频入口都可把完整口令与集段写在同一条，例如 `$ym2.5sd720p9:16:s生成第17集第5段视频`。真实菜单点选再指定集段也可执行。只选型、预览、讨论或查状态不下单。生成、另做一版、授权重试和继续发送未发段都可能收费。

两步用法依赖本机 Codex 提供当前线程标识及 `thread/turns/list` 的最近两轮摘要。脚本核对原话、菜单、故事根、projectId 和一次性 prior，消费后不可再用。最长保留 40 分钟，预览或普通聊天也会占用下一轮。换故事、过期、漏传、冲突、重放或无可信宿主时，请把完整口令和范围放在同一条。不会按上次型号猜测或改投萤漫。续发和取片继续按原批、原账号、原订单处理。

八份视频包装通过链接载入本项目正文。共同准备入口还含一份内嵌说明。若确需刷新，在另行授权并核对原安装归属后，依次运行 `node scripts/install-seedance-skills.mjs --repo --yingman-prep` 和 `node scripts/install-seedance-skills.mjs --user --yingman-prep`。保留自定义包装，刷新不用于恢复历史单。

### 每轮提交统计

八入口的 `accepted` 与 `newlyAccepted` 同为本轮新受理数。`reused` 是复用原单数，原单已失败或取消也会按真实状态列在 `reusedStatuses` 下，且本轮未新建。`submitted` 表示范围内已有受理凭据的覆盖数。`counts` 每段只计入一个提交类别。只有 `verifiedOutputs` 代表已经核验的成片数。查看[故障处理和授权说明](VIDEO_RECOVERY.md)。

准备时保留原始小数秒。原稿短于 5 秒且至少 4 秒时，给该段 `seedance` 增加 `"yingmanSeconds":true`，清单会标出可用入口。该标记不涉及授权。提交按所选型号校验原时长后向上取整，例如 5.6 秒实发 6 秒。原集第 5 段使用 `ep-17/s05` 这样的集段 ID，在 `seedance.sourceSegment` 记录 `{"id":"S080","ordinal":5}`。可用 `part` 另记制作分部。已有故事保留原 ID，有原集段序依据时可解析到 `ep-17/s080`。对应关系不明时请用精确集段 ID。

## 发送和受理

萤漫的两种型号均由萤漫自动选线与结算，尺寸固定 720×1280、画幅 9:16。清单的 `eligibleModels` 标出符合时长和素材数量要求的型号。超出按次上限时，`perRequestIssue` 会列出具体数量。按次提交只跳过超限段，其他合规段照常发送。保留全部素材，按秒生成需明确选型。直接按绑定顺序以 multipart 上传，整单最多 128,000,000 字节。提交前复核原稿、台词、图序和上传字节哈希。同一账号一次发送一段，任务号和归属落盘后立即发送下一段。整批受理后返回，中途逐段打印受理进度。两个型号共用账号提交锁。续发只用原授权批次的型号和范围，旧圆-BD 原单仍可取片。报告分别列出已受理、拒收、受理待查和未提交。未提交段附素材缺项、锁或账号冷却等原因。生成不预查报价、余额或型号目录。

中断后说“继续提交上次批次中剩余的段”。有多个待发批次时，可说“继续提交原批次 <批次号>”。续发核对本批原授权链，复用已获授权、尚未发送的第二版操作号。每个原操作最多发送一次。用户另行授权重试时，用 `video run --provider yingman --root <故事> --batch <原批次> --expect-scope <原范围哈希> --retry-of <父操作号> --confirm --submit-only`。原单受理待查且用户明确接受另发一次时，追加 `--accept-unknown-result`。

本次结构完整的并发超限或余额不足错误，没有本单受理矛盾时，表示本段未受理。只有 429 数字、泛化速率错误、发出后断线、旧版有损摘要或同时表示本次已经建单时，保留受理待查。仅当平台明确要求整个账号暂停时，才暂停后续创建。有可用恢复时间时，沿用等待预算并报告时间。没有恢复时间时，本轮停止创建，未发段留待用户明确续发。[萤漫 API 文档](https://yingman.xlapis.com/api-docs)

原操作只自动恢复可信的本单受理回执。错误中的历史任务号、诊断编号或候选号不触发查单和下载。旧缓存显示“原片归属待核对”时保留文件。用户在平台确认本次订单的任务号后，可执行 `attach-task --root <故事> --operation <操作号> --task <确认的任务号> --confirm-task-link`。显式核对会校验原账号、型号和冻结请求，并检查已知归属冲突。

## 取回原片

“取回”先恢复原操作的可信回执，按每段发起生成的先后选择最新版。在途原单最多查一轮，当轮发现完成就下载。“等第16集第1段生成完再取回”沿同一任务持续轮询，每段满 40 分钟报告状态。平台完成后请在 24 小时内取回。本机已有可信 MP4 可在到期后继续交付。重复普通取回仍交付同一最新版。新操作第一次发起时即绑定版号，补回较早回执仍沿用原号。较早、可取且未收的版本另列原操作号和补取口令。历史版号有歧义时，列出候选的发起时间、原操作号、已有文件和精确取片命令。需要旧版时可说“取回第16集第1段的第二版”，或“都取回第16集第1段”。手动指定原操作号或任务号也可定位。

完整可解码原片保存在 `outputs/<集ID>/<段ID>-<操作号>.mp4`。版号在同一故事的同一集段内跨型号排序。每行包含原型号、计费、操作号、任务号、素材数、目标和实发秒数、实际尺寸、成片时长、SHA-256 和绝对路径。时长偏差、画幅或声音差异随片显示。素材回显保持 matched、unverified 或 conflict，返回缺宽高或数量差异等细节。以前暂存在 `.metasocli/yingman-review` 的原片按原下载回执及哈希归档。归属错误、下载中断、文件损坏逐段报告；补下载只用原任务。

## 从独立故事目录执行

```powershell
$cli = 'D:/metasocli/dist/cli/main.js'
node $cli yingman checklist --root . --episode ep-16
node $cli video run --root . --provider yingman --episodes ep-16
node $cli video run --root . --provider yingman --model guan-seedance-2.5 --selection .\selection.json
node $cli video run --root . --provider yingman --batch <批次号> --expect-scope <预览的scopeHash> --confirm --submit-only
node $cli seedance collect --root . --episodes ep-16
node $cli yingman collect --root . --selection .\selection.json --wait
node $cli yingman collect --root . --operation <原操作号>
node $cli yingman collect --root . --task <已登记任务号>
```

选择 JSON 例如 `{"schemaVersion":1,"episodes":[{"episodeId":"ep-1","segmentIds":["s01"]},{"episodeId":"ep-16","segmentIds":["s03"]}]}`。可用 `--batch` 限定取回批次，`--version N` 或 `--all-versions` 指定版本。旧的单操作 status、resume、download 仍可用。提交可加 `--delivery-root <交付目录>` 留一份轻量回执；原单和成片都在真实故事根。

共同准备入口与八个视频 Skill 使用 `node D:/metasocli/scripts/seedance-skill.mjs <UTF-8 JSON绝对路径>`。JSON 含 entry、root、message 与 intent。首次选择用 yingman2 / prepare；新建故事先 init，再登记原话。后续按次选 ym2，按秒选 ym2s，狗子 2.5 选 nzt2，Wan 3 选 nzt-wan3，智赢四条线见[智赢操作说明](ZHIYING.md)。使用 assets、generate、continue、collect 或 prepare（预览）。传用户当前指令原文，剧本和附件作为准备数据。已有图片准备记录传 preparation，完成后沿原 images collect 收清单。独立交付目录传 deliveryRoot。仅在用户实际点击候选时填 `selectedInUI:true`。宿主自动匹配到较短的 ym2 时仍须传完整当轮原话。单独选型用 `select`，在同一对话的下一次点段时原样传回脚本给出的 `prior`（root、projectId、message、selectionId）。用户明确指定新口令时直接使用本轮选择。收片只需要原单记录，素材目录搬动不影响查询下载。

## 密钥

运行 `node D:/metasocli/scripts/connect-yingman-local.mjs`，在打印的本机页面填写萤漫 Key。Windows 当前用户加密保存。也可显式配置 `METASOCLI_YINGMAN_VIDEO_API_KEY`。本地诊断用 `yingman auth-status`，显式只读远程诊断用 `yingman auth-status --remote`。要单独诊断按秒型号，使用 `yingman auth-status --remote --model guan-seedance-2.5`。[平台文档](https://yingman.xlapis.com/settings?section=api-docs)

## Wan 3 短段

```text
$nzt-wan3-720p9:16(68) 预览第17集
$nzt-wan3-720p9:16(68) 生成第17集第5段视频
继续提交上次批次中剩余的段
取回第17集
取回第17集第5段的第二版
```

完整半角口令单独输入只选型。仅同对话同故事紧接的下一轮传回原样 prior（含一次性 selectionId）。不接受短名、错后缀、示例或引文。准备仍用 `$yingman2.5sd`，新剧本明确全剧采用 Wan 3 时按完整动作或对白设计 5–15 秒段落。已有分镜超限时仅跳过，保留原稿和全部素材。不自动截短、拆段或切换型号。

本地清单看 `wan3Eligibility`。先查原秒数再向上取整，5.6 秒发 6 秒，4.9 秒和 15.01 秒均不发。复用牛炸天账号和素材缓存，按当前账号型号目录进一步核实。68 是口令后缀，积分按回执 cost 记录。新增受理和复用原单分开报告。同段另一型号在途时列出原单，确需另做时明确点名“再生成第17集第5段一版”。受理待查不能借换型号重发。原单取回不依赖当前模型目录。实测超过 15 秒的完整原片仍保留，标明时长不符合要求。

## 狗子 2.5 与混合收片

`$nzt2.5gouzi720pi9:16(398)` 中的 `i` 和半角括号属于完整口令。固定 720p、9:16。旧小月的 `m-b7b1964a8a` 和旧 TT 的 `sd-2.5-fullblood` 仅用于原单查询和收片，旧口令不再提交任务。旧批次未发段须使用新口令重新点名。

`$yingman2.5sd` 共用准备流程。已有资产沿用原登记，狗子 2.5 本地缺项见 `yingman checklist` 的 `nztEligibility`。用户明确指定狗子 2.5 时保留全角中文指令和半角口令后缀，`(398)` 只用于识别口令。狗子 2.5 按回执 cost 记录实际积分。若同段另有在途订单，先指出原操作号。用户确定另做一版时可用 `$nzt2.5gouzi720pi9:16(398) 再生成第一集第一段一版` 跨平台另发。原输入同型号已有单时复用原单，另一次同型号付费尝试仍需原操作号及明确重试授权。

在安装根运行下列命令。连接脚本打印一次性 setupUrl，用户在本机浏览器打开，填写带 nzt- 前缀的密钥。Windows 当前用户加密保存到本安装的 `.local/nzt-video-credentials.json`。已存在的文件不会被覆盖。环境变量 METASOCLI_NZT_VIDEO_API_KEY 优先。只读远程诊断分别显示模型能力与余额。

```powershell
node scripts/connect-nzt-local.mjs
node dist/cli/main.js nzt auth-status
node dist/cli/main.js nzt auth-status --remote
node dist/cli/main.js video run --root <故事> --episodes ep-1 --provider nzt --model m-1b16a005c2
```

以上最后一行只预览。授权提交使用正式 Skill，或在核对批次后使用 `video run --root <故事> --provider nzt --model m-1b16a005c2 --batch <批次> --expect-scope <范围哈希> --confirm --submit-only`。原批次续发加 `--continue-submission`。账号能力按批确认，保留精确的向上取整秒数。素材按类别分别编号。JPG、PNG 每张 20 MB，MP3、WAV 每份 15 MB，MP4 每份 50 MB。暂不支持 WEBP 和强制首尾帧。文件用官方原始二进制上传，最多并行四份。同一故事、账号和内容在上传后 71 小时内可复用。牛炸天提交前保存操作、实际请求和 Idempotency-Key。受理待查禁止自动重发。原素材是否被模型全部采用，需另核实。

普通取回走 `seedance collect`，跨两平台共用固定版号。仅查萤漫时用原 `yingman collect`。任务号有多份匹配时改用 `--operation <操作号>`。视频存到 `outputs/<集ID>/<段ID>-<操作号>.mp4`。原片缺项随片注明。牛炸天无本机 24 小时截止，请尽快取回。网页记录保留时间和素材有效期都不能保证成片下载期限。接口依据见[官方文档](https://cn3.niuzhatian.com/docs)。
