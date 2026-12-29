import { REDACTED_PLACEHOLDER } from "@/constants/Privacy";
import { redactHeaderValues } from "./redactHeaderValues";
import type { RedactionRule } from "./redactText";

// Credential query parameters can appear outside scheme-anchored URLs:
// server-relative paths ("/Videos/{id}/stream?ApiKey=...") and URLs broken by
// an unencoded space escape the URL regexes, so known credential params are
// redacted wherever they occur. A value runs to the next `&`, whitespace or
// quote, so punctuation right after it goes too: over-redaction is the safe
// side of this trade.
// `userId`/`deviceId` are not credentials, but they identify the person and
// their install, so they are redacted alongside the secrets.
const CREDENTIAL_PARAM: RedactionRule = {
  pattern:
    /([?&](?:api_key|apikey|x-emby-token|access_token|token|secret|userid|deviceid)=)[^&\s"']+/gi,
  replacement: REDACTED_PLACEHOLDER,
  keep: ([, before]) => ({ head: before.length }),
};

// Whatever sits before the last @ of a URL's authority is userinfo: user and
// password, a token alone, an email as the user name, a password holding an @.
// A proxy's basic auth written into the server address would otherwise reach
// the log with every URL built on it. A / ? or # ends the authority, and so
// does a double quote: no URL holds one, and in a JSON log line it closes the
// string. A single quote stays in, as userinfo may hold one (RFC 3986).
// The match starts at the ://, not at the scheme: a long run of letters would
// be searched for one again from each of its letters.
const USERINFO: RedactionRule = {
  pattern: /(:\/\/)[^\s/?#"]*@/g,
  replacement: REDACTED_PLACEHOLDER,
  keep: ([, before]) => ({ head: before.length, tail: 1 }),
};

// The same, in a server address typed without a scheme: `user:password@host`.
// With no scheme to anchor on, only a userinfo that holds a colon counts: one
// without is indistinguishable from an email. The user name may itself be an
// email (`john@gmail.com:pw@host`), so it may hold an @; a colon and an @ after
// it are still required, so `name@example.com` and `name@example.com:8096`
// stay as they are. It starts a token (line start, whitespace, a quote or a
// parenthesis) and runs to the last @ of that token, as a password may hold
// one. The colon must be followed at once by the password, so `Error: x@y` and
// `12:30 at x@y` stay as they are, and a `scheme://` never matches as the user
// is cut short by its /. The pattern takes the token whether it holds an @ or
// not, and `keep` looks for it: a pattern that requires the @ searches
// a long token without one again from each parenthesis in it.
const SCHEMELESS_USERINFO: RedactionRule = {
  pattern: /(^|[\s"'(])[^\s/?#"':()]*:([^\s/?#"]*)/g,
  replacement: REDACTED_PLACEHOLDER,
  keep: ([, before, afterColon]) => {
    const at = afterColon.lastIndexOf("@");
    return at === -1
      ? null
      : { head: before.length, tail: afterColon.length - at };
  },
};

export const CREDENTIAL_RULES: readonly RedactionRule[] = [
  USERINFO,
  SCHEMELESS_USERINFO,
  CREDENTIAL_PARAM,
];

export const redactCredentials = (value: string): string =>
  redactHeaderValues(value, CREDENTIAL_RULES);
