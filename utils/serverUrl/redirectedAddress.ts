import { isHttpUrl } from "./candidates";

/**
 * The address to enter for the server a redirect took a request to, when it is one the custom
 * headers do not follow to: another host or port. The rule of the native clients
 * (modules/network-session), which also stops them at http once on https.
 *
 * That address is then given without its scheme: entered with http://, it would be sent the
 * headers in clear text at once, where without it http is only tried when https does not answer.
 *
 * @param endpoint What the request added to the server's address: taken off where the redirect
 * kept it, so that a base path stays in the address to enter.
 */
export const redirectedAddress = (
  asked: string,
  answered: string | undefined,
  endpoint = "",
): string | undefined => {
  if (!answered || !isHttpUrl(answered)) return undefined;
  const from = new URL(asked);
  const to = new URL(answered);
  if (to.hostname === from.hostname && to.port === from.port) return undefined;
  const downgraded = from.protocol === "https:" && to.protocol === "http:";
  const base =
    endpoint && to.pathname.endsWith(endpoint)
      ? to.pathname.slice(0, -endpoint.length)
      : "";
  return (downgraded ? to.host : to.origin) + base;
};
