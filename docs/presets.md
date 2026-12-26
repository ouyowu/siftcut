# Edit presets

You don't need to know how to write prompts. Pick the type of video, fill in a few required fields, and SiftCut writes a professional edit brief (`edit_brief.json`). The `plan` step and the AI director then carry it out.

## Workflow

```
scan → transcribe → brief (pick a type + fill in the fields) → plan → export
```

```bash
siftcut presets                 # see which types there are
siftcut presets explainer       # see what a type asks for and what its brief looks like
siftcut brief <work-dir>/manifest.json   # interactive: suggested type → choose → fill in each field
```

If you don't want to answer field by field (scripts, the desktop app), pass everything as arguments:

```bash
siftcut brief manifest.json -p event-recap -y \
  --set event="Mia & Tom wedding" \
  --set 'keyMoments=entrance\nvows\nfirst dance' \
  --set targetLength=180
```

If a required field is missing, it lists which ones are missing and how to supply them. It never writes a half-finished brief.

## The eight types

| Category | id | Name | Required | How automatic |
|---|---|---|---|---|
| Talking head | `explainer` | Explainer / tutorial | Topic, audience level | Fully automatic |
| Talking head | `commentary` | Opinion / commentary | What you're talking about | Fully automatic |
| Talking head | `review` | Product review / unboxing | Product, your verdict | Partly automatic: silent product close-ups need review |
| Talking head | `interview` | Interview / conversation | Guest, topic | Partly automatic: speakers are not told apart yet |
| Short form | `short-clip` | Short vertical clip (≤60 s) | The one point it makes | Fully automatic |
| Vlog & events | `narrated-vlog` | Travel / lifestyle vlog with narration | Where or what it's about, story structure | Partly automatic: silent clips need review |
| Vlog & events | `event-recap` | Event / ceremony recap | Event name, key moments | Partly automatic: silent shots need review |
| Prep | `selects` | Selects / footage log | What the selects are for | Fully automatic: no story, just removes the junk and describes each piece |

Most types also have optional fields for target length and pace (relaxed / standard / tight); `short-clip` has a length but no pace, and `selects` has neither (`siftcut presets <id>` lists a type's fields). Each has its own extras (points that must stay in, people who must appear, and so on).

**"Partly automatic" is an honest label.** The rule-based `plan` cuts by what is said, not by how the picture looks. `scan` measures blur, exposure and scenes and `siftcut tag` says what a shot shows, but `plan` still keeps a clip with no speech whole, in order (noting when it is blurry or badly exposed), for a person or the AI director, who looks at the contact sheets, to choose from. With the rules alone these types stay partly automatic.

## Cut like your last video: `--like`

```sh
siftcut brief ~/Footage/tripod-video --like ~/Videos/my-last-upload.mp4
```

Instead of picking a pace, give `brief` a video you already edited. It measures, on your computer, the pauses you
left between lines and every change of picture. The longest of those pauses (the 90th percentile) becomes the
pause limit `plan` enforces, the closest pace sets the cut handles, and the director's prompt is told your rhythm.
`brief` prints what it measured and stores it in `edit_brief.json` (`like`).

- With music under your voice the pauses can't be heard, so the pace stays as the preset sets it (`brief` says so).
- `siftcut montage` takes its shot lengths from the film: its shorter shots (25th percentile) where the song is loud,
  its median in between, its longer ones (75th percentile) where the song is quiet, each rounded to beats of *your*
  song. For one cut only: `siftcut montage <folder> --like <film>`, or `siftcut go <folder> --music <song> --like <film>`.
- `brief` also prints how many cuts fall on the film's own beats, next to what chance alone would give. For information:
  the cut follows seconds, because a film's beat is often heard at half or double speed.
- A film that holds its shots longer than 10 s (median), a talking film, is not used for a montage; it says so.
- It copies the rhythm, not the content, the order or the dissolves.
- Picture changes miss jump cuts that keep the same framing, and cuts straight out of a wild camera swing. On three
  montages SiftCut had made (405 s), all 148 hard cuts were found with 2 false ones, but only 4 of 8 dissolves. Pauses
  are measured on generated test video only so far.

## Suggested type

When you run `brief` without `--preset`, it first reads the footage and suggests a type. It goes only by signals you can see:

- How much of the total length is speech (from the transcripts when every clip with sound has one; otherwise estimated from volume, with a hint to run transcribe first)
- Number of clips and their median length (few and long → talking head; many and short → vlog / event)
- Whether the footage is vertical, and the total footage length

These signals can tell "talking head / short form / vlog / event" apart, but not "explainer / review / commentary", because that is a question of subject matter. The interface says so plainly and lets you choose. In MCP mode, the client's AI can read the transcript and decide.

## What it produces

`edit_brief.json` is written next to `manifest.json`. It has three parts:

- `answers`: what you filled in
- `params`: deterministic parameters that `plan` enforces strictly (longest pause and cut padding for the pace, whether to drop retakes, whether to keep filler words, sort order, target length, aspect ratio)
- `prompt`: the full English edit brief = general rules + type-specific instructions + hard limits + output requirements

The general rules all come from what people complain about most in competing tools:
- **When unsure, keep it and mark it for review; don't cut it** (good content cut by mistake)
- **Cut only between sentences, never in the middle of one** (Eddie and OpusClip cut sentences in half)
- **No speed changes; pauses are part of how you speak.** Keep the pause before a punchline and after an emotional line ("lifeless", ruined jokes)
- **When a line was shot several times, keep the best take, not the last one**; list the other takes as alternatives (Gling)

"Selects" is for people who don't want AI to edit for them. It builds no story; it only removes the junk, keeps every usable clip and describes each one. In our survey, many editors said exactly this: "I don't want AI to edit for me, I just want help finding the usable footage."

If whisper spells names wrong, add them with `--vocab`. After the brief, `brief` suggests the command with the names you gave (product, guest, people, the event). Keep it to names: whisper also copies the style of what it is given, and in the first real-footage test a full sentence (the topic) made it drop "sorry" and restarts, which SiftCut needs to find retakes. So nothing from the brief is given to whisper unless you pass it with `--vocab`:

```bash
siftcut transcribe manifest.json --vocab "DaVinci Resolve, Osmo Pocket 3, Mia"
```

## Adding a new type

Add a `Preset` object in `packages/core/src/presets/library.ts`:

- `fields`: the fields the user fills in. Required fields can't have a default; optional text fields must sit inside `{{#key}}…{{/key}}`, so the whole passage disappears when they're left empty.
- `prompt`: the English brief template; `{{key}}` inserts a field.
- `defaults`: the default parameters for this type (for example, event recaps sort by time by default and don't drop repeated lines).

The tests check every type automatically: with only the required fields filled in, the brief must have no gaps; everything filled in must end up in the brief; and the template must not refer to fields that don't exist. The suggestion weights are in `WEIGHTS` in `packages/core/src/presets/suggest.ts`.
