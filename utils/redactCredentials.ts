import { REDACTED_PLACEHOLDER } from "@/constants/Privacy";

// Credential query parameters can appear outside scheme-anchored URLs:
// server-relative paths ("/Videos/{id}/stream?ApiKey=...") and URLs broken by
// an unencoded space escape the URL regexes, so known credential params are
// redacted wherever they occur. A value runs to the next `&`, whitespace or
// quote, so punctuation right after it goes too: over-redaction is the safe
// side of this trade.
// `userId`/`deviceId` are not credentials, but they identify the person and
// their install, so they are redacted alongside the secrets.
const CREDENTIAL_PARAM_PATTERN =
  /([?&](?:api_key|apikey|x-emby-token|access_token|token|secret|userid|deviceid)=)[^&\s"']+/gi;

// Whatever sits before the last @ of a URL's authority is userinfo: user and
// password, a token alone, an email as the user name, a password holding an @.
// A proxy's basic auth written into the server address would otherwise reach
// the log with every URL built on it. A / ? or # ends the authority, and so
// does a double quote: no URL holds one, and in a JSON log line it closes the
// string. A single quote stays in, as userinfo may hold one (RFC 3986).
const USERINFO_PATTERN = /([a-z][a-z0-9+.-]*:\/\/)[^\s/?#"]*@/gi;

// The same, in a server address typed without a scheme: `user:password@host`.
// With no scheme to anchor on, only a userinfo that holds a colon counts: one
// without is indistinguishable from an email. The user name may itself be an
// email (`john@gmail.com:pw@host`), so it may hold an @; a colon and an @ after
// it are still required, so `name@example.com` and `name@example.com:8096`
// stay as they are. It starts a token (line start, whitespace, a quote or a
// parenthesis) and runs to the last @ of that token, as a password may hold
// one. The colon must be followed at once by the password, so `Error: x@y` and
// `12:30 at x@y` stay as they are, and a `scheme://` never matches as the user
// is cut short by its /.
const SCHEMELESS_USERINFO_PATTERN = /(^|[\s"'(])[^\s/?#"':()]*:[^\s/?#"]*@/g;

export const redactCredentials = (value: string): string =>
  value
    .replace(USERINFO_PATTERN, `$1${REDACTED_PLACEHOLDER}@`)
    .replace(SCHEMELESS_USERINFO_PATTERN, `$1${REDACTED_PLACEHOLDER}@`)
    .replace(CREDENTIAL_PARAM_PATTERN, `$1${REDACTED_PLACEHOLDER}`);
