# 用 AI 当导演（MCP）

AI 导演是默认的剪辑方式；不想用 AI 时，用规则版 `siftcut plan`。
SiftCut 自己不调用任何大模型：你在用的 AI 客户端（例如 Claude Code）决定留什么、怎么排、为什么；切点、停顿、时长由 SiftCut 计算和校验。

## 安装（Claude Code）

```sh
claude mcp add --scope user siftcut -- <仓库>/node_modules/.bin/tsx <仓库>/packages/cli/src/index.ts --mcp
```

上面这一行是从源码运行的写法：克隆仓库，在里面跑 `pnpm install`，再把 `<仓库>` 换成它的完整路径。SiftCut 没有上 npm registry，但如果你装的是发布包（用 `.tgz` 地址 `npm install -g`，见 [README](../../README.md#install)），命令就只是 `siftcut --mcp`：`claude mcp add --scope user siftcut -- siftcut --mcp`；下面的 JSON 配置里写 `"command": "siftcut", "args": ["--mcp"]`（应用找不到时，换成 `which siftcut` 打印出的完整路径）。`--scope user` 让它在所有文件夹里都能用。装好后重开 Claude Code，输入 `/mcp` 查看是否连上。更新 SiftCut 后要用 `/mcp` 重连（或重开）：正在运行的服务还是旧的工具。其他支持 MCP 的客户端，用同一条启动命令（stdio）。

## 安装混剪 skill（任何能读 skill 的客户端）

```sh
npx skills add ouyowu/siftcut
```

装上的是 `siftcut-vlog`：音乐混剪的步骤（scan → tag → music → montage → export），用 `siftcut` 命令行跑，不需要 MCP
服务。SiftCut 本身要先装好。

## 安装（Gemini CLI、Antigravity）

两者读同样的 JSON 配置。把 `<仓库>` 换成仓库的完整路径（不能写 `~`）：

```json
{
  "mcpServers": {
    "siftcut": { "command": "<仓库>/node_modules/.bin/tsx", "args": ["<仓库>/packages/cli/src/index.ts", "--mcp"] }
  }
}
```

- **Gemini CLI：** 加进 `~/.gemini/settings.json`（所有文件夹）或 `.gemini/settings.json`（单个项目），重开后输入 `/mcp` 查看。
- **Antigravity：** 智能体面板菜单 → MCP Servers → Manage MCP Servers → View raw config，加在里面。
- 如果启动不了，可能是应用找不到 Node：在这一项里加上 `"env": { "PATH": "/opt/homebrew/bin:/usr/bin:/bin" }`。

Gemini CLI 也可以自己写这一条（2026-12-27 用 0.73.0 试过，在临时文件夹里用项目范围：写出来的就是上面这一条）：

```sh
gemini mcp add --scope user siftcut <仓库>/node_modules/.bin/tsx <仓库>/packages/cli/src/index.ts --mcp
```

不加 `--scope user` 时，它写进当前文件夹的 `.gemini/settings.json`，在 Gemini 不信任的文件夹里会拒绝。Antigravity 的步骤来自它 2026 年 12 月的官方文档，还没有接 SiftCut 试过。也还没有在 Gemini CLI 里完整导演过一条片。

## 安装（Codex CLI）

```sh
codex mcp add siftcut -- <仓库>/node_modules/.bin/tsx <仓库>/packages/cli/src/index.ts --mcp
```

2026-12-27 用 codex-cli 0.178.0 试过：它回答 `Added global MCP server 'siftcut'.`，把这一条写进 `~/.codex/config.toml` 的 `[mcp_servers.siftcut]`，`codex mcp list` 显示为 enabled。还没有在 Codex 里完整导演过一条片。

## 使用

1. 先运行 `siftcut scan`、`transcribe`、`brief`。
2. 对 AI 说：“用 siftcut 把 `/完整路径/素材文件夹` 剪成粗剪。”
3. AI 逐条看素材（文字和联系表），存成 `summaries/<素材>.json`，同时更新可读的素材报告 `report.md`。每个镜头（场景）都打上标签：景别、主体、动作，写进报告和导出的 `decisions.md`，找空镜（B-roll）时用。
4. AI 根据小结排出整片，通过校验后写入 `cut_plan.json`。
5. 运行 `siftcut export <素材文件夹>`，看预览，或导入达芬奇。

想对比规则版：先把 AI 的 `cut_plan.json` 复制一份，再运行 `siftcut plan <素材文件夹> --force`。`export --plan <文件>` 可以导出任意一份，结果放在单独的文件夹里。

## 工具

AI 客户端会截短服务器的自我说明（Claude Code 只留前 2048 或 4096 个字符，看版本），所以那段话只列步骤。每一步的规则跟着素材一起给：`get_catalog` 开头是怎么给一趟旅行归类，`get_project` 开头是怎么过一遍素材，`get_plan_material` 开头是怎么搭整条片子，`get_montage` 和 `get_lessons` 也各有各的。

| 工具 | 作用 |
|---|---|
| `get_catalog` | 开剪之前看整趟旅行：每条素材的联系表和开头说的话（先跑 `siftcut catalog`；见 [series.md](series.md)） |
| `save_series_plan` | 校验并保存分集、分板块的方案；每集变成一个装链接的文件夹，带它的大纲 |
| `get_project` | 剪辑配方和素材清单 |
| `get_clip` | 一条素材的句子、停顿、画质和联系表图片；运行过 `siftcut review` 后，还有 `video`：这条素材的小审片副本的路径；运行过 `siftcut tag` 后，还有 `localTags`（本地模型在每一帧里看到什么）和 `unusableStretches`（误拍、失焦）和 `notUpright`（画面疑似横躺或倒着的段），供参考 |
| `save_clip_summary` | 保存一条素材的小结；每句话都要归为可用或不用，每个场景都要打一次镜头标签。因为画面不能用（误拍、失焦）而不用的部分标 `badFootage`，`decisions.md` 里就归为"素材有问题"，不会算成重录 |
| `get_plan_material` | 排整片用的材料：全部小结、重录排名、长停顿、你标记的停顿（会更新 `takes.json`） |
| `look` | 导演打算用的每一段，从第一帧到最后一帧各看四张图，一次最多 40 段。长素材的联系表好多秒才一张图，手挡住镜头、拍了五秒天空这种情况会藏在两张图之间 |
| `save_cut_plan` | 校验并写入 `cut_plan.json`；`checkOnly` 只校验不写入。保留的一段可以是几句话，也可以是一个起止时间：按原样播放这段画面，里面的句子和停顿都保留（vlog 用：保住一句话前后的画面，或者剪掉两句话之间失焦的那段）。起止点可以落在素材总结里已判为没用的噪声上，不能落在真台词中间。剪辑表没提到的可用素材会自动记为没选用，并在返回里点出其中最好的几条 |
| （`save_cut_plan` 里的）`cutaways` | 空镜：从某句保留的话开口的地方，或者从 `over.at`（这句话所在素材的秒数：说到那样东西的时刻；长句可以放好几个）开始，在第二条视频轨（V2）上放一个镜头（2–4 秒），只有画面，这句话的声音照常播放。同时在这里放一个蓝色标记，并列在 `decisions.md` 的"Suggested cutaways"里；可以在剪辑软件里挪动或删掉 |
| （`save_cut_plan` 里的）`titles`、`subtitles` | 压在保留句子上的字：地名卡（`place`）、这句话里说到的重点词（`emphasis`）或一句短评（`reaction`）。它们写进 FCPXML，能在剪辑软件里直接改字；也可以按 `titles.json` 自己渲染（见[字幕和花字](export.md#字幕和花字)）。`subtitles` 只放 whisper 听错的句子的改正文字；每句保留的话都会出字幕 |
| （`save_cut_plan` 里的）`zooms`、`captionStyle`、`titleSounds` | 你要热闹的台综剪法时才用：某一刻推近镜头、字幕上时间线并突出重点词、花字配你自己的音效（见[字幕和花字](export.md#字幕和花字)）。 |
| （`save_cut_plan` 的 keep 里的）`teaser` | 开头的片花镜头（用 start–end 区间）：去掉它自己的声音，片花下面放 `music.json`（`siftcut music`）里的歌，每个切点挪到最近的拍子上，镜头轮流缓推、缓拉，镜头之间和接第一句话时都用叠化 |
| （`save_cut_plan` 的 keep 里的）`muted` | 不带原声的镜头，可以放在成片任何位置（用 start–end 区间）：讲解之间的空镜、店的门头和商品。有 `music.json` 时，片花之后整片按顺序轮流垫着里面的歌，音量低 15 dB；有两首以上时，最后一首对齐片子结尾（片尾曲放在最后）。只有标了 `teaser` 的镜头才算片花，片花后面的 muted 镜头不算。连续 20 秒以上只有画面的地方，音乐会自己升上来 |
| （`save_cut_plan` 的 muted 或 teaser 镜头里的）`ambient` | 保留现场声，压在音乐下面（比音乐低 10 LU，只压不抬）：水声、海浪、鸟叫、市场。不加的话，muted 镜头除了音乐什么都听不到。OTIO 没有音量字段，所以那里不带这个声音 |
| （`save_cut_plan` 里的）`clips` | 一个素材文件夹剪成系列时，这一集用的片段。只有这些片段需要摘要、会列进“没用上”；保留的镜头和空镜都只能从里面选。单独一部片子不用填 |
| `get_cut` | 现在的剪辑表，和 `siftcut review` 里看到的一样：每句话的 key、状态（`state`）、理由、在粗剪里的位置、各遍 take（`takes`：每遍的素材、句子和分数）、从句子里剪掉的词（`cutOut`）、缩短过的停顿 |
| `edit_cut` | 只改一部分：删掉或拿回一句、剪掉或拿回一句话里的几个词（只支持中文，在短语之间下刀，见 `review.md`）、换一遍 take、挪一句话的位置、某个停顿留多长、标记已检查、在一句话上盖空镜或拿掉空镜。按顺序全部生效或全部不生效，不重剪整片，你在审片页的改动都保留 |

对 AI 说"把第三句挪到开头""那个停顿留长一点""把那句里报价的部分剪掉""开场换成第二遍"就行，它会先 `get_cut` 再 `edit_cut`。

### 混剪

配乐混剪（先跑 `siftcut tag` 和 `siftcut music`）：AI 检查规则剪出来的版本，替换不好的镜头。

| 工具 | 作用 |
|---|---|
| `make_montage` | 规则版混剪（同 `siftcut montage`）：最好的可用镜头卡在拍子上。只有明确要求时才覆盖已有的 cut_plan.json（会先备份） |
| `get_montage` | 按剪辑顺序列出每个镜头和本地模型看到的内容，以及整条混剪的联系表：一个镜头一格，每张 40 格。加上 `candidates: 1`、`2`……，就给一页没用上的可用镜头（候选）：每页 24 个，每个三张画面，让 AI 看着画面挑，而不是照分数挑。比片子里最短的位置还短的镜头不列；带 `doubt` 的只在没别的可用时才用，排在最后几页：几乎全黑、镜头猛甩，或画面可能横躺着 |
| `get_seams` | `siftcut export` 之后：预览片每个切点的图（一个切点一行），以及剪辑表标出的切点（跳切、同一段用了两次）。导演看完用 `edit_cut` / `replace_shots` 修，再请你导出一次，最多三轮。导出之后 `cut_plan.json` 又改过时会提醒 |
| `replace_shots` | 把某个位置换成别的镜头。长度和原位置一样，所以切点仍然卡拍。新镜头前后素材不够做叠化时改成硬切；竖屏版的画框放在新镜头正中。所有替换要么全部生效，要么全部不生效 |
| `get_lessons` | 片子剪完之后：用户改了什么（来自 `siftcut compare`）、已有的规则、被用户否掉的规则 |
| `save_lessons` | 保存给下一条同类片子用的规则，只存用户同意的；也用来停用旧规则。见 [compare.md](compare.md#经验规则) |

对 AI 说"检查一下混剪，把不好的镜头换掉"就行。一张联系表的开销和口播流程里一条素材的差不多，10 分钟混剪（约 200 个镜头，5 张）花不了多少。

- 工具只读取分析结果，只往工作目录里写：小结、报告、`takes.json`、剪辑表（替换时另存 `cut_plan.backup.json`）、分集方案和每集装链接的文件夹（`series/`），以及你同意的经验规则（`lessons.json`，在 `SIFTCUT_HOME` 里）。**不碰原片，不删除文件，也不运行导出。**
- **已有 `cut_plan.json` 时默认不替换。** AI 要先征得你同意，才能用 `replace` 替换。这一条靠 AI 遵守，程序没法确认你是否同意，所以请留意客户端的工具确认提示。旧的会存成 `cut_plan.backup.json`，只留上一份。
- **你标记的停顿优先**：同一处停顿以你的标记为准，AI 重写剪辑表时也会保留。AI 的标记带 `by: "director"`，每次保存都会换成新的。
- 素材重新转录后，句子或时间有变化的小结会失效，要重新看那条素材。
- 有任何问题时什么都不写，AI 会收到要改的地方。漏掉的句子、切进字里、播放半句都会被拦下。唯一的例外：start–end 区间可以在一句话中间的停顿处开始或结束，停顿之后的话就不要了（句尾的闲聊、在货架上翻找很久）。

## 隐私

原片不会发出去。转录文字、联系表缩略图、文件名、拍摄时间和配方会发给你用的 AI 客户端，由它的服务商处理。SiftCut 只把每条素材小审片副本（540p）的*路径*给客户端；能看视频的客户端（例如 Gemini CLI）可能会打开它、发给它的服务商，用来检查对焦、模糊和误拍。Claude Code 不会打开视频。

## 已知限制

- 说了什么，它只能从转录稿知道：转录错了可能会选错，拿不准的会标记复核。画面它看的是静帧（联系表、`look`、`get_seams`），不是动态视频，除非客户端能看审片副本。
- 没有说话的素材可以按联系表挑选，但还没有在真实的 vlog 或活动素材上验证。
- 还没有用 50–150 条素材测过速度和用量。
