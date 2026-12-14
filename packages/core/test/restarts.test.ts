import { describe, expect, it } from "vitest";
import { commandOf, findKeeps, findRestarts, isRestartCue } from "../src/transcribe/restarts.ts";

describe("restart phrases", () => {
  it.each([
    "sorry,", "I'm so sorry.", "Sorry about that.", "Oops!", "Wait.", "No, wait a second.", "Hold on.", "Let me start again.", "let me start over",
    "Okay, let me try that again.", "Let’s do it one more time.", "Let me redo that.", "One more time.", "Take two.", "Take 3", "Um, sorry, let me start again, take two.",
  ])("recognises %j", (text) => expect(isRestartCue(text)).toBe(true));

  it.each([
    "", "Um.", "Okay.", "No.", "Sorry to hear that.", "Sorry, the link is below.", "Wait for the light to turn green.", "Take two pills.", "Take one.", "Try again.",
    "Start over.", "Let me say that again.", "Let me start with the camera.", "One more time, press the red button.", "We take two.",
  ])("leaves %j alone", (text) => expect(isRestartCue(text)).toBe(false));
});

describe("what goes with a restart phrase", () => {
  const found = (...texts: string[]) => {
    const r = findRestarts(texts.map((text, i) => ({ id: String(i), text })), (t) => /^um\W*$/i.test(t));
    return texts.map((_, i) => r.get(String(i))?.kind ?? "-").join(" ");
  };

  it("takes the unfinished line right before it", () => {
    expect(found("Welcome back.", "Now press the,", "sorry,", "Open the menu.")).toBe("- unfinished cue -");
    expect(found("Now press the...", "Sorry.")).toBe("unfinished cue");
    expect(found("Now press the -", "Sorry.")).toBe("unfinished cue");
  });

  it("leaves a finished line before it, and everything after it", () => {
    expect(found("Now press the button.", "Sorry.", "and then")).toBe("- cue -");
    expect(found("Ready?", "Wait.")).toBe("- cue");
    expect(found("Sorry.", "First line")).toBe("cue -");
  });

  it("takes all of an unfinished line that pauses split, but no line that may be complete", () => {
    expect(found("Welcome back.", "Now press", "the red", "wait")).toBe("- unfinished unfinished cue");
    expect(found("Open the menu,", "now press the,", "wait")).toBe("- unfinished cue");
  });

  it("looks past filler words and other restart phrases", () => {
    expect(found("Now press the", "um,", "sorry,", "one more time.")).toBe("unfinished - cue cue");
    expect(found("Now press", "oops,", "now press the", "sorry")).toBe("unfinished cue unfinished cue");
  });
});

describe("shooting commands", () => {
  const marks = (...texts: string[]) => {
    const sentences = texts.map((text, i) => ({ id: String(i), text }));
    const [drops, keeps] = [findRestarts(sentences, (t) => /^um\W*$/i.test(t)), findKeeps(sentences, (t) => /^um\W*$/i.test(t))];
    return texts.map((_, i) => (keeps.has(String(i)) ? "keep" : (drops.get(String(i))?.kind ?? "-"))).join(" ");
  };

  it.each([
    ["Cut that.", "cut"], ["Cut.", "cut"], ["Okay, cut that one.", "cut"], ["Redo.", "cut"], ["Redo that.", "cut"], ["Scratch that.", "cut"], ["Bad take.", "cut"],
    ["Keep that.", "keep"], ["Keep!", "keep"], ["Keep that one!", "keep"], ["Keeper.", "keep"], ["That's a keeper.", "keep"], ["Okay, keep this.", "keep"],
    ["Sorry, let me start again.", "restart"], ["Cut that, keep this.", "restart"],
  ] as const)("reads %j as %s", (text, kind) => expect(commandOf(text)).toBe(kind));

  it.each(["Keep this in mind.", "Cut the onions.", "Keep it simple.", "That's the one.", "Good take.", "I had to redo the whole thing.", "Cut that out of your diet."])("leaves %j alone", (text) =>
    expect(commandOf(text)).toBeNull(),
  );

  it("cut drops the line before it even when it is finished, with the parts a pause split off", () => {
    expect(marks("Welcome back.", "Open the menu.", "Cut that.", "Open the menu.")).toBe("- cut cue -");
    expect(marks("Welcome back.", "Now open", "the menu.", "um", "redo")).toBe("- cut cut - cue");
    expect(marks("Cut that.", "Open the menu.")).toBe("cue -");
  });

  it("keep marks the line before it and drops only the command", () => {
    expect(marks("Open the menu.", "Keep that.", "Next.")).toBe("keep cue -");
    expect(marks("Open the menu.", "Cut that.", "Open the menu.", "Keeper.")).toBe("cut cue keep cue");
  });
});

describe("what people say when they flub a line, without learning any command", () => {
  const marks = (...texts: string[]) => {
    const r = findRestarts(texts.map((text, i) => ({ id: String(i), text })), (t) => /^um\W*$/i.test(t));
    return texts.map((_, i) => r.get(String(i))?.kind ?? "-").join(" ");
  };

  it.each(["From the top.", "Let's take it from the top.", "Let me rephrase that.", "Let me reword it.", "Let's go again.", "Let's try that again."])("reads %j as a restart", (text) =>
    expect(commandOf(text)).toBe("restart"),
  );

  it("counts exclamations only right after an unfinished line or another restart phrase", () => {
    expect(marks("Now press the", "Ugh.", "Now press the button.")).toBe("unfinished cue -");
    expect(marks("Now press the,", "no no no,", "again.", "Now press the button.")).toBe("unfinished cue cue -");
    expect(marks("Now press the", "sorry,", "ugh.", "Now press the button.")).toBe("unfinished cue cue -");
    // Content: a reaction after a finished line, or emphasis.
    expect(marks("Look at that view.", "Damn.", "Okay, let's go.")).toBe("- - -");
    expect(marks("Ugh.", "Mondays.")).toBe("- -");
  });
});

