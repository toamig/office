import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  answeredLine, answersAtOnce, canAdvance, questionCardStep, startQuestionCard,
  type CardQuestion, type QuestionCardAction, type QuestionCardState,
} from "../../src/shared/question-card";

const css = readFileSync(resolve(import.meta.dirname, "../../src/renderer/src/styles.css"), "utf8");

/** The declarations of the first rule whose selector list is exactly `selector`. */
function rule(selector: string): string {
  const at = css.indexOf(`
${selector} {`);
  return at < 0 ? "" : css.slice(at, css.indexOf("}", at));
}

describe("the window never scrolls", () => {
  it("clips html and body", () => {
    expect(rule("html,\nbody")).toMatch(/overflow:\s*hidden/);
  });
  it("keeps html, body and #root at full height", () => {
    expect(rule("html,\nbody,\n#root")).toMatch(/height:\s*100%/);
  });
});

describe("the chat column", () => {
  it("is 820 px, then 960 and 1080 px in a wider chat pane (the whole pane, so the composer reads the same width)", () => {
    expect(rule(".chat")).toMatch(/container:\s*chat\s*\/\s*inline-size/);
    expect(rule(".chat-column")).toMatch(/max-width:\s*820px/);
    expect(css).toMatch(/@container chat \(min-width: 1300px\)\s*\{\s*\.chat-column\s*\{\s*max-width:\s*960px/);
    expect(css).toMatch(/@container chat \(min-width: 1800px\)\s*\{\s*\.chat-column\s*\{\s*max-width:\s*1080px/);
  });
  it("keeps code, tables and cards on the column's own edges, never breaking out", () => {
    expect(css).toMatch(/\.chat-column pre,\s*\.chat-column table,\s*\.chat-column \.ui-ask-card\s*\{\s*width:\s*100%/);
    expect(css).not.toContain("--chat-wide");
  });
  it("shows Edit and resend only on hover or focus", () => {
    expect(rule(".bubble .bubble-edit")).toMatch(/opacity:\s*0/);
    expect(css).toMatch(/\.bubble:hover \.bubble-edit,\s*\.bubble:focus-within \.bubble-edit/);
  });
});

const single: CardQuestion[] = [{ question: "Colour?", multiSelect: false, options: [{ label: "Red" }, { label: "Blue", description: "Cool" }] }];
const several: CardQuestion[] = [
  { question: "Colour?", multiSelect: false, options: [{ label: "Red" }, { label: "Blue" }] },
  { question: "Sizes?", multiSelect: true, options: [{ label: "S" }, { label: "L" }] },
];

function run(questions: CardQuestion[], actions: QuestionCardAction[]) {
  let state: QuestionCardState = startQuestionCard(questions);
  let answer;
  for (const action of actions) {
    const result = questionCardStep(questions, state, action);
    state = result.state;
    answer = result.answer ?? answer;
  }
  return { state, answer };
}

describe("the question card reducer", () => {
  it("answers one single-choice question on the pick", () => {
    expect(answersAtOnce(single)).toBe(true);
    expect(run(single, [{ type: "pick", label: "Blue" }]).answer)
      .toEqual({ kind: "questions", answers: [{ choices: ["Blue"] }] });
  });
  it("answers Other on Enter and ignores an empty one", () => {
    expect(run(single, [{ type: "submitOther" }]).answer).toBeUndefined();
    expect(run(single, [{ type: "other", text: " mauve " }, { type: "submitOther" }]).answer)
      .toEqual({ kind: "questions", answers: [{ choices: [], other: "mauve" }] });
  });
  it("typing Other clears a single choice, and picking clears Other", () => {
    const { state } = run(several, [{ type: "pick", label: "Red" }, { type: "other", text: "x" }]);
    expect(state.picks[0]).toEqual({ choices: [], other: "x" });
    expect(run(several, [{ type: "other", text: "x" }, { type: "pick", label: "Red" }]).state.picks[0])
      .toEqual({ choices: ["Red"], other: "" });
  });
  it("steps through several questions and submits on the last", () => {
    expect(run(several, [{ type: "next" }]).state.step).toBe(0);
    const mid = run(several, [{ type: "pick", label: "Red" }, { type: "next" }]);
    expect(mid.state.step).toBe(1);
    expect(mid.answer).toBeUndefined();
    expect(canAdvance(several, mid.state)).toBe(false);
    expect(run(several, [{ type: "pick", label: "Red" }, { type: "next" }, { type: "submit" }]).answer).toBeUndefined();
    const done = run(several, [
      { type: "pick", label: "Red" }, { type: "next" },
      { type: "pick", label: "S" }, { type: "pick", label: "L" }, { type: "pick", label: "S" },
      { type: "other", text: "XL" }, { type: "submit" },
    ]);
    expect(done.answer).toEqual({ kind: "questions", answers: [{ choices: ["Red"] }, { choices: ["L"], other: "XL" }] });
  });
  it("goes back without losing picks and never past the first question", () => {
    const { state } = run(several, [{ type: "pick", label: "Blue" }, { type: "next" }, { type: "back" }, { type: "back" }]);
    expect(state.step).toBe(0);
    expect(state.picks[0]?.choices).toEqual(["Blue"]);
  });
  it("does not answer a multi-select by a pick", () => {
    const multi: CardQuestion[] = [{ question: "Sizes?", multiSelect: true, options: [{ label: "S" }] }];
    expect(answersAtOnce(multi)).toBe(false);
    expect(run(multi, [{ type: "pick", label: "S" }]).answer).toBeUndefined();
    expect(run(multi, [{ type: "pick", label: "S" }, { type: "submit" }]).answer).toEqual({ kind: "questions", answers: [{ choices: ["S"] }] });
  });
  it("shrinks an answered card to one line", () => {
    expect(answeredLine({ kind: "questions", answers: [{ choices: ["Red"] }, { choices: ["S", "L"], other: "XL" }] })).toBe("Red; S, L, XL");
    expect(answeredLine(undefined)).toBe("Cancelled");
  });
});
