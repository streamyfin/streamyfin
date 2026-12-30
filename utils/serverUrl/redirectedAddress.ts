import { isHttpUrl } from "./candidates";

/**
 * The address to enter for the server a redirect took a request to, when it is one the custom
 * headers do not follow to: another host or port. The rule of the native clients
 * (modules/network-session), which also stops them at http once on https.
 *
 * That address is then given without its scheme: entered with http://, it would be sent the
 * headers in clear text at once, where without it http is only tried when https does not answer.
 */
export const redirectedAddress = (
  asked: string,
  answered: string | undefined,
): string | undefined => {
  if (!answered || !isHttpUrl(answered)) return undefined;
  const from = new URL(asked);
  const to = new URL(answered);
  if (to.hostname === from.hostname && to.port === from.port) return undefined;
  const downgraded = from.protocol === "https:" && to.protocol === "http:";
  return downgraded ? to.host : to.origin;
};
