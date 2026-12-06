/**
 * Stands in for a secret or an identifier in anything the app writes out: the
 * exportable app log, Sentry events, the plugin settings it logs.
 */
export const REDACTED_PLACEHOLDER = "[redacted]";

/**
 * How long a token copied from the account stays on the clipboard of an
 * iPhone, then of every Apple device it reached through Universal Clipboard:
 * long enough to paste it elsewhere, short enough not to linger. iOS removes
 * it itself; Android has no such option, the copy is marked sensitive there.
 */
export const COPIED_TOKEN_LIFETIME_MS = 2 * 60 * 1000;
