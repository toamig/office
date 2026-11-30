import { useRef, useState, type KeyboardEvent } from "react";
import type { AgentInteraction, InteractionAnswer } from "@shared/models";
import {
  answeredLine, answersAtOnce, canAdvance, isLastQuestion, optionKey, questionCardStep, startQuestionCard,
  type CardQuestion, type QuestionCardAction, type QuestionCardState,
} from "@shared/question-card";
import { office } from "../lib/ipc";
import { Button, notifyError } from "../ui";
import { Markdown } from "./Markdown";

/** Arrow keys move between the rows of a card; the row buttons are the only tab stops inside it. */
function moveRow(event: KeyboardEvent<HTMLElement>) {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-ask-row]")];
  const at = rows.indexOf(document.activeElement as HTMLElement);
  const next = rows[Math.max(0, Math.min(rows.length - 1, at + (event.key === "ArrowDown" ? 1 : -1)))];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

/** A card the owner already answered, shrunk to its question and the answer. */
function Answered({ title, line }: { title: string; line: string }) {
  return <section className="ui-ask-card ui-ask-done" aria-label={title}>
    <span className="font-semibold">{title}</span>
    <span className="ui-muted truncate">{line}</span>
  </section>;
}

function QuestionRows({ question, state, dispatch, disabled }: {
  question: CardQuestion;
  state: QuestionCardState;
  dispatch: (action: QuestionCardAction) => void;
  disabled: boolean;
}) {
  const pick = state.picks[state.step];
  const other = useRef<HTMLInputElement>(null);
  return <div className="ui-ask-rows" role={question.multiSelect ? "group" : "radiogroup"} aria-label={question.question}>
    {question.options.map(({ label, description }, index) => {
      const active = Boolean(pick?.choices.includes(label));
      const key = optionKey(index);
      return <button key={label} type="button" data-ask-row className="ui-ask-row" disabled={disabled}
        role={question.multiSelect ? "checkbox" : "radio"} aria-checked={active} data-active={active || undefined}
        onClick={() => dispatch({ type: "pick", label })}>
        {question.multiSelect
          ? <span className="ui-ask-check" aria-hidden="true">{active ? "✓" : ""}</span>
          : <span className="ui-ask-key" aria-hidden="true">{key}</span>}
        <span className="ui-ask-text">
          <span className="font-medium">{label}</span>
          {description && <span className="ui-muted">{description}</span>}
        </span>
      </button>;
    })}
    <label className="ui-ask-row ui-ask-other" data-active={pick?.other.trim() ? true : undefined}>
      <span className="ui-ask-key" aria-hidden="true">{optionKey(question.options.length)}</span>
      <input ref={other} className="ui-ask-input" placeholder="Other" aria-label="Other answer" disabled={disabled}
        value={pick?.other ?? ""} data-ask-row
        onChange={(event) => dispatch({ type: "other", text: event.target.value })}
        onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); dispatch({ type: "submitOther" }); }
        }} />
    </label>
  </div>;
}

function Questions({ questions, pending, answer, send, sending }: {
  questions: CardQuestion[];
  pending: boolean;
  answer?: InteractionAnswer;
  send: (value: InteractionAnswer) => void;
  sending: boolean;
}) {
  const [state, setState] = useState(() => startQuestionCard(questions));
  const run = (action: QuestionCardAction) => {
    const result = questionCardStep(questions, state, action);
    setState(result.state);
    if (result.answer) send(result.answer);
  };
  const question = questions[state.step];
  if (!pending || !question) return <Answered title={questions.map((entry) => entry.question).join(" / ")} line={answeredLine(answer)} />;
  const single = answersAtOnce(questions);
  const last = isLastQuestion(questions, state);
  const onKey = (event: KeyboardEvent<HTMLElement>) => {
    const typing = (event.target as HTMLElement).tagName === "INPUT";
    if (event.key === "Escape") { (document.activeElement as HTMLElement | null)?.blur(); return; }
    if (!typing && /^[1-9]$/.test(event.key)) {
      const option = question.options[Number(event.key) - 1];
      if (option) { event.preventDefault(); run({ type: "pick", label: option.label }); }
      else if (Number(event.key) === question.options.length + 1) {
        event.preventDefault();
        event.currentTarget.querySelector<HTMLInputElement>("input.ui-ask-input")?.focus();
      }
      return;
    }
    if (event.key === "Enter" && !typing && !single && !event.defaultPrevented
      && (event.target as HTMLElement).tagName !== "BUTTON") run({ type: last ? "submit" : "next" });
    moveRow(event);
  };
  return <section className="ui-ask-card" aria-label="Questions from the agent" onKeyDown={onKey}>
    <div className="ui-ask-head">
      <strong className="ui-ask-question">{question.question}</strong>
      {questions.length > 1 && <span className="ui-muted tabular-nums">{state.step + 1} of {questions.length}</span>}
    </div>
    <QuestionRows question={question} state={state} dispatch={run} disabled={sending} />
    {!single && <div className="ui-ask-foot">
      <Button size="sm" disabled={state.step === 0 || sending} onClick={() => run({ type: "back" })}>Back</Button>
      {last
        ? <Button size="sm" variant="primary" disabled={sending || !canAdvance(questions, state)} onClick={() => run({ type: "submit" })}>Submit</Button>
        : <Button size="sm" variant="primary" disabled={sending || !canAdvance(questions, state)} onClick={() => run({ type: "next" })}>Next</Button>}
    </div>}
  </section>;
}

function Plan({ plan, pending, answer, send, sending }: {
  plan: string;
  pending: boolean;
  answer?: InteractionAnswer;
  send: (value: InteractionAnswer) => void;
  sending: boolean;
}) {
  const [keeping, setKeeping] = useState(false);
  const [reason, setReason] = useState("");
  if (!pending) {
    const line = answer?.kind === "plan" ? answer.approve ? "Approved" : `Keep planning${answer.reason ? `: ${answer.reason}` : ""}` : "Cancelled";
    return <Answered title="Review the agent’s plan" line={line} />;
  }
  return <section className="ui-ask-card" aria-label="Review the agent's plan" onKeyDown={(event) => {
    if (event.key === "Escape") (document.activeElement as HTMLElement | null)?.blur();
    else moveRow(event);
  }}>
    <strong className="ui-ask-question">Review the agent’s plan</strong>
    {plan && <Markdown>{plan}</Markdown>}
    <div className="ui-ask-rows">
      <button type="button" data-ask-row className="ui-ask-row" disabled={sending} onClick={() => send({ kind: "plan", approve: true })}>
        <span className="ui-ask-key" aria-hidden="true">1</span>
        <span className="ui-ask-text"><span className="font-medium">Approve</span><span className="ui-muted">Let the agent start on the plan.</span></span>
      </button>
      <button type="button" data-ask-row className="ui-ask-row" data-active={keeping || undefined} disabled={sending} onClick={() => setKeeping(true)}>
        <span className="ui-ask-key" aria-hidden="true">2</span>
        <span className="ui-ask-text"><span className="font-medium">Keep planning</span><span className="ui-muted">Say what to change.</span></span>
      </button>
      {keeping && <label className="ui-ask-row ui-ask-other" data-active={reason.trim() ? true : undefined}>
        <input className="ui-ask-input" autoFocus placeholder="What should change" aria-label="Note for the agent" value={reason}
          onChange={(event) => setReason(event.target.value)}
          onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); send({ kind: "plan", approve: false, reason: reason.trim() || undefined }); } }} />
      </label>}
    </div>
  </section>;
}

export function InteractionCard({ requestId, interaction, pending, answer }: {
  requestId: string;
  interaction: AgentInteraction;
  pending: boolean;
  answer?: InteractionAnswer;
}) {
  const [sending, setSending] = useState(false);
  const send = (value: InteractionAnswer) => {
    setSending(true);
    void office.invoke("permissions.interact", { id: requestId, answer: value }).catch((error: unknown) => {
      notifyError(error, "Could not send the answer", requestId);
    }).finally(() => setSending(false));
  };
  return interaction.kind === "plan"
    ? <Plan plan={interaction.plan} pending={pending} answer={answer} send={send} sending={sending} />
    : <Questions questions={interaction.questions} pending={pending} answer={answer} send={send} sending={sending} />;
}
