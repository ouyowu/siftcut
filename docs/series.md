# Sort a trip into episodes

> **Experimental.** Tried on one shoot so far (238 clips of an island trip). Expect rough edges, and please report what you find.

A trip comes home as one folder with hundreds of clips: flights, meals, diving, a drone, someone summing up on the last day. Cut as it is, the film jumps from meal to boat to board to meal. So before anything is cut, SiftCut lets your AI client look at all of it, decide which films are in there, and say what each part of them is about. The cut is then checked against that outline.

## 1. Look at everything

```sh
siftcut catalog ~/Footage/trip -l en      # -l zh for Mandarin; leave -l out to skip listening
```

Three pictures of every clip on contact sheets, in the order they were recorded (folders inside the folder count too), and with `-l` the first 30 seconds said in each (of a clip of 90 seconds or more also 30 from its middle, as people change the subject), transcribed on your computer. Nothing is scanned or changed. 238 clips (289 minutes, 4K) took 3 minutes for the pictures and under 10 with the words on an Apple M5 Pro. Second copies of a file are named as such.

## 2. Sort it

With the [AI director](mcp.md) connected, ask: *"Use SiftCut to sort ~/Footage/trip into episodes."* It looks at the sheets (`get_catalog`), groups the clips by what a viewer would look for rather than by day, and saves a plan (`save_series_plan`). Each episode has a kind, which decides its order:

| Kind | Its order | Example |
|---|---|---|
| `journey` | from place to place, as it happened | getting there |
| `subject` | one thing, its best finds spread over the film | the underwater life |
| `topics` | several subjects, each told completely before the next, whatever day they were shot | from the air, the boards, the food |
| `guide` | what a viewer needs first comes first | getting there, staying, eating, what to avoid |

A plan is refused when a clip has no place (and no reason for having none), has two, when a journey goes backwards, when one subject is told in two goes, or when a clip's file is no longer where the catalogue found it. Read `series.md`, the plan on one page, and have it changed before you go on. The catalogue, `series_plan.json`, `series.md` and the episode folders are all in `series/` inside the work folder (`siftcut doctor` shows where that is); a refused plan writes nothing and `siftcut series` ends with exit code 1.

Without an AI client you can write the plan yourself, as JSON with `episodes` (`id`, `title`, `kind`, `promise`, `hook`, `sections` with `title`, `point`, `order`, `clips`) and `unused` (`clips`, `reason`), then:

```sh
siftcut series ~/Footage/trip plan.json --check
siftcut series ~/Footage/trip plan.json
```

## 3. Cut each episode

Each episode becomes a folder of links to its clips (nothing is copied or moved) with its `outline.json`. Treat it like any footage folder: `siftcut scan`, `transcribe`, then let the director cut it. Its brief (`siftcut brief`): "Travel / lifestyle vlog with narration" suits most episodes, a guide in which you talk to the camera too. Every shot says which section it is in; a cut that goes back to an earlier subject, puts a clip under another one or skips a section is not saved or exported. `hook` shots may come first, from any section; the director is told to keep them to 15 seconds, and only their place before the first section is checked.

`siftcut export` marks where each section begins and writes `chapters.txt`, the lines YouTube reads from a description.

The words heard for sorting are only samples. When the full transcripts show that a clip belongs elsewhere, save the plan again: moved within an episode, nothing has to be scanned again; an episode that gets a clip has to be.

## Limits

- Deciding what belongs together is the AI client's work (or yours). The rules of `siftcut go --music` do not do it: they follow the recording order.
- A clip has one place. One that holds two subjects goes where its better half belongs.
- Each episode's clips are scanned on their own, also when you scanned them before in another folder.
