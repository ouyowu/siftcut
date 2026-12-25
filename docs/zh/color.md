# 一键调色（Log 还原 + 风格）

把 Log 素材（灰蒙蒙、发白的画面）还原成正常色彩，再叠一个风格，比如好莱坞电影感。SiftCut 为每种相机生成一个 `.cube` LUT，在达芬奇里套上就行，**原片不会被改动**。

## 流程

```bash
siftcut scan <素材文件夹>
siftcut color detect <素材文件夹>/.siftcut/manifest.json --look cinematic --lang zh
siftcut color apply  <素材文件夹>/.siftcut/manifest.json --lang zh
```

- `detect`：逐条判断素材是用哪种 Log 拍的，结果写进 `color.json`。
- `apply`：每种"相机格式 + 风格"组合生成一个 LUT，放在 `color/luts/`；再给每条素材出一张前后对比图，放在 `color/preview/`（左边原片，右边调色后）。
- 在达芬奇里：把 LUT 拷进 LUT 文件夹（项目设置 → 色彩管理 → 打开 LUT 文件夹 → 刷新），在调色页选中对应的素材，右键 → LUT → 选它。

## 全片调色统一

```bash
siftcut color balance <素材文件夹>      # 在 `color detect` 之后；最好在剪完（plan 或 montage）之后
```

不同相机、不同时段、不同设置拍出来的镜头颜色对不上。`balance` 测量剪辑里用到的每个镜头（取 3 张小图，先做 Log / HDR 转换，在线性光下计算），把它往**全片的中位值**拉一部分，而不是拉到绝对中性，这样整支片子原本偏暖的整体色调会保留：

- **颜色：** 取接近灰色的像素求平均（灰世界法，和 OpenCV 的 GrayworldWB 一样），用红/绿、蓝/绿的比值表示；往全片中位值纠正 70%，每个通道最多改 30%。接近灰色的像素太少的镜头不改颜色。
- **曝光：** 取亮度中位数，只纠正一半，最多 ⅔ 挡，因为阳光沙滩本来就该比咖啡馆亮。
- **夜景不提亮，日落不改色**（依据 `siftcut tag` 的标签）。

结果存在 `balance.json`，预览和审片页会自动用上。给剪辑软件的是每个镜头一个 LUT（转换 + 平衡 + 选定的风格），放在 `color/luts/balanced/`。平衡之前已经生成的审片副本不会重新生成；想在审片页看到平衡效果，删掉 `review/` 文件夹即可。

如果你自己调色、不想用烘焙好的 LUT，`siftcut export` 还会把平衡结果写成 ASC CDL：`color-balance.ccc`（每条素材一个校正，以文件名命名；大多数调色软件和 OpenColorIO 都能读）和 `color-balance.edl`（整条剪辑的 EDL，每个事件带 `*ASC_SOP`，在达芬奇里导入到时间线的片段上）。它只是每个通道的斜率（对 Rec.709 数值是 gain^(1/2.4)），所以要放在 Log / HDR 转换**之后**、风格之前的节点上。两个文件都用 OpenColorIO 和 OpenTimelineIO 的 EDL 读取器检查过；导入达芬奇还没测。

还没做：在真实素材，特别是 DJI HLG 素材上检查效果。

## 怎么判断是哪种 Log

按可信度从高到低：

1. **你指定的**：`--clip "C0001.MP4=sony-slog3-sgamut3cine"`（单条素材）
2. **文件自己写明的**：索尼会在文件和旁边的 `C0001M01.XML` 里写明伽马和色域；HLG、HDR10 会写在视频流的标记里
3. **按机型的规则**：`--camera "ILCE-7SM3=sony-slog3-sgamut3cine"`，同一台相机拍的素材都按这个处理
4. **看画面**：画面发灰、没有纯黑纯白、颜色淡的，并且同一台相机过半的片段都这样，才判为"像 Log"（普通片段里夹几段发灰的，当作画面本来就灰）。**这一条只用来提醒，不会自己决定是哪种 Log**，会让你指定。

规则会记在 `color.json` 里，下次运行不用重输。大疆、佳能、松下等相机，文件里通常不写明用的是哪种 Log，需要你按机型指定一次。

## 支持的格式

```bash
siftcut color profiles --lang zh
```

| 品牌 | 格式 | 方式 |
|---|---|---|
| 索尼 | S-Log3 / S-Gamut3.Cine、S-Log3 / S-Gamut3 | 公式 |
| 索尼 | S-Log2 | 需官方 LUT |
| 松下 | V-Log / V-Gamut | 公式 |
| 佳能 | Canon Log 3 / Cinema Gamut | 公式 |
| 佳能 | Canon Log 2 | 需官方 LUT |
| 富士 | F-Log、F-Log2 | 公式 |
| 尼康 | N-Log | 公式 |
| 苹果 | Apple Log（iPhone 15 Pro 及以后） | 公式 |
| 大疆 | D-Log / D-Gamut | 公式 |
| 大疆 | D-Log M | 需官方 LUT |
| ARRI | LogC3（EI 800）、LogC4 | 公式 |
| RED | Log3G10 / REDWideGamutRGB | 公式 |
| Blackmagic | Film 第 5 代 | 公式 |
| GoPro、Insta360 | Protune / I-Log | 需官方 LUT |
| 通用 | HLG 相机原片、调过色的 HLG、HDR10 / PQ | 公式 |

- **公式**：按厂商公开发表的数学公式换算，不依赖任何第三方 LUT。
- **需官方 LUT**：厂商没有公开公式（比如大疆 D-Log M），请到厂商官网下载官方的 Log 转 Rec.709 LUT，然后用 `--official-lut "dji-dlog-m=下载的文件.cube"` 告诉 SiftCut。SiftCut 先套官方 LUT，再叠你选的风格。
  大疆的文件即使用 D-Log M 拍，色彩标签也写 Rec.709，SiftCut 从文件里分不出来。某台相机的片段看着像 Log 时，`export` 每台相机提示一次，这些片段按原样显示，直到你说明是哪种，比如 `siftcut color detect <素材文件夹> --camera "DJI OsmoPocket3=dji-dlog-m" --official-lut "dji-dlog-m=<大疆的 LUT>.cube"`。

## 风格

```bash
siftcut color looks --lang zh
```

| id | 名称 | 效果 |
|---|---|---|
| `none` | 无风格 | 只做准确还原 |
| `cinematic` | 好莱坞电影感 | 电影感反差，暗部偏青、亮部和肤色偏暖，黑位略提 |
| `warm-film` | 温暖胶片 | 柔和反差、暖色、褪色黑位 |
| `clean` | 干净通透 | 略增反差和饱和度 |
| `vivid-travel` | 鲜艳旅拍 | 色彩浓郁，适合风景 |
| `moody-cool` | 冷调情绪 | 冷色、低饱和、暗部更深 |
| `bleach-bypass` | 漂白效果 | 低饱和、高反差 |

风格刻意做得比较克制：是给调色师的起点，不是成品。

## 准确度（照实说）

- 已用 colour-science 0.4.7（最常用的开源色彩科学库）核对：14 条曲线和 11 个色域矩阵全部一致（曲线差别在百万分之一以内；DJI D-Gamut、Blackmagic Wide Gamut 的矩阵差 0.02%，来自厂商公布矩阵的小数位）。也确认了每条曲线用"码值"还是"IRE"的约定是对的。见 `packages/core/test/color-reference.test.ts`。
- 曲线和色域都按厂商白皮书实现。测试检查了：18% 灰落在厂商公布的位置（S-Log3、V-Log、LogC3、F-Log、F-Log2、Log3G10 全部吻合）、编码和解码互逆、分段处连续、各色域的白点映射到白点。
- 用合成的 S-Log3 素材做了端到端测试：把普通画面编码成 S-Log3，存成 H.264，再用 SiftCut 的 LUT 还原，和原画面的平均差别不到 6/255。没调色的 Log 画面差别超过 15/255。
- **Log 转 Rec.709 没有唯一的"正确答案"。** 每家厂商的官方 LUT 都带有自己的影调曲线，SiftCut 对 Log 素材用统一的电影式高光压缩，并把 18% 灰放在 42%（HLG / HDR10 见下一节）。所以 SiftCut 的结果会和官方 LUT 接近，但不会一模一样。可以用下面的命令量一下差距：
  ```bash
  siftcut color lut --profile sony-slog3-sgamut3cine -o siftcut.cube
  siftcut color compare siftcut.cube 索尼官方.cube
  ```
- 真实素材只验证过大疆 Pocket 的 HLG（和一部成片、Apple VideoToolbox 对比；还没和达芬奇对比）。Log 素材还没在真实相机上验证过。上手的第一件事：用你自己的素材跑 `color apply`，看前后对比图，再和官方 LUT 比一比。
- "像 Log"的判断在 2026-12-25 重新定过：旧规则在 424 段有正常黑位或按普通颜色拍的素材（大疆、iPhone）里标了 383 段。现在只要有一处比任何公开 Log 曲线能记录的都暗，或有一处颜色很浓，就不算 Log。这 424 段单看每一段还剩 36 段误报（其中 35 段来自同一种相机），把同一台相机的片段放在一起看之后为 0；把其中 43 段换算成 S-Log3、LogC3、C-Log3、D-Log，仍能认出 42 或 43 段。真实的 Log 素材没有测过，D-Log M 也没有（公式未公开）。同一台相机既拍 Log 又拍普通颜色、Log 不过半时不会提示，请用 `--clip` 指定。以前做的项目要重跑一次 `siftcut color detect`。

## HLG / HDR10 的转换（和 Log 分开）

HLG 和 PQ 不走 Log 的曲线，代码在 `core/src/color/hdr.ts`：

| 格式 id | 用在 | 方法 |
|---|---|---|
| `hlg`（自动识别的默认） | HLG 相机原片 | 场景光 |
| `hlg-graded` | 调过色的 HLG | BT.2446-1 Method A |
| `pq` | HDR10 / PQ | BT.2446-1 Method A |

文件里看不出 HLG 有没有调过色，所以要自己指定：`--clip "成片.mov=hlg-graded"`，或按机型用 `--camera`。`scan` 测曝光时，HLG 一律按相机原片处理。

**场景光**：反 HLG OETF 得到场景光，转到 709，再用 BT.709 OETF。增益取自 BT.2408-9 第 5.1.4.1 节的示例（75% HLG = 100% SDR）。高光拐点用附录 5 的样条，按三个通道里最大的那个计算，再用同一比例缩放三个通道（附录 5 的 maxRGB），所以高光不容易偏色。

要说清楚的两点：
- BT.2408 的场景光是用来**和 SDR 摄像机匹配**的。一般的 SDR 输出，它更推荐显示光。我们按成片对比的结果选了场景光，不是因为标准推荐。
- BT.2408 没给场景光规定拐点。附录 5 的样条原本用在 PQ 信号上，用到 SDR 信号上是我们的做法。央视的参数（附录 8，75% → 90%）也试过，离成片更远。

**Method A**：先还原成显示光（HLG 包含 OOTF），再按报告的表 2、表 3 压到 SDR。高光层次多，但中间调暗（50% HLG 是 42.5%，场景光是 55.4%）；报告说它主要针对调过色的内容。

### 为什么默认用场景光

> **只在一部片子、一台相机上校准过（法会成片，大疆 Osmo Pocket），换素材要重新验证。**
> 参数是在这 46 个镜头上挑的，又在同样的镜头上打分，没有留出没参与挑选的镜头，有过度拟合的风险。

和法会成片比较，46 个镜头各取一个没有字幕的时刻。每个镜头在前后 2 帧里找边缘最吻合的一帧，匹配度都在 0.9 以上（有 26 个和按时间线算出的位置差了 1–2 帧）。表里是平均误差，越小越接近，亮度按 0–255 算：

| | 整体亮度 | 中间调 | 高光亮度 | 色相 | ΔE ITP | 最接近的镜头数 |
|---|---|---|---|---|---|---|
| 最早的转换（逐通道电影曲线） | 6.5 | 5.1 | 8.2 | 3.8° | 16.7 | 0 |
| Method A | 31.5 | 30.1 | 24.3 | 1.8° | 36.4 | 0 |
| 场景光，75→90%，逐通道拐点 | 14.7 | 14.5 | 10.9 | 2.6° | 19.3 | 0 |
| 场景光，75→90%，maxRGB | 17.6 | 17.2 | 9.9 | 1.8° | 19.1 | 3 |
| 场景光，75→100%，逐通道拐点 | 7.3 | 5.3 | 15.2 | 3.1° | 15.3 | 15 |
| **场景光，75→100%，maxRGB（采用）** | 10.8 | 9.8 | 8.9 | 1.8° | **13.0** | **28** |

- 只看 3 帧会选逐通道拐点；46 个镜头里 maxRGB 有 28 个最接近。提交 `ecd71e3` 里的数字没有对齐到帧（46 个里只有 20 个对上），以这张表为准，选择没有变。
- **整体仍比成片暗约 10。** 成片逐条调的曝光能解释镜头之间的差别（和亮度差的相关系数是 −0.81），但解释不了整体偏暗：按趋势线推算，成片曝光为 0 时，场景光仍暗 10.9。剩下的差距可能来自成片统一的调整（反差 +6、高光 −35、阴影 +6 等）和剪辑软件自己的 HLG 转换，没有拆开验证。
- **成片的参数代表谁的审美，还没有确认。** 48 条素材的反差、高光、饱和度等都一样，只有曝光不同，而且几乎由画面亮度决定（相关系数 −0.998）。
- 成片的高光本来就比较平，"更接近成片"不等于"高光细节最多"。

改了转换以后，重跑下面的命令（没采用的几种参数存成 LUT 放在 `<目录>/luts/` 里，会一起比较）：

```bash
npx tsx scripts/hdr-compare-film.ts --project <concat.json> --film <成片> --out <目录>
```

### 核对和限制

- `color-reference.test.ts` 用 colour-science 的 HLG、PQ、BT.709 曲线，加上按报告另写的 Method A 和拐点（`scripts/reference/hdr_to_sdr_refs.py`）逐点核对。Method A 的亮度曲线常数也对照过 libplacebo 的 `bt2446a` 源码（LGPL，没有引入代码）。
- 没有照抄 AndreGuo/MATLAB_utils 的 Method A：它处理 HLG 时漏了 OOTF。BBC 的 LUT 需要授权，没拿到，没有对照过。Method C 的高光会到 109%，放进 0–100% 的 LUT 里会截掉。
- BT.2020 → 709 是矩阵加截断。场景光下，很亮的高饱和颜色更容易有一个通道接近顶（0135 那帧 9.6% 的像素，Method A 是 4.6%）。PQ 超过 1000 尼特的部分会截掉。
- **对比图的左边是没转换的 HDR 信号，颜色本来就不准**，不要用它判断转换有没有偏色。

和其他转换、成片对比（参数见脚本开头；达芬奇的结果放进 `resolve-out/` 后会一起量化）：

```bash
npx tsx scripts/hdr-compare.ts --out <目录> --frame 名字=<素材>@<秒>
```

## 不做的事

- 不重新编码原片，只生成 LUT 和预览图。
- 不做逐镜头的自动白平衡和曝光匹配（以后可以加）。
- FCPXML 没法把 LUT 挂到达芬奇的素材上。在 Mac 上，`siftcut export` 会往达芬奇的脚本菜单里放一个脚本，点一下就套上还原用的 LUT（不带风格），见 [export.md](export.md)。带风格的 LUT 还是要手动套。
