import escapeRegExp from "lodash/escapeRegExp";
import {
  MIN_REDACTED_HEADER_VALUE_LENGTH,
  REDACTED_PLACEHOLDER,
} from "@/constants/Privacy";
import { type RedactionRule, redactText } from "./redactText";

// OkHttp quotes the value it refuses, one with an accent for instance. This
// takes it out at any length, and from a request made before the app read the
// header. A value never holds a line break (normalizeCustomHeaders), so it
// ends with the line.
const REFUSED_VALUE: RedactionRule = {
  pattern: /(Unexpected char \S+ at \d+ in \S+ value: )[^\r\n]+/gi,
  replacement: REDACTED_PLACEHOLDER,
  keep: ([, before]) => ({ head: before.length }),
};

const rememberedValues = new Set<string>();
const redactedForms = new Set<string>();
let redactedFormsPattern: RegExp | null = null;

/** The ways a value can be written in a message besides as it was typed. */
const formsOf = (value: string): string[] => {
  const forms = [
    value,
    value.replace(/\s+/g, ""),
    // Inside a payload that was itself turned into JSON.
    JSON.stringify(value).slice(1, -1),
  ];
  // "Bearer <token>": the token is the secret, with or without its scheme.
  const credentials = /^\S+\s+(\S+)$/.exec(value)?.[1];
  if (credentials) forms.push(credentials);
  try {
    const encoded = encodeURIComponent(value);
    forms.push(encoded);
    // The bytes of its UTF-8 read as Latin-1: "é" comes back as "Ã©".
    forms.push(
      encoded.replace(/%([0-9A-F]{2})/g, (_, hex) =>
        String.fromCharCode(Number.parseInt(hex, 16)),
      ),
    );
  } catch {
    // A lone surrogate has no encoded form.
  }
  return forms;
};

/**
 * Has `redactHeaderValues` take this value out of everything written from now
 * on. Kept in memory for the session, a value replaced since included: a
 * request sent with it can still fail.
 */
export const rememberHeaderValue = (value: string): void => {
  if (rememberedValues.has(value)) return;
  rememberedValues.add(value);

  for (const form of formsOf(value)) {
    if (form.length >= MIN_REDACTED_HEADER_VALUE_LENGTH) {
      redactedForms.add(form);
    }
  }
  if (redactedForms.size === 0) return;
  // Longest first, so that a value holding another one goes whole.
  const forms = [...redactedForms]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
  redactedFormsPattern = new RegExp(`(?=(${forms}))`, "gi");
};

/**
 * Takes the values of the user's custom headers, which are secrets, out of a
 * text, and what `rules` find in it as it was.
 */
export const redactHeaderValues = (
  text: string,
  rules: readonly RedactionRule[] = [],
): string => redactText(text, [REFUSED_VALUE, ...rules], redactedFormsPattern);
