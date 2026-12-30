import { rememberHeaderValue } from "@/utils/redactHeaderValues";
import type { CustomHeader } from "./types";

/** RFC 7230 token characters — anything else is not a legal header name. */
const HEADER_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * Headers the app sets itself. A custom header of the same name would replace
 * the Jellyfin session token (or a service's own token) and log the user out,
 * so it is dropped instead of sent. `X-Emby-*` are the aliases Jellyfin still
 * accepts for the same credentials.
 */
const RESERVED_HEADER_NAMES = new Set([
  "authorization",
  "x-emby-authorization",
  "x-emby-token",
]);

/** OkHttp throws on anything but a tab and printable ASCII, and quotes the value. */
const REFUSED_IN_VALUE_RE = /[^\t\x20-\x7e]/u;
/** Anything that is not one of the characters of HEADER_NAME_RE. */
const REFUSED_IN_NAME_RE = /[^!#$%&'*+\-.^_`|~0-9A-Za-z]/u;

/** Spaces and characters without a drawing of their own, invisible in a sentence. */
const isInvisible = (character: string): boolean =>
  character.trim() === "" ||
  /[\u0080-\u009f\u00ad\u200b-\u200f\u2028-\u202e\u2060-\u2064]/.test(
    character,
  ) ||
  character < " " ||
  character === "\u007f";

const firstRefused = (text: string, refused: RegExp): string | undefined => {
  // As it is sent: what surrounds it is trimmed.
  const character = refused.exec(text.trim())?.[0];
  if (character === undefined || !isInvisible(character)) return character;
  const code = character.codePointAt(0) ?? 0;
  return `U+${code.toString(16).toUpperCase().padStart(4, "0")}`;
};

/**
 * The first character of a header's value that no request can carry, as the
 * user is told of it, or undefined. The same rule on every platform: iOS sends
 * some of them, but not the same bytes for a request and for a video.
 */
export const refusedInHeaderValue = (value: string): string | undefined =>
  firstRefused(value, REFUSED_IN_VALUE_RE);

/** The same for a header's name, which takes no space either. */
export const refusedInHeaderName = (name: string): string | undefined =>
  firstRefused(name, REFUSED_IN_NAME_RE);

const isRefused = ({ key, value }: CustomHeader): boolean =>
  Boolean(refusedInHeaderName(key) || refusedInHeaderValue(value));

/** One that is on and named, and left out of every request for a character it holds. */
const isLeftOut = (header: CustomHeader): boolean =>
  header.enabled && header.key.trim() !== "" && isRefused(header);

/** The headers left out of every request for a character they hold, by name. */
export const refusedHeaderNames = (
  headers?: CustomHeader[] | null,
): string[] => [
  ...new Set(headers?.filter(isLeftOut).map(({ key }) => key.trim())),
];

/** The first of them. */
export const refusedHeaderName = (
  headers?: CustomHeader[] | null,
): string | undefined => refusedHeaderNames(headers)[0];

/**
 * The rows to store for what an editor holds: a name or a value that cannot be
 * sent keeps the one stored before it, and a new row that has one is left out.
 *
 * `stored` is read only when there is one. An open editor holds a row it added
 * without its SecureStore key, so such a row is found by its name.
 */
export function savableHeaders(
  headers: CustomHeader[],
  stored: () => CustomHeader[],
): CustomHeader[] {
  if (!headers.some(isRefused)) return headers;

  const before = stored();
  return headers.flatMap((header) => {
    if (!isRefused(header)) return [header];
    const kept = before.find((row) =>
      header.secureValueKey
        ? row.secureValueKey === header.secureValueKey
        : row.key.trim().toLowerCase() === header.key.trim().toLowerCase(),
    );
    if (kept) {
      return [
        {
          ...header,
          key: refusedInHeaderName(header.key) ? kept.key : header.key,
          value: refusedInHeaderValue(header.value) ? kept.value : header.value,
          secureValueKey: kept.secureValueKey,
        },
      ];
    }
    // Stored under another address and moved here, not typed: it goes along, to
    // be corrected.
    return header.secureValueKey ? [header] : [];
  });
}

/** The header map `normalizeCustomHeaders` makes, for rows that are only read. */
function sendableHeaders(
  headers?: CustomHeader[] | null,
): Record<string, string> {
  const result: Record<string, string> = {};
  const seenKeys = new Set<string>();

  for (const header of headers ?? []) {
    if (
      !header ||
      typeof header.key !== "string" ||
      typeof header.value !== "string" ||
      !header.enabled
    ) {
      continue;
    }

    const key = header.key.trim();
    const value = header.value.trim();
    const normalizedKey = key.toLowerCase();

    if (
      HEADER_NAME_RE.test(key) &&
      value &&
      !refusedInHeaderValue(value) &&
      !RESERVED_HEADER_NAMES.has(normalizedKey) &&
      !seenKeys.has(normalizedKey)
    ) {
      result[key] = value;
      seenKeys.add(normalizedKey);
    }
  }

  return result;
}

/**
 * Converts stored header entries into a plain header map, dropping everything
 * that must never reach a request: disabled, blank, malformed, or duplicated
 * (case-insensitively) entries. The single source of truth for every call site
 * that turns configuration into request headers, and so where the log learns
 * which values to keep out.
 */
export function normalizeCustomHeaders(
  headers?: CustomHeader[] | null,
): Record<string, string> {
  const result = sendableHeaders(headers);
  Object.values(result).forEach(rememberHeaderValue);
  return result;
}

/**
 * The stored rows that survive `normalizeCustomHeaders`, in row form. Used
 * where rows are persisted rather than sent — a preset that was added but only
 * half filled in must not reach storage, where it would sit as a dead row and
 * hold a SecureStore key for an empty secret.
 */
export function usableCustomHeaders(
  headers?: CustomHeader[] | null,
): CustomHeader[] {
  const usableKeys = new Set(Object.keys(sendableHeaders(headers)));

  return (headers ?? []).filter((header) => {
    const key = header?.key?.trim();
    if (!key || !usableKeys.has(key)) return false;
    // Only the first row of a duplicated name is the one that is sent.
    usableKeys.delete(key);
    return true;
  });
}

/**
 * The rows typed with a server's address, for its check: without the ones half
 * filled in, and with those that cannot be sent, which the check names.
 * Undefined when nothing is left, which keeps the headers already saved.
 */
export function typedHeaders(
  headers: CustomHeader[],
): CustomHeader[] | undefined {
  const usable = new Set(usableCustomHeaders(headers));
  const typed = headers.filter(
    (header) => usable.has(header) || isLeftOut(header),
  );
  return typed.length > 0 ? typed : undefined;
}
