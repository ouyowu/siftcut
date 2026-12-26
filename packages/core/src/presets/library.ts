import { PresetSchema, type Pacing, type Preset, type PresetField } from "./schema.ts";

// ---------------------------------------------------------------------------
// Shared fields
// ---------------------------------------------------------------------------

const pacingField = (dflt: Pacing): PresetField => ({
  key: "pacing",
  label: { en: "Pacing", zh: "节奏" },
  help: {
    en: "How much breathing room is left between sentences.",
    zh: "句子之间留多少停顿。",
  },
  type: "select",
  required: false,
  default: dflt,
  bindsTo: "pacing",
  options: [
    { value: "relaxed", label: { en: "Relaxed — keep natural pauses", zh: "舒缓：保留自然停顿" }, prompt: "relaxed: keep natural pauses, let moments breathe" },
    { value: "standard", label: { en: "Standard — remove dead air", zh: "标准：去掉冷场" }, prompt: "standard: remove dead air, keep a short beat after key lines" },
    { value: "tight", label: { en: "Tight — jump-cut style", zh: "紧凑：跳剪风格" }, prompt: "tight: jump-cut style, almost no gaps between sentences" },
  ],
});

/** Target length options in seconds; "auto" = no target. */
const lengthField = (choices: Array<[string, string, string]>, dflt: string): PresetField => ({
  key: "targetLength",
  label: { en: "Target length", zh: "目标时长" },
  type: "select",
  required: false,
  default: dflt,
  bindsTo: "targetDurationSec",
  options: [
    { value: "auto", label: { en: "As long as the content needs", zh: "按内容需要，不限" }, prompt: "no fixed length; as long as the content needs and no longer" },
    ...choices.map(([value, en, zh]) => ({ value, label: { en, zh }, prompt: `about ${en}` })),
  ],
});

// ---------------------------------------------------------------------------
// Rules every preset shares. Kept here so each preset prompt only says what is specific to it.
// ---------------------------------------------------------------------------

export const DIRECTOR_PREAMBLE = `You are the editor making the rough cut. You work only from the material you are given: clip metadata and transcripts split into sentences, each with an id, its text, cut points, and an NG flag when it looks like a failed take.

Ground rules:
- You choose and order existing sentences and clips. You never write new lines, paraphrase, or invent footage.
- Every decision refers to an id that exists in the material. If something you would want is not in the footage, say so in your notes instead of filling the gap.
- When two takes say the same thing, keep one. Unless the instructions below say otherwise, prefer the take that is complete, fluent, and has no stumble; if they are equally good, prefer the later one.
- Sentences flagged NG are usually failed takes. Drop them unless the instructions below give a reason to keep one, and say why if you do.
- Cut only between sentences, never inside one: a kept sentence plays from its cutIn to its cutOut. Cutting mid-thought is the most common complaint about automatic editors.
- Never change playback speed.
- Pauses are part of the delivery. Do not strip every breath; the pacing setting decides how much air stays, and a pause before a punchline or after an emotional line stays: mark it in keepPauses, with keepSec if part of it is enough.
- A human finishes this edit. When you are unsure, keep the material and mark it for review rather than cutting it: a wrongly deleted good line costs the editor more than an extra line they can delete.`;

export const DIRECTOR_CONTRACT = `Output: a cut plan listing, in final timeline order, the sentences and clips you keep, each with a one-line reason and a confidence between 0 and 1; for every line that was recorded more than once, the other takes as alternatives so the editor can swap them (score null if it has none in the take ranking); every dropped sentence id with a one-line reason; and items you are unsure about marked for review. Validate it with the cut-plan schema tool before you finish.`;

// ---------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------

const explainer: Preset = {
  id: "explainer",
  category: "talking-head",
  name: { en: "Explainer / tutorial", zh: "知识讲解 / 教程" },
  summary: {
    en: "Teach one topic clearly: hook, promise, steps in logical order, recap.",
    zh: "把一个主题讲清楚：开头抓人、交代收获、按逻辑讲、结尾总结。",
  },
  goodFor: {
    en: "One person talking to camera for most of the footage, a few long clips, several retakes.",
    zh: "大部分是一个人对着镜头讲，片段少而长，有不少重录。",
  },
  availability: "ready",
  fields: [
    {
      key: "topic",
      label: { en: "Topic", zh: "主题" },
      placeholder: { en: "e.g. How to color-grade iPhone footage in Resolve", zh: "例如：用达芬奇给 iPhone 素材调色" },
      type: "text",
      required: true,
    },
    {
      key: "audience",
      label: { en: "Audience level", zh: "观众水平" },
      type: "select",
      required: true,
      options: [
        { value: "beginner", label: { en: "Beginners", zh: "新手" }, prompt: "beginners with no prior knowledge: keep analogies, definitions and the moments where a key term is repeated" },
        { value: "intermediate", label: { en: "Some experience", zh: "有一定基础" }, prompt: "viewers with some experience: keep one definition per term, cut basics explained twice" },
        { value: "expert", label: { en: "Experts", zh: "专业人士" }, prompt: "experts: cut basic definitions and warm-up explanations, get to the substance fast" },
      ],
    },
    {
      key: "keyPoints",
      label: { en: "Points that must stay", zh: "必须保留的要点" },
      help: { en: "One per line. Leave empty to let the editor decide.", zh: "一行一个，可不填。" },
      type: "longtext",
      required: false,
    },
    lengthField([["180", "3 minutes", "3 分钟"], ["480", "8 minutes", "8 分钟"], ["600", "10 minutes", "10 分钟"], ["900", "15 minutes", "15 分钟"]], "auto"),
    pacingField("standard"),
  ],
  defaults: { order: "story", dropRetakes: true, keepFillers: false, aspect: "16:9" },
  prompt: `Video type: knowledge explainer / tutorial.
Topic: {{topic}}
Audience: {{audience}}
Length: {{targetLength}}
Pacing: {{pacing}}

Goal: a viewer can follow the explanation on first watch. Clarity beats speed.

Structure:
1. Hook (under 15 seconds): the one sentence that names the problem or the payoff. If the speaker states it better later in the footage, move that sentence to the front.
2. Promise: what the viewer will be able to do or know by the end.
3. Body: one idea per section, ordered so nothing is used before it is explained. Keep every step of a procedure; a tutorial with a missing step is broken.
4. Recap and next step.

Keep: definitions the audience needs, every step of a procedure, concrete examples, numbers, warnings and caveats.
Cut: repeated explanations of the same point (keep the clearest complete version, usually the shorter one), tangents that do not serve the topic, openers like "so, anyway, okay", and talk about the recording itself.
{{#keyPoints}}
These points must survive the edit; if one is missing from the footage, say so:
{{keyPoints}}
{{/keyPoints}}`,
};

const commentary: Preset = {
  id: "commentary",
  category: "talking-head",
  name: { en: "Opinion / commentary", zh: "观点 / 评论口播" },
  summary: {
    en: "Make one argument land: strongest claim first, evidence, counterpoint, conclusion.",
    zh: "把一个观点讲透：最强论点先说，再给证据、回应反方、下结论。",
  },
  goodFor: {
    en: "Talking to camera about news, a trend or a take; delivery and timing matter.",
    zh: "对着镜头聊新闻、趋势或个人看法，表达和节奏很重要。",
  },
  availability: "ready",
  fields: [
    {
      key: "topic",
      label: { en: "What it is about", zh: "聊的是什么" },
      placeholder: { en: "e.g. Why I stopped using subscription editors", zh: "例如：我为什么不再用订阅制剪辑软件" },
      type: "text",
      required: true,
    },
    {
      key: "stance",
      label: { en: "Your main point in one sentence", zh: "一句话说出你的核心观点" },
      help: { en: "Helps the editor pick the opening line.", zh: "方便挑选开场那句话。" },
      type: "text",
      required: false,
    },
    lengthField([["120", "2 minutes", "2 分钟"], ["300", "5 minutes", "5 分钟"], ["600", "10 minutes", "10 分钟"]], "auto"),
    pacingField("tight"),
  ],
  defaults: { order: "story", dropRetakes: true, keepFillers: false, aspect: "16:9" },
  prompt: `Video type: opinion / commentary.
Topic: {{topic}}
{{#stance}}The speaker's main point: {{stance}}
{{/stance}}Length: {{targetLength}}
Pacing: {{pacing}}

Goal: one argument that lands. The viewer should be able to repeat the main point after watching.

Structure:
1. Open on the strongest, most specific claim or question in the footage. Not a greeting, not context.
2. Evidence and examples, strongest first.
3. The best counterargument the speaker addresses, and their answer to it.
4. Conclusion that restates the point in a new way, then a call to action if the speaker made one.

Keep: specific claims, examples, numbers, jokes and their setups. Keep the beat before a punchline even at tight pacing; timing is part of the joke.
Cut: hedging that repeats the point without adding to it, points made twice (keep the sharper version), tangents, and context the audience already knows.
Between takes: prefer the one with more energy and conviction, not only the cleanest.`,
};

const review: Preset = {
  id: "review",
  category: "talking-head",
  name: { en: "Product review / unboxing", zh: "产品测评 / 开箱" },
  summary: {
    en: "Help a viewer decide: what it is, how it did, pros and cons, verdict.",
    zh: "帮观众做决定：是什么、表现如何、优缺点、结论。",
  },
  goodFor: {
    en: "Talking about a product on camera, with some hands-on or test clips.",
    zh: "对着镜头讲一个产品，中间有上手或测试片段。",
  },
  availability: "partial",
  availabilityNote: {
    en: "Product close-ups without speech cannot be judged by look yet; they are kept in order and marked for review.",
    zh: "没有说话的产品特写镜头暂时无法按画面挑选，会按顺序保留并标记为待复核。",
  },
  fields: [
    {
      key: "product",
      vocabulary: true,
      label: { en: "Product", zh: "产品" },
      placeholder: { en: "e.g. DJI Osmo Pocket 3", zh: "例如：大疆 Osmo Pocket 3" },
      type: "text",
      required: true,
    },
    {
      key: "verdict",
      label: { en: "Your verdict", zh: "你的结论" },
      type: "select",
      required: true,
      options: [
        { value: "recommend", label: { en: "Recommend", zh: "推荐" }, prompt: "recommends it" },
        { value: "mixed", label: { en: "Depends on the buyer", zh: "看人，有条件推荐" }, prompt: "recommends it only for some buyers" },
        { value: "against", label: { en: "Do not recommend", zh: "不推荐" }, prompt: "does not recommend it" },
      ],
    },
    {
      key: "buyer",
      label: { en: "Who is deciding", zh: "目标观众" },
      type: "select",
      required: false,
      default: "deciding",
      options: [
        { value: "deciding", label: { en: "People about to buy", zh: "正在考虑买的人" }, prompt: "people about to buy who want a clear answer" },
        { value: "enthusiasts", label: { en: "Enthusiasts who want details", zh: "想看细节的发烧友" }, prompt: "enthusiasts who want specs, tests and comparisons" },
      ],
    },
    lengthField([["300", "5 minutes", "5 分钟"], ["600", "10 minutes", "10 分钟"], ["900", "15 minutes", "15 分钟"]], "auto"),
    pacingField("standard"),
  ],
  defaults: { order: "story", dropRetakes: true, keepFillers: false, aspect: "16:9" },
  prompt: `Video type: product review / unboxing.
Product: {{product}}
The reviewer {{verdict}}.
Audience: {{buyer}}
Length: {{targetLength}}
Pacing: {{pacing}}

Goal: the viewer knows whether this product is for them.

Structure:
1. Hook: tease the verdict or the most surprising finding in the first 15 seconds.
2. What it is, what it costs, who it is for.
3. Hands-on and tests: one section per thing tested, each ending on the result.
4. Pros and cons. Keep the honest negatives; cutting them makes a review untrustworthy.
5. Verdict and who should or should not buy it. It must match the reviewer's verdict above.

Keep: prices, specs that affect the decision, test results, comparisons with alternatives, every stated downside.
Cut: repeated praise, unboxing chatter that adds no information, sponsor-style filler the speaker did not mean to keep.
Clips without speech (close-ups, test footage): keep them next to the sentence that talks about them and mark them for review; do not judge them by look.`,
};

const interview: Preset = {
  id: "interview",
  category: "talking-head",
  name: { en: "Interview / conversation", zh: "访谈 / 对谈" },
  summary: {
    en: "Cold open on the best quote, then the conversation organised by theme.",
    zh: "用最精彩的一句话开场，然后按主题组织对话。",
  },
  goodFor: {
    en: "Two people talking, mostly one guest answering questions.",
    zh: "两个人对话，主要是嘉宾回答问题。",
  },
  availability: "partial",
  availabilityNote: {
    en: "SiftCut does not separate speakers yet; questions and answers are told apart from the text, so check the result.",
    zh: "暂时不能区分说话人，问题和回答靠文字判断，结果需要检查。",
  },
  fields: [
    {
      key: "guest",
      vocabulary: true,
      label: { en: "Guest (name and role)", zh: "嘉宾（姓名和身份）" },
      placeholder: { en: "e.g. Ana, wedding videographer for 10 years", zh: "例如：Ana，婚礼摄像师 10 年" },
      type: "text",
      required: true,
    },
    {
      key: "theme",
      label: { en: "What the episode is about", zh: "这期的主题" },
      type: "text",
      required: true,
    },
    {
      key: "mustKeep",
      label: { en: "Questions or stories that must stay", zh: "必须保留的问题或故事" },
      help: { en: "One per line.", zh: "一行一个。" },
      type: "longtext",
      required: false,
    },
    lengthField([["600", "10 minutes", "10 分钟"], ["1200", "20 minutes", "20 分钟"], ["2400", "40 minutes", "40 分钟"]], "auto"),
    pacingField("relaxed"),
  ],
  defaults: { order: "story", dropRetakes: true, keepFillers: false, aspect: "16:9" },
  prompt: `Video type: interview / conversation.
Guest: {{guest}}
Theme: {{theme}}
Length: {{targetLength}}
Pacing: {{pacing}}

Goal: the guest's best thinking, in an order that builds, without the interviewer getting in the way.

Structure:
1. Cold open: the single most striking quote from the guest, 10 to 20 seconds, before any introduction.
2. Introduction of the guest and the theme.
3. Sections by theme, ordered so the conversation builds toward its strongest part. This may differ from recording order.
4. Ending on a reflective or forward-looking answer, not on small talk.

Keep: the guest's stories in full (a story without its ending is worse than no story), specific examples, emotional moments and the pause around them.
Cut: long question set-ups down to the question itself, answers that repeat an earlier answer, crosstalk, scheduling and technical chatter.
Speakers are not labelled. Infer questions from the text; when it is unclear who is speaking, keep the sentence and mark it for review.
{{#mustKeep}}
These must stay:
{{mustKeep}}
{{/mustKeep}}`,
};

const shortClip: Preset = {
  id: "short-clip",
  category: "short-form",
  name: { en: "Short vertical clip (≤60 s)", zh: "竖屏短视频（60 秒内）" },
  summary: {
    en: "One idea, hook in the first two seconds, payoff at the end.",
    zh: "只讲一个点，前 2 秒抓人，结尾给答案。",
  },
  goodFor: {
    en: "Cutting a TikTok / Reels / Shorts from talking footage.",
    zh: "从口播素材里剪抖音、Reels、Shorts。",
  },
  availability: "ready",
  availabilityNote: {
    en: "Reframing 16:9 footage to 9:16 happens at export; the editor only picks the lines.",
    zh: "横屏转竖屏在导出时处理，这一步只挑内容。",
  },
  fields: [
    {
      key: "idea",
      label: { en: "The one idea of this clip", zh: "这条视频只讲哪一个点" },
      placeholder: { en: "e.g. The one setting that fixes shaky phone footage", zh: "例如：一个设置解决手机视频抖动" },
      type: "text",
      required: true,
    },
    {
      key: "hookStyle",
      label: { en: "Opening style", zh: "开头方式" },
      type: "select",
      required: false,
      default: "result",
      options: [
        { value: "result", label: { en: "Result first", zh: "先给结果" }, prompt: "show the result or answer first, then how" },
        { value: "question", label: { en: "A question", zh: "抛一个问题" }, prompt: "open on a question the viewer wants answered" },
        { value: "claim", label: { en: "A bold claim", zh: "一句大胆的话" }, prompt: "open on the boldest claim in the footage" },
      ],
    },
    {
      key: "targetLength",
      label: { en: "Length", zh: "时长" },
      type: "select",
      required: false,
      default: "60",
      bindsTo: "targetDurationSec",
      options: [
        { value: "30", label: { en: "30 seconds", zh: "30 秒" }, prompt: "at most 30 seconds" },
        { value: "45", label: { en: "45 seconds", zh: "45 秒" }, prompt: "at most 45 seconds" },
        { value: "60", label: { en: "60 seconds", zh: "60 秒" }, prompt: "at most 60 seconds" },
      ],
    },
  ],
  defaults: { pacing: "tight", order: "story", dropRetakes: true, keepFillers: false, aspect: "9:16" },
  prompt: `Video type: short vertical clip.
The one idea: {{idea}}
Opening: {{hookStyle}}
Length: {{targetLength}}. This is a hard limit.

Goal: someone scrolling stops in the first two seconds and watches to the end.

Structure:
1. First sentence is the hook. No greeting, no name, no "today I want to talk about".
2. Only the sentences needed to deliver the one idea. Anything else goes, even if it is good; it belongs in another clip.
3. End on the payoff, or on a line that loops back to the opening.

Prefer short sentences. If the same point exists as a long and a short take, take the short one.
If the footage holds more than one strong idea, build this clip around the one above and list the others in your notes as candidates for more clips.`,
};

const narratedVlog: Preset = {
  id: "narrated-vlog",
  category: "vlog",
  name: { en: "Travel / lifestyle vlog with narration", zh: "旅行 / 生活 vlog（有讲话）" },
  summary: {
    en: "A day or a trip told as a story, held together by what you say on camera.",
    zh: "把一天或一段旅程讲成一个故事，靠你镜头前说的话串起来。",
  },
  goodFor: {
    en: "Many short clips over a day or trip, some of them with you talking.",
    zh: "一天或一趟旅程里的很多短片段，其中一部分有你在说话。",
  },
  availability: "partial",
  availabilityNote: {
    en: "The story is built from what you say and when you shot it. Clips without speech are not judged by look yet: they stay in shooting order, marked for review.",
    zh: "故事线依据你说的话和拍摄时间来搭。没有说话的片段暂时不能按画面好坏挑选，会按拍摄顺序保留并标记为待复核。",
  },
  fields: [
    {
      key: "subject",
      label: { en: "Where / what this vlog is about", zh: "这期 vlog 讲的是哪里 / 什么事" },
      placeholder: { en: "e.g. Three days in Kyoto on a budget", zh: "例如：穷游京都三天" },
      type: "text",
      required: true,
    },
    {
      key: "arc",
      label: { en: "Story shape", zh: "故事结构" },
      type: "select",
      required: true,
      options: [
        { value: "chronological", label: { en: "The day/trip in order", zh: "按时间顺序讲这一天 / 这趟旅程" }, prompt: "chronological: the day or trip in the order it happened" },
        { value: "question", label: { en: "Answering one question", zh: "围绕一个问题展开" }, prompt: "built around one question set up at the start and answered at the end" },
        { value: "highlights", label: { en: "Best moments first", zh: "精彩时刻集锦" }, prompt: "highlights: the strongest moments, each one self-contained" },
      ],
    },
    {
      key: "mood",
      label: { en: "Mood", zh: "氛围" },
      type: "select",
      required: false,
      default: "calm",
      options: [
        { value: "calm", label: { en: "Calm, slow", zh: "安静、慢" }, prompt: "calm and slow; moments are allowed to breathe" },
        { value: "upbeat", label: { en: "Upbeat, energetic", zh: "轻快、有活力" }, prompt: "upbeat; keep it moving" },
        { value: "funny", label: { en: "Funny", zh: "搞笑" }, prompt: "funny; protect the setups and timing of jokes" },
      ],
    },
    lengthField([["300", "5 minutes", "5 分钟"], ["600", "10 minutes", "10 分钟"], ["900", "15 minutes", "15 分钟"]], "auto"),
    pacingField("standard"),
  ],
  defaults: { order: "time", dropRetakes: true, keepFillers: true, aspect: "16:9" },
  prompt: `Video type: travel / lifestyle vlog with on-camera narration.
About: {{subject}}
Story shape: {{arc}}
Mood: {{mood}}
Length: {{targetLength}}
Pacing: {{pacing}}

Goal: it feels like a story with a beginning, a middle and an end, not a list of clips.

Structure:
1. Opening: the line that sets up the trip or the day (where we are, what is about to happen, or the question). If a later clip says it better, move it to the start.
2. Middle: sections by place or moment. Each section opens with a line that tells the viewer where they are now.
3. Ending: a reflection, a result, or a sign-off the speaker recorded for this purpose.

Keep: lines that set context or show a feeling, reactions in the moment, and the speaker's natural tone (some fillers are fine; this is a vlog, not a lecture).
Cut: repeated comments about the same scene (keep the most vivid), walking-and-talking with nothing said, and lines about filming itself.
Clips without speech: keep short ones (a few seconds) as transitions next to the moment they belong to and mark them for review if you cannot see them; if you can (contact sheets, tags), judge them by their pictures. Where people talk, silent clips do not run longer than the talking around them; where hardly anyone does, the pictures are the film.
Clip order: shooting time is given for each clip but may be wrong; if a clip's text contradicts its timestamp, trust the text and say so.`,
};

const eventRecap: Preset = {
  id: "event-recap",
  category: "vlog",
  name: { en: "Event / ceremony recap", zh: "活动 / 仪式记录" },
  summary: {
    en: "Every key moment in order, carried by speeches, vows and reactions.",
    zh: "按顺序保留每个关键时刻，靠致辞、誓词和现场反应撑起来。",
  },
  goodFor: {
    en: "Weddings, ceremonies, parties, talks: many clips, speech only in parts.",
    zh: "婚礼、典礼、聚会、讲座：片段多，只有部分时段有人讲话。",
  },
  availability: "partial",
  availabilityNote: {
    en: "Built from speeches and audio. Silent footage (decor, crowds, B-roll) is kept in order and marked for review until visual analysis exists.",
    zh: "主要依据致辞和现场声音来剪。没有声音的画面（布置、人群、空镜）会按顺序保留并标记为待复核，等有画面分析后再自动挑选。",
  },
  fields: [
    {
      key: "event",
      vocabulary: true,
      label: { en: "The event", zh: "活动名称" },
      placeholder: { en: "e.g. Mia and Tom's wedding ceremony", zh: "例如：Mia 和 Tom 的婚礼仪式" },
      type: "text",
      required: true,
    },
    {
      key: "keyMoments",
      label: { en: "Key moments, in order", zh: "关键时刻（按顺序）" },
      help: { en: "One per line, e.g. entrance / vows / ring exchange / first dance.", zh: "一行一个，例如：入场 / 誓词 / 交换戒指 / 第一支舞。" },
      type: "longtext",
      required: true,
    },
    {
      key: "people",
      vocabulary: true,
      label: { en: "People who must appear", zh: "必须出现的人" },
      help: { en: "Names as they are spoken in the footage.", zh: "写素材里叫他们的名字。" },
      type: "longtext",
      required: false,
    },
    lengthField([["180", "3 minutes (highlight)", "3 分钟（精华版）"], ["600", "10 minutes", "10 分钟"], ["1800", "30 minutes (full story)", "30 分钟（完整版）"]], "auto"),
    pacingField("relaxed"),
  ],
  defaults: { order: "time", dropRetakes: false, keepFillers: true, aspect: "16:9" },
  prompt: `Video type: event / ceremony recap.
Event: {{event}}
Length: {{targetLength}}
Pacing: {{pacing}}

Key moments, in the order they must appear:
{{keyMoments}}

Goal: someone who was there relives it; someone who was not understands what happened and how it felt.

Structure: follow the event in time. Each key moment above gets its own section. If a key moment cannot be found in the transcripts, say so in your notes; never skip it silently.

Keep: vows, toasts and speeches at their emotional peak (a speech can be shortened to its strongest lines, but keep its opening and its ending), laughter, applause and reactions after a big moment, names being said.
Cut: setup and waiting time, announcements about logistics, false starts of speeches, the same moment filmed twice (keep the take with clearer audio).
There are no retakes at a live event: a repeated line is usually a different person or a different moment, so do not drop it just because the text repeats.
Clips without speech: keep them in time order inside the section they belong to; judge them by their pictures if you can see them (contact sheets, tags), and mark them for review if you cannot.
{{#people}}
These people must appear (listen for their names):
{{people}}
{{/people}}`,
};

const selects: Preset = {
  id: "selects",
  category: "prep",
  name: { en: "Selects / footage log", zh: "素材精选 / 素材整理" },
  summary: {
    en: "No story: remove the junk, keep every usable moment, describe each one. You edit from there.",
    zh: "不排故事：去掉废片，保留所有能用的片段并逐段写说明，之后你自己剪。",
  },
  goodFor: {
    en: "Any footage, when you want to stay in control of the edit, or need to know what is in hours of material.",
    zh: "任何素材都适用：想自己掌控剪辑，或者要快速摸清几小时素材里有什么。",
  },
  availability: "ready",
  availabilityNote: {
    en: "Until visual analysis lands, silent clips are kept and described from their position and length only.",
    zh: "画面分析上线前，没有声音的片段会全部保留，说明只能写位置和时长。",
  },
  fields: [
    {
      key: "purpose",
      label: { en: "What the selects are for", zh: "精选用来做什么" },
      type: "select",
      required: true,
      options: [
        { value: "edit", label: { en: "Start my own edit", zh: "我自己接着剪" }, prompt: "the editor will build their own edit from these selects" },
        { value: "log", label: { en: "Log the footage for later", zh: "整理素材，方便以后找" }, prompt: "a log of the footage for later use; descriptions matter more than order" },
        { value: "highlights", label: { en: "Find the highlights", zh: "找出精彩片段" }, prompt: "finding the strongest moments; rank them, best first" },
      ],
    },
    {
      key: "lookFor",
      label: { en: "Anything specific to look for", zh: "要特别找的内容" },
      help: { en: "One per line, e.g. a topic, a person, a moment.", zh: "一行一个，比如某个话题、某个人、某个时刻。" },
      type: "longtext",
      required: false,
    },
    {
      key: "groupBy",
      label: { en: "Group the selects by", zh: "精选按什么分组" },
      type: "select",
      required: false,
      default: "time",
      bindsTo: "order",
      options: [
        { value: "time", label: { en: "Shooting time", zh: "拍摄时间" }, prompt: "shooting time" },
        { value: "story", label: { en: "Topic", zh: "话题" }, prompt: "topic" },
      ],
    },
  ],
  defaults: { pacing: "relaxed", dropRetakes: true, keepFillers: true, aspect: "16:9", targetDurationSec: null },
  prompt: `Task: selects, not an edit.
Purpose: {{purpose}}
Group by: {{groupBy}}

Goal: the editor sees every usable moment of the footage at a glance and decides the edit themselves. You do not build a story.

Keep: every segment that a reasonable editor might use. Cut only clear junk: failed takes, false starts, talk about the recording, dead time.
For each kept segment, write a one-line description of what it contains (what is said, and for silent clips where they sit and how long they are). This description is the most useful thing you produce: it lets the editor find material without scrubbing.
When a line was recorded more than once, keep the best take in the selects and list the others as alternatives; never pick a take only because it is the last one.
{{#lookFor}}
Look especially for these, and say where each one is, or that it is not in the footage:
{{lookFor}}
{{/lookFor}}`,
};

export const BUILTIN_PRESETS: readonly Preset[] = [explainer, commentary, review, interview, shortClip, narratedVlog, eventRecap, selects].map((p) =>
  PresetSchema.parse(p),
);

export function getPreset(id: string, presets: readonly Preset[] = BUILTIN_PRESETS): Preset {
  const p = presets.find((x) => x.id === id);
  if (!p) throw new Error(`unknown preset "${id}" (known: ${presets.map((x) => x.id).join(", ")})`);
  return p;
}
