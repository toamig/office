import type { AgentInteraction, InteractionAnswer } from "./models";

/** One question of an agent's ask card. */
export type CardQuestion = Extract<AgentInteraction, { kind: "questions" }>["questions"][number];

/** What the owner picked for one question: the option labels and the free "Other" text. */
export interface CardPick {
  choices: string[];
  other: string;
}

/** The whole card: the question on screen and a pick per question. */
export interface QuestionCardState {
  step: number;
  picks: CardPick[];
}

export type QuestionCardAction =
  | { type: "pick"; label: string }
  | { type: "other"; text: string }
  | { type: "submitOther" }
  | { type: "next" }
  | { type: "back" }
  | { type: "submit" };

/** A fresh card on its first question with nothing picked. */
export function startQuestionCard(questions: readonly CardQuestion[]): QuestionCardState {
  return { step: 0, picks: questions.map(() => ({ choices: [], other: "" })) };
}

/** True when the question has an option picked or some Other text. */
export function isPicked(pick: CardPick | undefined): boolean {
  return Boolean(pick && (pick.choices.length > 0 || pick.other.trim()));
}

/** A single-choice card with exactly one question answers on the click, with no Submit button. */
export function answersAtOnce(questions: readonly CardQuestion[]): boolean {
  return questions.length === 1 && !questions[0]?.multiSelect;
}

export function isLastQuestion(questions: readonly CardQuestion[], state: QuestionCardState): boolean {
  return state.step >= questions.length - 1;
}

/** Whether Next (or Submit on the last question) can be pressed. */
export function canAdvance(questions: readonly CardQuestion[], state: QuestionCardState): boolean {
  if (!isPicked(state.picks[state.step])) return false;
  return !isLastQuestion(questions, state) || state.picks.every(isPicked);
}

function toAnswer(state: QuestionCardState): InteractionAnswer {
  return { kind: "questions", answers: state.picks.map((pick) => ({
    choices: pick.choices, ...(pick.other.trim() ? { other: pick.other.trim() } : {}),
  })) };
}

/** The reducer: the next state, plus the answer when this action answers the card. */
export function questionCardStep(
  questions: readonly CardQuestion[], state: QuestionCardState, action: QuestionCardAction,
): { state: QuestionCardState; answer?: InteractionAnswer } {
  const question = questions[state.step];
  if (!question) return { state };
  const current = state.picks[state.step] ?? { choices: [], other: "" };
  const withPick = (pick: CardPick): QuestionCardState => ({
    ...state, picks: state.picks.map((entry, index) => index === state.step ? pick : entry),
  });
  switch (action.type) {
    case "pick": {
      if (question.multiSelect) {
        const has = current.choices.includes(action.label);
        const choices = has ? current.choices.filter((entry) => entry !== action.label) : [...current.choices, action.label];
        return { state: withPick({ ...current, choices }) };
      }
      const next = withPick({ choices: [action.label], other: "" });
      return answersAtOnce(questions) ? { state: next, answer: toAnswer(next) } : { state: next };
    }
    case "other": {
      /** Typing Other replaces a single choice, and sits beside the choices of a multi-select. */
      return { state: withPick({ choices: question.multiSelect ? current.choices : [], other: action.text }) };
    }
    case "submitOther": {
      if (!current.other.trim()) return { state };
      return answersAtOnce(questions) ? { state, answer: toAnswer(state) } : { state };
    }
    case "next":
      return isLastQuestion(questions, state) || !isPicked(current) ? { state } : { state: { ...state, step: state.step + 1 } };
    case "back":
      return { state: { ...state, step: Math.max(0, state.step - 1) } };
    case "submit":
      return canAdvance(questions, state) && isLastQuestion(questions, state) ? { state, answer: toAnswer(state) } : { state };
  }
}

/** The one line a finished card shrinks to: what was answered for each question. */
export function answeredLine(answer: InteractionAnswer | undefined): string {
  if (answer?.kind !== "questions") return "Cancelled";
  const parts = answer.answers.map((entry) => [...entry.choices, entry.other?.trim()].filter(Boolean).join(", "));
  return parts.filter(Boolean).join("; ") || "Cancelled";
}

/** The key digit (1 to 9) that picks option `index`, or undefined past nine. */
export function optionKey(index: number): string | undefined {
  return index < 9 ? String(index + 1) : undefined;
}
