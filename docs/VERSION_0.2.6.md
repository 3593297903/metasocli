# metasocli 0.2.6

2026-12-14 · [上一版 0.2.5](VERSION_0.2.5.md) · [操作说明](YINGMAN.md) · [TT 变更明细](SE25TT.md)

## 新增 TT 视频入口

用 `$yingman2.5sd` 准备故事、分镜和资产。已有故事复用原登记。明确选择 `$nzt2.5tt720p9:16(350)` 后，按点名范围用 `sd-2.5-fullblood` 生成 720p 竖屏视频。原目标 5–30 秒，向上取整，最多 30 张参考图、10 段参考音频和 10 段参考视频。口令中的 350 只作识别，按回执记录实际积分。原萤漫按次、按秒入口与默认选择保持不变。

- 上传前检查 TT 账号的型号能力，带素材时检查余额。按绑定顺序发送提示词与素材编号。同一故事、同一账号的同一文件经双向核验后可在 71 小时内复用。编号冲突时暂停相关段，其他段照常提交。
- 保存实发请求、幂等键和原任务号，受理后返回。冲突回执标为待查，禁止自动重发。明确失败和取消时显示脱敏原因。中断后可继续提交原批次未发段。
- 用“取回第 1 集”或“取回第 1 集第 3 段的第二版”按原平台、账号和操作取片。默认取最新版，提醒未取的旧版。时长偏差随片标注。校验通过的本地原片可直接复用。

## 从上一版升级

在原安装目录确认当前分支是 `codex/bootstrap-metasocli`、工作区干净、origin 指向本仓库。已有本地改动时先保留，避免覆盖。使用 Node.js 24+ 和原有 Codex CLI。

```powershell
git fetch origin tag v0.2.6
git merge --ff-only v0.2.6
npm ci --ignore-scripts
npm run build
node scripts/install-seedance-skills.mjs --repo --yingman
node scripts/install-seedance-skills.mjs --user --yingman
node dist/cli/main.js --version
node dist/cli/main.js yingman auth-status
node dist/cli/main.js nzt auth-status
```

逐行执行，遇到错误先检查原因。升级保留原故事、订单、成片、运行目录和本机凭据。TT 使用独立密钥，若显示未配置，执行 `node scripts/connect-nzt-local.mjs`，在该设备的本地页面填写。已有萤漫密钥继续使用。不要把密钥写入聊天或仓库。新开 Codex 对话加载更新后的入口。

## 验证与限制

TT 与萤漫共 173 项定向测试通过。模拟服务验证了素材顺序、编号冲突恢复、混合平台取片和 58 集 277 段中断续发。没有发起真实付费生成，实际可用性以账号和平台回执为准。

旧失败或取消任务仍可能计入已受理汇总，判断是否新增订单时请核对逐段状态和任务号。TT 上传前的格式检查比萤漫少，建议使用可正常打开的源文件。TT 本地原片若被其他文件替换，保留该文件并核对原单后再补取。平台未回显完整素材时，无法据此确认模型实际采用了每份素材。
