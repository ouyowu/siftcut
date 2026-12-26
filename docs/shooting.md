# Shooting: nothing to remember

**If you get a line wrong, say it again.** That's the only thing you need to do. SiftCut groups the takes of the same line, picks the best one by completeness, fluency, sound and picture, and keeps the others as alternatives. None of them is thrown away.

If you stall halfway through a line, **just say what you'd naturally say**. "sorry", "ugh", "no no no", "let me try that again" and "from the top" are all understood. The half-finished line and that phrase are both removed, and then you say the line again.

You don't need to stop recording, and you don't need to remember which take was good.

## Even less work: two optional commands

Commands only matter in two cases. If you forget them, that's fine: you can make the same change later in review.

| When | Say | What it does |
|---|---|---|
| You finished a line but you're not happy with it (wrong tone, wrong number) | **"Cut."** (or "Cut that." "Redo." "Scratch that." "Bad take.") | Removes the line you just said |
| You've done several takes and you know this is the one | **"Keep."** (or "Keep that." "Keeper." "That's a keeper.") | Uses this take instead of choosing by score |

Each command is one word, and they're the two most common actions in any editing app, so there's nothing to memorise. You can save [`shooting-card.png`](assets/shooting-card.png) to your phone, or print it and stick it next to the camera.

The commands themselves never appear in the rough cut. A removed line goes on the `rejects` timeline (kind Retake), and `decisions.md` says which line removed it. A take chosen with "Keep" is marked `Marked to keep on set`; the other takes are still kept as alternatives.

## Why say it on its own, with a pause

Natural phrases and commands only count when they are **a sentence on their own**. That way, lines in your actual content like "Keep this in mind." or "Cut the onions." aren't removed by mistake. So:
- Pause for about half a second before and after, so the transcription makes it a separate sentence. If you run it into your content ("...on the tripod cut that"), it has no effect and that sentence is kept as normal.
- Exclamations like "Ugh." "Damn." "No no." "Again." count as a restart **only when the line before was unfinished**. A "Damn." after a complete line (say, when you see the view) is content and is kept.
- "Cut" removes the **most recent line** before it, plus any first half of it that a pause split off and that has no punctuation.
- A sentence with both cut and keep ("Cut that, keep this.") is unclear, so it is only treated as a restart.

## Limits (not yet verified on real footage)

- It all depends on transcription. whisper usually hears short English phrases, but **the recognition rate has not been tested on real shot footage yet**, especially for sounds like "ugh", which whisper often doesn't write out. When a phrase isn't recognised, that line stays in the rough cut, where you can see it in `decisions.md` and the preview. "Get it wrong, say it again" is not affected, because choosing between takes doesn't rely on these phrases.
- When `dropRetakes` is false in the edit preset (for example for event recaps), none of this applies: then "sorry" and "wait" count as part of what happened.
- **Speaking Chinese** (`transcribe --language zh`): "重来", "重说", "重新说一下", "再来一遍" and "说错了" work like "sorry"; "不对" (said once or several times) works like "ugh" (only after an unfinished line). "哎呀" and "等一下" are not listed, because whisper often writes Chinese without full stops, so they would remove lines by mistake. "Cut" and "Keep" are English only for now. Not yet tested on real footage.
- The AI director (MCP) sees these in each sentence's `onSet` and cuts accordingly; its final choices still go through validation.
