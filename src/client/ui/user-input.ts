import type { ApplicationQuestionAnswers } from "../../shared/engine/application-tools.js";
import type { EngineQuestion } from "../../shared/engine/questions.js";
import type { RequestId } from "../../shared/engine/types.js";
import type { Translate } from "../../shared/i18n/messages.js";
import { errorMessage } from "../../shared/errors.js";
import { closestElement, isInputElement } from "../core/dom.js";
import { localizeAttribute, localizeText, setOpaqueText } from "../i18n/index.js";

type DraftAnswer = { selected: string; text: string };
type TextInput = HTMLInputElement | HTMLTextAreaElement;
type QuestionField = {
  question: EngineQuestion;
  saved: DraftAnswer;
  custom?: TextInput;
  fieldset: HTMLFieldSetElement;
};
interface QuestionCardOptions<Id extends RequestId> {
  t: Translate;
  respond(id: Id, response: { answers: ApplicationQuestionAnswers }): unknown;
  onResolved(id: Id): void;
  onError(message: string): void;
  draft?: Record<string, DraftAnswer | undefined>;
  submitLabel?: string;
  headingLabel?: string;
}

export function createUserInputCard<Id extends RequestId>(
  request: { id: Id; params?: { questions?: readonly EngineQuestion[] } },
  {
    t,
    respond,
    onResolved,
    onError,
    draft = {},
    submitLabel = "common.submitAnswer",
    headingLabel = "common.waitingForYourAnswer",
  }: QuestionCardOptions<Id>,
) {
  const card = document.createElement("section");
  card.className = "user-input-card";
  card.dataset.requestId = String(request.id);
  card.dataset.i18nIgnore = "";
  const form = document.createElement("form");
  const heading = document.createElement("strong");
  heading.className = "user-input-title";
  localizeText(heading, headingLabel, undefined, t);
  form.append(heading);
  const progress = document.createElement("p");
  progress.className = "user-input-progress";
  progress.setAttribute("aria-live", "polite");
  form.append(progress);
  const fields: QuestionField[] = [];
  const updateProgress = () => {
    const answered = fields.filter(({ question, saved }) =>
      !question.options?.length || saved.selected === "custom" ? Boolean(saved.text.trim()) : saved.selected !== "",
    ).length;
    localizeText(progress, "approvals.answeredAnsweredOfTotalQuestions", { answered, total: fields.length }, t);
  };
  const questions = request.params?.questions ?? [];
  for (const [index, question] of questions.entries()) {
    const fieldset = document.createElement("fieldset");
    fieldset.dataset.questionId = question.id;
    const legend = document.createElement("legend");
    setOpaqueText(legend, `${index + 1} / ${questions.length}${question.header ? " · " + question.header : ""}`);
    const prompt = document.createElement("p");
    prompt.className = "user-input-question";
    setOpaqueText(prompt, question.question);
    fieldset.append(legend, prompt);
    // Native question IDs are opaque data, including names such as __proto__.
    const previous = Object.hasOwn(draft, question.id) ? draft[question.id] : undefined;
    const saved =
      previous && typeof previous.selected === "string" && typeof previous.text === "string"
        ? previous
        : { selected: "", text: "" };
    if (saved !== previous)
      Object.defineProperty(draft, question.id, { value: saved, writable: true, enumerable: true, configurable: true });
    const radios: HTMLInputElement[] = [];
    const options = question.options || [];
    const hint = document.createElement("p");
    hint.className = "user-input-hint";
    localizeText(
      hint,
      options.length ? "common.chooseOneOptionForThisQuestion" : "common.enterAnAnswerForThisQuestion",
      undefined,
      t,
    );
    fieldset.append(hint);
    const customAllowed = !options.length || question.isOther === true;
    let custom: TextInput | undefined;
    const update = () => {
      for (const radio of radios) closestElement("label", radio)?.classList.toggle("selected", radio.checked);
      if (custom) {
        custom.hidden = options.length > 0 && saved.selected !== "custom";
        custom.required = !custom.hidden;
        custom.disabled = custom.hidden;
      }
    };
    function addOption(label: string, description: string | undefined, value: string) {
      const option = document.createElement("label");
      option.className = "user-input-option";
      const radio = document.createElement("input");
      radio.type = "radio";
      radio.name = `question-${request.id}-${index}`;
      radio.value = value;
      radio.required = true;
      radio.checked = saved.selected === value;
      radio.onchange = () => {
        saved.selected = value;
        update();
        updateProgress();
        if (value === "custom") custom?.focus();
      };
      const copy = document.createElement("span");
      const title = document.createElement("strong");
      setOpaqueText(title, label);
      copy.append(title);
      if (description) {
        const detail = document.createElement("small");
        setOpaqueText(detail, description);
        copy.append(detail);
      }
      option.append(radio, copy);
      fieldset.append(option);
      radios.push(radio);
    }
    options.forEach((option, optionIndex) => addOption(option.label, option.description, String(optionIndex)));
    if (options.length && customAllowed) addOption(t("approvals.writeYourOwnAnswer"), "", "custom");
    if (customAllowed) {
      const input = document.createElement(question.isSecret ? "input" : "textarea");
      if (isInputElement(input)) {
        input.type = "password";
        input.autocomplete = "off";
      } else input.rows = 2;
      input.className = "user-input-custom";
      input.setAttribute("aria-label", question.question);
      localizeAttribute(input, "placeholder", "approvals.writeYourAnswer", undefined, t);
      input.value = saved.text;
      input.oninput = () => {
        saved.text = input.value;
        input.setCustomValidity("");
        updateProgress();
      };
      fieldset.append(input);
      custom = input;
    }
    fields.push({ question, saved, custom, fieldset });
    update();
    form.append(fieldset);
  }
  updateProgress();
  const error = document.createElement("p");
  error.className = "user-input-error";
  error.setAttribute("role", "alert");
  error.hidden = true;
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "user-input-submit";
  localizeText(submit, submitLabel, undefined, t);
  form.append(error, submit);
  card.append(form);
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled || !fields.length || !form.reportValidity()) return;
    const answers: ApplicationQuestionAnswers = Object.create(null);
    for (const { question, saved, custom } of fields) {
      const answer =
        !question.options?.length || saved.selected === "custom"
          ? custom?.value.trim()
          : question.options[Number(saved.selected)]?.label;
      if (!answer) {
        if (custom) {
          custom.setCustomValidity(t("approvals.pleaseEnterAnAnswerBeforeSubmitting"));
          custom.reportValidity();
        }
        custom?.focus();
        return;
      }
      answers[question.id] = { answers: [answer] };
    }
    error.hidden = true;
    submit.disabled = true;
    localizeText(submit, "approvals.submitting", undefined, t);
    for (const { fieldset } of fields) fieldset.disabled = true;
    try {
      await respond(request.id, { answers });
      onResolved(request.id);
    } catch (failure) {
      if (!card.isConnected) return;
      setOpaqueText(error, errorMessage(failure) || t("errors.couldNotSubmitAnswer"));
      error.hidden = false;
      onError(error.textContent ?? "");
      submit.disabled = false;
      localizeText(submit, submitLabel, undefined, t);
      for (const { fieldset } of fields) fieldset.disabled = false;
    }
  };
  return card;
}
