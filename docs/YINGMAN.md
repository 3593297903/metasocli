# 萤漫 Seedance 2.5

在独立故事目录发下面四条消息。第一条附上本故事各集的完整提示词。已有故事直接复用分镜和登记好的素材。

```text
$yingman2.5sd 请按这些提示词准备故事
生成这部故事需要的全部资产图
生成第一集至第十六集的视频
取回第一集第一段和第十六集第三段
```

也可以只说“生成第一集第一段视频”“取回第十六集”“取回第十六集第一、三段”。跨集分别点段时，每集只处理它自己点名的段。生成和取回均保留原分镜顺序。已建立的故事在 `.metasocli/yingman-selection.json` 保存入口、真实根和 projectId。新对话从同一故事恢复选择。直接选 `$ym2.5sd720p9:16` 的用法仍可用。选型、整理、预览和查状态均为零视频创建。

## 发送和受理

新单固定 `seedance-2.5-special1`，平台自动选线与结算。请求为 720×1280、9:16、每段 5–30 秒。最多 30 张图片、10 条音频、10 段参考视频。提交前复核原稿、台词、图序和上传字节哈希。同一账号一次发送一段，任务号和归属落盘后立即发送下一段。整批受理后返回，中途逐段打印受理进度。旧圆-BD 原单仍可取片。报告分别列出已受理、拒收、受理待查和未提交。未提交段附素材缺项、锁或账号冷却等原因。报价和余额仅在显式账号诊断时查询。

中断后说“继续提交上次批次中剩余的段”。有多个待发批次时，可说“继续提交原批次 <批次号>”。续发核对本批原授权链，复用已获授权、尚未发送的第二版操作号。每个原操作最多发送一次。用户另行授权重试时，用 `video run --provider yingman --root <故事> --batch <原批次> --expect-scope <原范围哈希> --retry-of <父操作号> --confirm --submit-only`。原单受理待查且用户明确接受另发一次时，追加 `--accept-unknown-result`。

本次结构完整的并发超限或余额不足错误，没有本单受理矛盾时，表示本段未受理。只有 429 数字、泛化速率错误、发出后断线、旧版有损摘要或同时表示本次已经建单时，保留受理待查。仅当平台明确要求整个账号暂停时，才暂停后续创建。有可用恢复时间时，沿用等待预算并报告时间。没有恢复时间时，本轮停止创建，未发段留待用户明确续发。[萤漫 API 文档](https://yingman.xlapis.com/api-docs)

原操作只自动恢复可信的本单受理回执。错误中的历史任务号、诊断编号或候选号不触发查单和下载。旧缓存显示“原片归属待核对”时保留文件。用户在平台确认本次订单的任务号后，可执行 `attach-task --root <故事> --operation <操作号> --task <确认的任务号> --confirm-task-link`。显式核对会校验原账号、型号和冻结请求，并检查已知归属冲突。

## 取回原片

“取回”先恢复原操作的可信回执，按每段发起生成的先后选择最新版。在途原单最多查一轮，当轮发现完成就下载。“等第16集第1段生成完再取回”沿同一任务持续轮询，每段满 40 分钟报告状态。平台完成后请在 24 小时内取回。本机已有可信 MP4 可在到期后继续交付。重复普通取回仍交付同一最新版。新操作第一次发起时即绑定版号，补回较早回执仍沿用原号。较早、可取且未收的版本另列原操作号和补取口令。历史版号有歧义时，列出候选的发起时间、原操作号、已有文件和精确取片命令。需要旧版时可说“取回第16集第1段的第二版”，或“都取回第16集第1段”。手动指定原操作号或任务号也可定位。

完整可解码原片保存在 `outputs/<集ID>/<段ID>-<操作号>.mp4`。每行包含原任务、实际尺寸、时长、SHA-256 和绝对路径。时长偏差、画幅或声音差异随片显示。素材回显保持 matched、unverified 或 conflict，返回缺宽高或数量差异等细节。以前暂存在 `.metasocli/yingman-review` 的原片按原下载回执及哈希归档。归属错误、下载中断、文件损坏逐段报告；补下载只用原任务。

## 从独立故事目录执行

```powershell
$cli = 'D:/metasocli/dist/cli/main.js'
node $cli yingman checklist --root . --episode ep-16
node $cli video run --root . --provider yingman --episodes ep-16
node $cli video run --root . --provider yingman --batch <批次号> --expect-scope <预览的scopeHash> --confirm --submit-only
node $cli yingman collect --root . --episodes ep-16
node $cli yingman collect --root . --selection .\selection.json --wait
node $cli yingman collect --root . --operation <原操作号>
node $cli yingman collect --root . --task <已登记任务号>
```

选择 JSON 例如 `{"schemaVersion":1,"episodes":[{"episodeId":"ep-1","segmentIds":["s01"]},{"episodeId":"ep-16","segmentIds":["s03"]}]}`。可用 `--batch` 限定取回批次，`--version N` 或 `--all-versions` 指定版本。旧的单操作 status、resume、download 仍可用。提交可加 `--delivery-root <交付目录>` 留一份轻量回执；原单和成片都在真实故事根。

两个 Skill 使用 `node D:/metasocli/scripts/seedance-skill.mjs <UTF-8 JSON绝对路径>`。JSON 含 entry、root、message 与 intent。首次选择用 yingman2 / prepare；新建故事先 init，再登记原话。后续用 ym2 / assets、generate、continue、collect 或 prepare（预览）。传用户当前指令原文，剧本和附件作为准备数据。已有图片准备记录传 preparation，完成后沿原 images collect 收清单。独立交付目录传 deliveryRoot。手动 UI 选择才填 selectedInUI；单独选择执行型号可用同一真实根的 prior 记录。收片只需要原单记录，素材目录搬动不影响查询下载。

## 密钥

运行 `node D:/metasocli/scripts/connect-yingman-local.mjs`，在打印的本机页面填写萤漫 Key。Windows 当前用户加密保存。也可显式配置 `METASOCLI_YINGMAN_VIDEO_API_KEY`。本地诊断用 `yingman auth-status`，显式只读远程诊断用 `yingman auth-status --remote`。[平台文档](https://yingman.xlapis.com/settings?section=api-docs)
