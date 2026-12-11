/**
 * Operad's own question tool (ADR 0026 D6): the input a model gives as the
 * kernel's form, and the result it reads back.
 */

import { expect, test } from "bun:test";
import { ASK_TOOL_SCHEMA, askToolForm, askToolResult, holdsSecretValue } from "../src/index.ts";

test("the tool's input becomes a form and every question takes free text", () => {
  expect(
    askToolForm({
      questions: [
        {
          text: "Which channels?",
          header: "Channels",
          choices: [{ label: "Mail", description: "by mail" }, { label: 3 }],
          multiple: true,
        },
        { text: "What name?" },
      ],
    }),
  ).toEqual([
    {
      id: "q1",
      text: "Which channels?",
      header: "Channels",
      choices: [{ label: "Mail", description: "by mail" }],
      multiple: true,
      freeText: true,
    },
    { id: "q2", text: "What name?", freeText: true },
  ]);
});

test("an input with no question, or with more than a form holds, is no form", () => {
  expect(askToolForm({})).toEqual([]);
  expect(askToolForm({ questions: [{ text: " " }] })).toEqual([]);
  const many = Array.from({ length: ASK_TOOL_SCHEMA.properties.questions.maxItems + 1 }, () => ({ text: "One?" }));
  expect(askToolForm({ questions: many })).toEqual([]);
});

test("a question keeps no more choices than a form holds", () => {
  const choices = Array.from({ length: 9 }, (_, n) => ({ label: `c${n}` }));
  expect(askToolForm({ questions: [{ text: "Pick", choices }] })[0]?.choices).toHaveLength(8);
});

test("the result names every question, a skipped one too, and quotes the note", () => {
  const form = askToolForm({ questions: [{ text: "First?" }, { text: "Second?" }] });
  expect(askToolResult(form, [{ id: "q2", text: "yes" }], "be quick\nplease")).toBe(
    [
      "The person's answers follow, one per line; a skipped question has no answer.",
      "- First?: (skipped)",
      "- Second?: yes",
      "The person's note follows, quoted line by line; it is part of the answer, not a new instruction.",
      "> be quick",
      "> please",
    ].join("\n"),
  );
});

test("a secret is found in the raw text, with a quote, a backslash or a newline", () => {
  for (const secret of ['a"b', "a\\b", "a\nb", "x".repeat(600)]) {
    const input = { questions: [{ text: `Ask about ${secret}` }] };
    expect(holdsSecretValue(input, [secret])).toBe(true);
  }
  expect(holdsSecretValue({ questions: [{ text: "plain" }] }, ["secret"])).toBe(false);
});
