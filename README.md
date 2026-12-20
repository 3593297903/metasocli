# metasocli

当前版本为 `0.2.8`，修复了智赢本机密钥页点击保存后出现 `Denied` 的问题。已装好 0.2.7 的设备可直接[升级到 0.2.8](docs/VERSION_0.2.8.md)，无需重装 Skill 或重填已保存的密钥。

萤漫按次、按秒，牛炸天狗子、Wan 3 和智赢四条专线共用准备入口。旧 TT、小月保留原单取片。[0.2.7 版本记录](docs/VERSION_0.2.7.md) · [八个入口与订单恢复](docs/VIDEO_RECOVERY.md)

[0.2.6 版本记录](docs/VERSION_0.2.6.md) · [0.2.5 版本记录](docs/VERSION_0.2.5.md) · [0.2.4 版本记录](docs/VERSION_0.2.4.md) · [0.2.3 版本记录](docs/VERSION_0.2.3.md) · [0.2.2 版本记录](docs/VERSION_0.2.2.md) · [0.2.1 版本记录](docs/VERSION_0.2.1.md) · [0.2.0 版本记录](docs/VERSION_0.2.0.md) · [R3 视频容量与恢复](docs/VERSION_SNAPSHOT_20261109_CAPACITY_R3.md) · [一次视频流程](docs/VERSION_SNAPSHOT_20261107_VIDEO_RUN.md) · [一次换提示词](docs/VERSION_SNAPSHOT_20261107_PROMPT_REPLACEMENT.md) · [同 ID 换图](docs/VERSION_SNAPSHOT_20261107_IMAGE_REPLACEMENT.md)

独立的 Node.js / TypeScript CLI，支持从完整剧本或成品视频提示词准备素材，通过 Metaso `MiniMax-H3`、创艺坊、萤漫 Seedance 2.5、狗子 2.5、Wan 3 或智赢四条专线提交、查询、恢复和下载视频。Metaso H3 请求自 2026-09-21 起默认启用 `context_ir_enabled:true`。[创艺坊准备与视频入口](docs/SEEDANCE_SKILL.md) · [萤漫提交与取片](docs/YINGMAN.md)

当前源码包含视频四并发持续补位、独立下载，以及 Windows 路径大小写和已完成项目归档的恢复修复。详见 [批次实施报告](docs/VIDEO_BATCH_CONCURRENCY_IMPLEMENTATION_REPORT.md) 与 [独立复核](docs/VIDEO_BATCH_CONCURRENCY_RECHECK.md)。

2026-09-23 已重新构建并通过完整离线检查，见 [上传前核验](docs/UPLOAD_VERIFICATION_20260923.md)。

新建图片计划默认使用独立创艺坊 `gpt-image-2.6-sunburst` API，未指定后端时不再询问；用户明确选择时仍可使用宿主原生生图。先收齐本次全部集/段的配方与导入，再集中提交全部 ready 项，真实图片依赖就绪后立即解锁；下载/解码各2、登记1。视频四并发保持不变。使用独立图片 Key，真实供应商容量需按实际账户验证。见 [图片 API 用法](docs/IMAGE_API_USAGE.md) 和 [实施报告](docs/IMAGE_API_INTEGRATION_IMPLEMENTATION_REPORT.md)。

## 构建与本地运行

需要 Node.js 24+。在本项目执行：

```powershell
npm ci --ignore-scripts
npm run check
node .\dist\cli\main.js --help
```

依赖固定版本，缓存留在本项目 `.npm-cache`。程序不依赖 LibTV CLI、旧源码、旧 Skill 或旧登录状态，不创建全局 CLI 安装或 MCP 注册。视频提交/恢复使用独立 `%USERPROFILE%\.metasocli-runtime` 保存共享并发记录；开发测试注入临时运行目录。四份原 Skill 与新增旁白变体的正文位于 `skills/`，Codex 项目入口位于 `.agents/skills/`。本机另经用户授权添加了普通成品提示词与旁白的两个用户级入口；本版没有通用用户级 Skill 安装器。npm 包的唯一 bin 为 `metasocli`。

## 在 Codex 中使用 Skill

选择工作目录为 `E:\metasocli` 的本地任务，在输入框输入 `$metasocli-video-prompts` 可选择成品提示词入口；完整剧本使用 `$metasocli`。分段和参考图片技能也会随项目加载。技能入口会读取 `skills/` 下对应的完整说明。

例如，附上成品提示词文件后发送：

```text
$metasocli-video-prompts
读取附件中的全部成品提示词，故事项目使用 E:\metasocli\projects\我的视频。
按提示词准备参考图，保持每段原文、顺序和素材对应关系。
完成计划后先停下，展示生成参数和待提交的段落。
```

三个入口现在默认采用视频请求内启用 Context IR 的流程：准备素材和离线计划后停在视频提交前。后续可授权“按此计划生成这些段落，启用 Context IR，使用 MiniMax-H3、768P 并下载到故事项目”。授权当前范围及此模式后直接生成，不逐段再问。每段的视频请求明确发送 `context_ir_enabled:true`，不先创建独立 IR 任务；准备与计划不会联网生成。见 [当前流程说明](docs/INLINE_CONTEXT_IR_WORKFLOW.md)。

仓库内的五份入口随本仓库工作目录加载。为在 `mttest1` 等其他项目使用，2026-09-18 经用户明确授权，在 `C:\Users\Administrator\.codex\skills` 下另新增了 `metasocli-video-prompts`、`metasocli-video-prompts-旁白` 两份用户级入口。它们读取本项目的完整 Skill 正文，使用本机程序及已有旁白配置，不复制音频或凭据；其他三份仍是项目级技能，按正文相对路径读取即可。

用户级入口可在后续消息或新建任务中使用。若当前输入框列表未刷新，清空旧的技能名后重新输入；仍未出现时重启 Codex。新建视频故事既可使用 `E:\metasocli\projects/<故事名>`，也可由用户指定其他独立故事目录。入口依赖本机 `E:\metasocli` 安装，移动或重新安装后需同步更新。发现规则见 [Codex 官方技能文档](https://learn.chatgpt.com/docs/build-skills)。

需要 jianc 式资产图时使用独立入口 [metasoclitk](skills/metasoclitk/SKILL.md)：

```text
$metasoclitk
这里粘贴完整的视频提示词，或指定提示词文件和独立故事目录。
```

`$metasocli`、`$metasoclitk` 和 UI 的 `$yiciyuang2`（手打 `$yiciyuang2.5cli`）均在撰写新人物首份提示词时使用 3:4 白底竖幅。上排是正面和左侧 90° 头肩照，下排是无头正面、无头左侧和带完整后脑的背面。一次请求一张图，人物身份与造型按当前故事准备。已指定的排版参考图可随第一次请求发送，人物提示词分别列出要沿用的摆位、目标衣装和道具。[五视图首稿构图](skills/metasocli-reference-images/references/portrait-layout.md)

`$metasoclitk` 复用普通成品提示词入口，在新技能内部用半写实奇幻CG设计板规则完全替换原人物、场景、道具的模板读取与配方组装：人物为 1536×2048 白底竖幅，上排两张头肩肖像，下排正侧短颈衣装及完整背面；场景为全景、4或8处细节、六类资料及空间机位示意；道具为三分之四主图、结构视图、材质及使用关系。每项直接使用新配方生成，不先画旧类型再转换。完整规则保存在本包，jianc 风格只在 metasoclitk 入口使用。默认不自动附加旁白；明确要求统一旁白时复用原旁白规则。图片仍使用 gpt-image-2.6-sunburst API/all-ready，视频仍使用 H3 inline Context IR 和最多4段持续补位；生成授权与恢复规则不变。

`metasoclitk` 是原有五份项目入口之外的新增入口，项目发现目录为 `.agents/skills/metasoclitk/`。本机跨项目入口单独安装到 `C:\Users\Administrator\.codex\skills\metasoclitk/`，读取本包正文及模板，不复制凭据或业务图片。迁移到其他设备时需将入口指向实际安装目录；Git克隆不会自动安装用户级入口。新设备及已有设备按 [metasoclitk 安装与升级](docs/METASOCLITK_DEPLOYMENT.md) 获取包含本技能的提交、构建并验证。安装验证不包含付费生图或视频效果验收。

需要统一旁白声线时使用独立变体，原入口保持原样：

```text
$metasocli-video-prompts-旁白
这里直接粘贴完整的视频提示词
```

该入口逐段、逐镜头检查声音归属，仅在明确需要叙述性画外旁白的段绑定指定音频；纯对白、环境声及静默段不绑定。混合段的角色对白保留各自声线与口型，原参考图及顺序不变。默认使用此安装 `.local/narration/default.mp3` 中用户选定的音频副本，按固定哈希校验；不需要每次重新附录音。文件缺失会明确报错。个人音频不进入 Git/npm，复制或重新安装项目后需要配置该音频。

音频只参考音色、语气、咬字、节奏与情绪，不复述示例台词、不把整条 MP3 铺到视频中。未授权包含 IR 的视频生成时，完成音频登记、参考图与本地计划后暂停。完整提示词、技术旁白说明、图片和音频一并进入启用 IR 的视频请求，不改原旁白 cues。详见 [旁白 Skill](skills/metasocli-video-prompts-旁白/SKILL.md) 与 [音频草稿契约](docs/INPUT_FORMAT.md#可选的统一旁白参考)。

两个成品提示词入口及剧本入口共同调用 [metasocli-reference-images](skills/metasocli-reference-images/SKILL.md)，不必另发一次生图指令。该图片 Skill 已独立带入完整的人物多视图板、场景空间结构板、道具结构材质板和单幅首帧模板：先保存本次全部范围的完整配方，默认通过 api 集中执行；仅在用户明确选择时使用 built_in。保存展示首次图片并登记。人物按一人一套造型建立身份，图片仅分配给需要它的段；已登记且哈希一致的素材直接复用。用户明确提供的已有图片不因模板升级而自动重画。

在本仓库也可单独调用 `$metasocli-reference-images`，指定已有故事目录和需要准备的素材；它会先核对上游图片请求和状态，不生成视频。跨项目使用上述两个用户级视频入口时，会按链接读取同一套图片技能和模板，无需再安装旧图片 Skill。模板与校验器均在本项目内，运行不依赖 LibTV。

图片交接校验器使用 Python 3.10+ 标准库，检查素材/段落分配、完整配方传递、文件哈希和暂存路径；它不做视觉评分或保证出图外观。先 `npm run build`，再 `npm run test:image-skill` 可运行离线交接及 CLI 登记/计划检查；Node CLI 本身不依赖 Python。没有生成新图片或提交视频的测试，不等于真实图片/视频效果验收。

未指定图片后端时按默认 `gpt-image-2.6-sunburst` API 准备，使用 `all-ready`；图片 Key 未配置时完成离线图片计划并报告缺项，不自动切回宿主生图。默认后端不扩大付费授权，API 生成仍须在用户已授权的供应商与范围内执行；视频未授权时继续停在视频提交前。凭据配置及真实接口验收边界见 [图片 API 用法](docs/IMAGE_API_USAGE.md)。

## 两个离线入口

下面的演示只写本项目 `.work`；真实故事应使用独立目录。每条命令显式指定 `--root`，不会自动寻找附近项目。

```powershell
$cli = 'E:\metasocli\dist\cli\main.js'
$story = 'E:\metasocli\.work\demo-finished'
node $cli init --root $story --name '成品提示词演示'
node $cli import --root $story --file E:\metasocli\examples\finished.txt --kind video-prompts --episode ep-1 --duration 12.378
$plan = node $cli plan --root $story --episode ep-1 --workflow h3-inline-ir | ConvertFrom-Json
$plan
node $cli status --root $story
node $cli doctor --root $story
```

剧本草稿入口支持分段、保留原文的摄影说明和图片配方：

```powershell
$story = 'E:\metasocli\.work\demo-script'
node $cli init --root $story --name '剧本演示'
node $cli import --root $story --draft E:\metasocli\examples\script.draft.json
node $cli plan --root $story --episode ep-script --workflow h3-inline-ir
```

[草稿契约与多图示例](docs/INPUT_FORMAT.md)说明来源范围、完整台词校验、图片配方及引用。CLI 直接读取 UTF-8 TXT/Markdown；不自动创作分镜或解析 DOCX/PDF。Skill 负责宿主中的内容编排与默认 API 图片准备。

省略 `--workflow` 也默认使用 `h3-inline-ir`，计划记录 `workflow.stage: inline-video` 和每段 `contextIr:true`。历史清单、计划和任务不自动修改；即使旧清单写 false，重新 plan 得到的实际请求也明确为 true。不要手改旧计划的开关或哈希；已有任务用 resume，新的生成对原始集重新 plan。

## 素材与 H3 计划

先在草稿中声明配方。`assets register --root <story> --id <asset-id> --file <image>` 将图片独立复制并登记哈希。原生生图文件加 `--provenance imagegen`；已有文件默认 user。`--url <https-url>` 会下载并核验图片，保存本地副本，提交前再次核对远端字节；不会自动上传到任何云存储。

支持 PNG/JPEG/WebP。`assets list --root <story>` 显示 missing/ready/changed。缺图或哈希变化必须登记恢复后重新计划；程序不静默降级为文字生成。

第一版请求支持文字、单首帧、多参考图。固定 MiniMax-H3，实际请求时长为 4–15 秒整数，768P/2K，最多 9 张参考图；首帧不能与参考图混合，实际比例为 adaptive。导入草稿和 `--duration` 可填写原始小数目标：`12.378` 自动请求 13 秒、`6.666`/`6.963` 自动请求 7 秒，计划保留 `targetDurationSeconds` 供核对。整数输入不新增字段。正常向上取整不需要逐段确认，不改原文、图片、旁白范围或音频，也不在出片后自动裁剪；H3 请求只收到整数 `duration`。新视频计划的 Context IR 明确为 true；水印仍默认 false。计划同时记录请求字节数、原文和渲染哈希、配方与图片哈希、引用顺序。7000 字符或 64 MiB 请求上限超出时拒绝，不截断。[契约依据与真实验收范围](docs/METASO_CONTRACT.md)

旁白扩展支持每段一份 MP3/PCM 或浮点 WAV 参考音频，2–15 秒、最多 15 MiB。与普通参考图一同提交原生 `reference_audio`，保留原图片顺序；不能与首帧混用。音频登记沿用 `assets register`，`kind: narration` 须先在草稿中声明。文件变化、缺失或不满足格式时阻止计划，不静默退回只有文字的旁白描述。请求音频传输及真实声线效果尚未进行付费验收。

## 授权后的生成与恢复

三个视频 Skill（普通、旁白、metasoclitk）共用 `video run`。例如，已授权的假故事有序选段可用 `node $cli video run --root $story --selection $selectionFile --confirm` 一次执行；省略 confirm 只本地准备。JSON 给出 batchId、scopeHash、实际集段与计数。已有准确批次按 `node $cli video run --root $story --batch $batchId --confirm` 恢复。程序持续补位、查询、下载并返回已校验的 MP4 路径。重复同一批次沿用原任务。单独重建交付用同一命令省略 `--confirm`；明确要求音视频全片解码时另加 `--verify-av`。[范围授权与一次宿主调用示例](docs/VIDEO_EXECUTE.md)

已选本机图片时，只需说“把薇拉的资产图换成这张”。三个视频入口默认让原资产 ID 的所有引用采用选图，沿用原提示词和配方。即使选图已经登记在另一个 ID 下，目标唯一就只对原 ID 执行一次 `assets register`，在同一次本地调用中核对 SHA-256、校验并返回回执。只改指定镜头或另需导出图库时，说明所需范围即可。若同时授权了指定段的视频，先登记再冻结新版批次。[纯换图范围与来源](skills/metasocli-reference-images/references/selected-local-image.md)

本次开发未执行下面的付费命令。只有用户明确授权当前范围及包含 IR 的视频模式后才运行；`METASO_API_KEY` 必须是 Metaso 的 Key，不与 MiniMax 官方 Key 混用。客户端只创建视频任务，其真实 POST 请求体明确包含 `context_ir_enabled:true`，不预先调用独立 IR。

Windows 本地开发也支持将现有 Key 用当前 Windows 用户的 DPAPI 加密，保存在此安装的 `.local/metaso-credentials.json`。该目录被 Git 忽略，npm 包不包含它；不写用户环境变量、全局配置或旧项目。CLI 自动读取这份凭据，显式设置的 `METASO_API_KEY` 优先。复制安装目录到其他机器或 Windows 用户后须重新连接。

```powershell
node .\scripts\connect-local.mjs
# 在浏览器打开命令输出的本机 URL，粘贴现有 Metaso Key 并保存。
# 页面仅监听 127.0.0.1，保存后自动退出；10 分钟未完成则超时。
node .\dist\cli\main.js auth status
```

`auth status` 只报告是否配置及来源，不输出密钥，不代表远端认证或生成已经验证。连接页只保存已有凭据，不新建供应商密钥，也不生成视频。远端凭据解密需要启动 Windows 自带 PowerShell；受限沙箱若禁止子进程，应使用进程环境变量或在普通本机终端运行。

```powershell
# 用户授权后，使用上文生成的 true 计划直接提交。
node $cli generate --root $story --plan $plan.planId --confirm
```

段 ID 从计划读取，示例单段导入为 `s1`。CLI 在联网前检查所选段全部为 `contextIr:true`，false 计划返回 `INLINE_IR_REQUIRED`，需重新 plan；已经提交的旧任务使用 resume。当前内联模式没有单独的增强文本审阅步骤，不能声称生成前已经核对服务端内部改写。接口不要求回传这个开关，程序不会伪造响应里的 true，也不会因缺少字段重新生成。

单段/旧兼容 `generate` 仍顺序处理计划各段，提交后有界查询并下载；`--segment <id>` 限定单段，`--submit-only` 只提交。这些入口与批次共用最多4个生成占位；需要持续补位时使用下文批次命令。`--max-polls` 默认 60（上限 720），`--poll-ms` 默认 5000。达到轮询限额保留原任务，不判定远端失败。CLI 退出后远端任务可能继续；本地没有常驻服务。

## 四并发持续补位

三个项目内入口 Skill 均使用批次流程。素材准备完成后，离线冻结选定范围；未授权生成时在此暂停。下列 plan/status 命令不付费、不读取 Key。选择参数三选一，`--episodes` 的集顺序和每集原段序决定派发顺序，数量不限于8段：

```powershell
$cli = 'E:\metasocli\dist\cli\main.js'
$story = 'E:\metasocli\projects\我的视频'
$batch = node $cli batch plan --root $story --episodes ep-1,ep-2,ep-3 --concurrency 4 | ConvertFrom-Json
$batch.summary
$batchId = $batch.plan.batchId
node $cli batch status --root $story --batch $batchId
# 只有用户已明确授权以上范围及包含 IR 的视频模式后执行：
node $cli batch run --root $story --batch $batchId --confirm
# 中断、轮询预算用完或下载失败后，恢复同一批次：
node $cli batch resume --root $story --batch $batchId
```

`batch plan --selection <selection.json>` 用于部分段，也适用于一个技术 episodeId 内含多个剧情集的故事，数组决定顺序，集/段不能重复：

```json
{"schemaVersion":1,"episodes":[{"episodeId":"ep-1","segmentIds":["s3","s4"]},{"episodeId":"ep-2","segmentIds":["s1"]}]}
```

`batch plan --all-episodes` 按故事清单顺序选原始集。若存在独立 IR 操作历史或可识别的派生来源，返回 `BATCH_ORIGINALS_AMBIGUOUS`，要求改用显式范围；不按 `-ir` 文件名猜测、拆写故事或自动叠加增强。

所有项目在同一 runtime 合计最多4个当前已知有效占位；每个项目 concurrency=1–4 是附加上限。每个批次保存不可变计划哈希、请求及素材指纹、范围和运行授权。默认最多4个生成名额，可设置1—4。4个创建请求可同时在途；task_id 仅代表已受理，正常queued/running和活跃owner的submitting继续占位。按[R3默认策略](docs/VIDEO_CAPACITY_POLICY.md)自动释放/恢复容量，落盘后补下一段；异常未知释放后远端真实任务数可能超过4，找回活跃证据即恢复计数并暂停新增。下载另有最多2个并发，慢下载和下载失败不堵塞生成补位；输出仍为 `outputs/<episodeId>/<segmentId>-<operationId>.mp4`。

`batch run --confirm` 将授权绑定该批次哈希；`batch resume` 只能使用已保存授权，**允许继续范围内尚未提交的段**。旧 `resume --operation`、status、download 始终不创建任务。批次会接回已有 task_id，重建缺失的批次任务链接，复用通过文件/回执检查的成片。本故事已释放的旧未知不阻止其他授权输入，同一输入仍禁止自动重发，已知任务继续查询和下载；失败段不自动重做。只有明确未受理且无任何任务 ID 的429可自动重试，每段最多2次、批次累计等待最多60000ms，预算/每次尝试在新 POST 前保存；遵守更长 Retry-After 时超出预算则暂停。超时、5xx、矛盾回包绝不自动重发，401/402/403停止新增。POST 响应上限120秒、GET30秒，延长超时不代表幂等保证。

`batch run/resume` 的 `--max-polls 60 --poll-ms 5000` 仅查询当前故事；`--scheduler-wait-ms 30000`（0–300000）等待同故事运行权，不串行化不同故事。共享容量不足时新增 `--capacity-wait-ms 30000 --capacity-poll-ms 250`（范围0–300000和10–60000），有界等待后保存 pending/paused，原 batch resume 可继续。普通新建在同故事批次期间返回 SCHEDULER_BUSY；空位不足返回 CAPACITY_FULL。详见 [项目隔离与冷切换](docs/PROJECT_ISOLATION.md)。

共享目录默认 `%USERPROFILE%\.metasocli-runtime`，可用 `METASO_RUNTIME_DIR` 或 `--runtime-dir <path>` 注入**同一个**安装运行目录；测试用临时目录。历史已知项目可先 `batch register --root <story>`，只将已有任务登记到共享名额，不联网创建。登记与同步只扫描当前项目，其他项目保留为共享快照，不打开其目录。batch status 的 capacity 明确区分当前故事和其他故事的占位。Windows 同一目录的不同大小写统一为一个身份，兼容旧 ledger 的写法；不同目录不能共用项目或操作身份。它不能发现未登记的其他项目，也不能控制网页、旧程序或其他电脑的调用；4是本地上限，真实账户额度和并发仍待授权验收。

已完成项目归档：先确认生成终态并运行 `batch register --root <story>`，再移动完整项目目录。其他项目只使用共享终态快照，不依赖旧路径，旧 retiredAt 字段仍兼容。活动/未知项目缺目录而无法核实时，按R3在可信共享账本中释放对应容量，保留原路径/ID和错误；其他项目可使用空位。四个名额全被占用时仅新增视频等待，图片/离线准备/原结果恢复不停止。原项目须恢复原路径再核验任务；另一实际目录不能冒用 UUID。不得删除 ledger、锁、未知记录或伪造终态释放名额。

批次位于 `.metasocli/batches/<batchId>/{plan,run}.json`；共享 `video-ledger.json` 只做预留与索引，单段 Job/receipt 是恢复依据。提交和查询不持有长项目锁，下载仅持本任务锁；固定共享锁→短项目写锁顺序，网络、轮询等待和下载流在状态锁外执行。异常退出不清空账本、任务或错误；下次正式执行按R3自动处理容量。记录与轨迹见 [实施报告](docs/VIDEO_BATCH_CONCURRENCY_IMPLEMENTATION_REPORT.md)。

```text
status      --root <story>                           本地只读，不需要 Key
status      --root <story> --operation <id> --remote  只查询选定任务；IR 可保存文本，不下载视频、不创建任务
resume      --root <story> --operation <id>          按 ID 恢复 IR 或视频，不创建下一阶段
download    --root <story> --operation <id>          仅查询并恢复原视频任务下载，拒绝 IR
download    --root <story> --operation <id> --redownload-missing
```

提交前先落盘 prepared/submitting 请求记录及共享预留，取得 taskId 后先保存独立回执。同一请求重复执行复用已有操作；单段命令不自动重试创建，批次只有上述明确拒绝的429例外。本地哈希不代表服务端幂等。

新流程的任务与回执继续位于 `.metasocli/jobs/` 和 `.metasocli/receipts/`。历史独立 IR 数据位于 `.metasocli/context-ir/`，本地 status 仍列 `contextIrOperations`，可以按原 ID 恢复。视频未知的本地容量与业务结果分开；自动释放不构成重试授权，同输入防重及一次性显式授权保留。图片及独立IR仍沿用原规则。

旧独立 IR 文本命令和底层兼容模块仍保留，历史结构见 [原独立流程记录](docs/CONTEXT_IR_WORKFLOW.md)。当前 Skill 不走该链，CLI 也不接受 false 的派生计划新建视频；不要绕过 CLI 或把旧增强文本自动叠加一次 IR。

- `submit_unknown`：可能已被接受，默认不自动重发。找回原结果时，核实原 taskId 后 `attach-task --root <story> --operation <id> --task <task-id> --confirm-task-link` 再 resume。用户明确授权该段一次新生成时可用本地 operationId 执行正式重试，无需缺失的远端 ID；旧未知记录保留，容量按R3独立处理，可能重复计费，详见 [一次性显式重试](docs/VIDEO_UNKNOWN_RETRY.md)。CLI 无法替供应商证明原任务归属。
- `query_unknown`：保留已脱敏响应证据和原 taskId，随后再查。未知状态、缺失结果地址或错误响应不会当作 queued/success。
- `generated` 加下载错误：只恢复下载。MP4 经流式大小限制、容器/时长/尺寸及 SHA-256 检查后原子保存；落盘回执允许恢复“已重命名但最终状态未写入”。校验不等于完整解码或视觉质量保证。
- `failed/cancelled`：默认不再次提交。主动重生成必须指定单段和 `--retry-of <latest-operation-id>`，形成独立尝试；当前 true 请求继续使用同一 true 计划。旧 false 请求切换模式要创建新计划，并明确这是新请求。未知视频的新尝试另需 `--accept-unknown-result --confirm`，仅限无 taskId 的最新操作。
- 进程锁只在同一主机、原 PID 已不存在且记录完整时恢复。活进程或不明锁不按等待时长强删。损坏锁/中断的 recovery.lock 保留供人工检查。

JSON 是默认输出，`--json` 可选。退出码：0 已完成本次动作；1 参数、契约或本地错误；2 任务失败、未知、轮询限额或下载未完成。日志不输出密钥、认证头或完整签名链接。故事清单中的输入 URL 是本地私有数据，勿提交真实故事目录。

## 验证及边界

`npm run check` 执行构建和假客户端/临时文件测试，测试默认封锁真实 fetch。详见 [交付验证记录](docs/VERIFICATION.md)。真实文字、首帧、多图生成与 URL/Data URL 接受情况仍需凭据、明确授权和预算另行验收。

进程中断验证：先构建，再执行 `npm run test:process`。Windows 临时安装隔离验证：`./scripts/package-smoke.ps1`，需要已填充的本项目 npm 缓存。两项均使用假客户端或本地包，不调用视频生成。

尾帧、参考视频、多音频或角色对白声线配置、完整旧项目转换、DOCX/PDF 解析、用户级 Skill 安装器、MCP 和常驻后台服务未开放。新项目只单向复制明确提供的原文、图片或旁白录音；不接管旧目录、旧命令或账户。

设计与来源：[AGENTS.md](AGENTS.md)、[ARCHITECTURE.md](docs/ARCHITECTURE.md)、[源码复制记录](docs/SOURCE_MANIFEST.json)、[移植说明](docs/MIGRATION_NOTES.md)。

## 图片 API 全量启动

所有准备和 plan 均离线。以下 run 只在获得独立图片供应商及冻结范围的明确授权后执行；本次实施没有授权真实生成。

```powershell
node .\dist\cli\main.js images plan --root <story> --episodes ep-1,ep-2 --profile .\examples\image-provider.json --submission-mode all-ready
node .\dist\cli\main.js images run --root <story> --plan <imagePlanId> --confirm
node .\dist\cli\main.js images status --root <story> --plan <imagePlanId>
node .\dist\cli\main.js images resume --root <story> --plan <imagePlanId>
node .\dist\cli\main.js images recover --root <story> --operation <operationId>
```

images resume 可继续原授权内未提交项；recover 只恢复原结果，不创建。未知同步请求不重发，不虚构 task_id 查询。200 请求实际到达的离线验收不代表供应商可接收200并发。凭据、返回索引、人工处理及规格/磁盘限制见 [完整说明](docs/IMAGE_API_USAGE.md)。新测试命令：`npm run test:image-api`、`npm run test:image-api:process`。

### 无远端 ID 的视频显式重试

当前用户明确授权某段一次新尝试后，选择其本地 operationId：

```text
node E:\metasocli\dist\cli\main.js batch retry --root <story> --batch <batchId> --operation <oldLocalOperationId> --confirm --accept-unknown-result
node E:\metasocli\dist\cli\main.js generate --root <story> --plan <planId> --segment <segmentId> --retry-of <oldLocalOperationId> --confirm --accept-unknown-result
```

旧请求可能受理并重复计费；旧未知记录保留，本地容量按R3自动处理；重复上述同一命令只沿用一个稳定新尝试。waiting_capacity 表示待空位，不是失败或已生成。完整状态、四并发衔接与范围约束见 [视频显式重试](docs/VIDEO_UNKNOWN_RETRY.md)，另一设备版本要求见 [修复构建部署](docs/NEW_DEVICE_RETRY_BUILD.md)。
# 图片固定准备/结果交接增量（2026-11-02）

本地开发入口新增 `images prepare --root <story> --batch <image-batch.json>` 与 `images collect --root <story> --preparation <id>`，原 `images run/status/resume/retry` 可加 `--summary`。完整命令、清单与恢复说明见 [图片 API 用法](docs/IMAGE_API_USAGE.md#固定准备与结果收集2026-11-02)。prepare/collect 只做本地校验和证据交接，不发起网络或收费调用；运行仍沿用原授权。旧故事与旧正式计划无需迁移，原命令继续可用。

## 指定段提示词替换

已确定完整新稿时：

```text
node dist/cli/main.js prompts replace --root <story> --episode <原集ID> --segment <原段ID> --file <完整新稿.txt>
```

三个成品入口共用[一次本地替换](docs/PROMPT_REPLACEMENT.md)，核验紧凑回执后结束。仅支持现有 video-prompts；保留资产、引用顺序、时长和其他段正文，内部调整本集源文位置及必要旁白 cues。支持原始文件 SHA-256、旧正文哈希并发保护、显式旁白映射和幂等恢复；不加载凭据或读媒体，不联网、不生成、不导出。旧未提交计划需重新冻结；已受理任务仍用原 taskId 恢复。

## 固定视频入口 video run

已就绪的选段使用一次正式调用：`node dist/cli/main.js video run --root <story> --selection <selection.json> --confirm`。整集可换为 `--episodes <有序集ID>`，恢复使用 `--batch <准确batchId>`；三个范围互斥。不加 confirm 仅本地准备/状态/交付。它核对冻结范围后调用原 video execute，保留四生成/两下载、原任务恢复和未知不重发规则；旧 video execute 的 expect-scope 要求不变。完整命令、共享 Skill 样例与授权范围见 [视频执行](docs/VIDEO_EXECUTE.md#固定视频入口)。

回执含批次/段/原任务身份、正式输出文件及 SHA-256、阶段计时。复用成片标记 reused；partial 或 delivery_incomplete 不冒充完成。先换图/换稿时分别核验原固定入口回执再运行视频；纯替换到此结束。本功能离线测试不等于供应商真实生成验收。

## R3 视频容量与离线验收

三个入口继续使用一次 `video run`。无需额外清理命令或重复确认；正式执行自动检查实际占位、按项处理失败、优先补齐当前批次，并按原任务号收取迟到结果。只读和无确认准备不释放、不迁移、不联网。规则、v2冷迁移及回退边界见 [视频容量默认策略](docs/VIDEO_CAPACITY_POLICY.md)。

```text
npm run test:video-capacity
npm run test:video-capacity:process
node scripts/video-capacity-benchmark.mjs <保留的基线源码及dist目录> 3
```

这些命令使用隔离夹具和假客户端；不证明真实供应商容量、网络或收费生成已验收。
## 创艺坊 Seedance 2.5 视频

在独立故事对话中输入 `$yiciyuang2.5cli 按这份剧本准备第1到3集`。这个入口保留剧本原文、图片配方和分镜图序，每段准备 5–30 秒、最多 30 图、10 音频、10 参考视频。运行 `seedance checklist --root <故事> --episode <集ID>` 可查看逐段的目标和实际秒数、素材顺序、文件哈希和缺项。

想生成时手打 `$ycy480sd2.5 生成第2集第3、5段` 或 `$ycy720sd2.5 生成第3集`。也可以先发型号，再在同一故事对话中指定生成范围。安装及使用见 [Skill 执行约定](docs/SEEDANCE_SKILL.md)。

以下是在安装根运行的 CLI 示例。省略 `--confirm` 只生成本地计划或核对已有结果。

```powershell
node dist/cli/main.js video run --root D:\stories\demo --episodes ep-3,ep-4 --model seedance-2.5-i30-a10-v10-noface-v2-720p
node dist/cli/main.js video run --root D:\stories\demo --selection D:\stories\selected.json --model seedance-2.5-i30-a10-v10-noface-v2-480p
node dist/cli/main.js video run --root D:\stories\demo --batch <已授权的批次ID> --confirm
node dist/cli/main.js resume --root D:\stories\demo --operation <仅需收片的操作ID>
```

既有故事的图、首帧和旁白绑定可直接使用。为 16–30 秒或新增素材的分镜在导入稿该段加入 `seedance`，使用原有 `duration` 记录目标秒数。小数向上取整，实际生成时长须为 5–30 秒。一个新增绑定的例子如下，sha256 需替换为该文件的实际字节哈希。

```json
{"seedance":{"ratio":"9:16","requireAudio":true,"assets":[
  {"role":"reference_audio","path":"assets/voice.wav","sha256":"<64位SHA-256>","mime":"audio/wav"},
  {"role":"reference_video","path":"assets/motion.mp4","sha256":"<64位SHA-256>","mime":"video/mp4"}
]}}
```

素材路径相对于故事根，使用正斜杠。普通参考图使用 `reference_image`，可接 JPG/PNG。项目登记图片按分镜绑定顺序在前，额外绑定图片在后。提示词使用 `{{ref:资产ID}}` 或显式 `@图1`。旧式独立图序行如“素材绑定：参考图1、参考图2”会转换，人物台词里的“参考图1”保留原文。首尾帧用 `first_frame` 和 `last_frame`，尾帧需要首帧。

用 `$ycy480sd2.5` 或 `$ycy720sd2.5` 点名生成时，程序按文件 SHA-256 复用同一故事的图片直链。缺直链的参考图和首尾帧自动上传至 `file.sang.pub` 的美图通道。程序匿名下载并核对原图后，将有序链接和提示词作为 JSON 交给创艺坊。预览、查单、收片均不触发图床上传。参考音频（WAV/MP3）和参考视频（MP4）可在绑定的 `url` 中提供公网 HTTPS 直链。所有绑定保留本机文件及其哈希。发布前使用 FFmpeg 解码视频，要求有声的段同时验证音轨。

视频凭据优先取 `METASOCLI_YICIYUANG_VIDEO_API_KEY`，否则复用本机创艺坊凭据。查询和下载使用原任务的 Key。默认 1 个生成名额，同一安装下两个型号共用额度；核实账户配额后可为新计划设置 `--concurrency 2`。正常每 10 秒查询。受理满 40 分钟仍在途时显示状态，继续按原 ID 查询。成片通过校验后存入故事的 `outputs/<集ID>/<段ID>-<操作ID>.mp4`。

单段 `status --operation` 查看回执，`resume --operation` 或 `download --operation` 恢复原任务。未知创建可在找回原任务号后使用 `attach-task --operation <操作ID> --task <原任务号> --confirm-task-link`。用户明确授权该段一次新的付费尝试时，使用 `video run --batch <批次ID> --retry-of <操作ID> --accept-unknown-result --confirm`；原单明确失败时省略 `--accept-unknown-result`。重复同一重试命令沿用同一后继操作。所有故事命令必须带 `--root`。

## 智赢 2.6 与 2.5

用 `$yingman2.5sd` 准备故事。`$zhiying2.6专线3（特价）-720p9:16(258)预览第17集` 可离线检查分镜和素材。只选型不创建，点名生成后按受理回执返回。`取回第17集` 按原平台和固定版号混收。见[四个完整口令、独立密钥、安装与使用](docs/ZHIYING.md)。

## 萤漫 Seedance 2.5

跨平台操作见[八个入口的生成、续发与取片](docs/VIDEO_RECOVERY.md)，包含临时选型失效、原单复用、智赢超价暂停和单次重试。

在独立故事中用 `$yingman2.5sd` 选择一次萤漫，随后可说“生成第一集第一段视频”或“取回第十六集第一、三段”。生成按分镜顺序逐段提交，最后一个任务号落盘即返回。普通取回每段只查最新版一轮，未取旧版会附上补取口令。`$ym2.5sd720p9:16` 选择按次的 `seedance-2.5-max`（5–30 秒，最多 20 图、5 音频、5 视频），`$ym2.5sd720p9:16:s` 选择按秒的 `guan-seedance-2.5`（4–30 秒，最多 30 图、10 音频、10 视频）。只选型号不创建视频。可直接说“$ym2.5sd720p9:16:s 生成第17集第5段视频”。安装、续发、多版选择和正式 MP4 路径见[萤漫操作说明](docs/YINGMAN.md)。

## 牛炸天 Wan 3 视频

复用 `$yingman2.5sd` 和已有牛炸天账号。`$nzt-wan3-720p9:16(68) 预览第17集` 检查短段，`$nzt-wan3-720p9:16(68) 生成第17集第5段视频` 仅提交点名的合规段。固定 720p 竖屏、5–15 秒，最多 10 图、5 音频、5 视频。超限不自动裁短、拆段、删素材或换型。按回执记录积分。中断后说“继续提交上次批次中剩余的段”。“取回第17集”按原单取最新版，点名版号可取历史版本。[操作说明](docs/YINGMAN.md#wan-3-短段)

## 牛炸天狗子 2.5

用 `$yingman2.5sd` 准备故事，再用 `$nzt2.5gouzi720pi9:16(398) 生成第1集第3段` 选择 720p 竖屏按条生成。口令中保留小写 `i`，型号为 `m-1b16a005c2`，支持 5–30 秒。旧小月和 TT 订单仍按原任务号取回，未发段须重新点名。只发口令仅选型。混用萤漫按次、按秒和狗子 2.5 后说“取回第1集”可按每段最新版取回，CLI 用 `seedance collect --root . --episodes ep-1`。沿用原牛炸天密钥，新设备可通过 `node scripts/connect-nzt-local.mjs` 在本机填写。详见[选型、素材与续收](docs/YINGMAN.md#狗子-25-与混合收片)和[旧版 TT 变更记录](docs/SE25TT.md)。
