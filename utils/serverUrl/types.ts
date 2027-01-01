/** Result of probing a single candidate URL for a specific service. */
export type ServerProbeOutcome =
  | { status: "ok"; meta?: Record<string, unknown> }
  /** `redirectedTo`: the other server a redirect led to, which gave the answer. */
  | { status: "wrong-service"; redirectedTo?: string }
  /**
   * `answered`: the server replied, to refuse the request (a 403) or because
   * it is failing (a 502, or a body that never ends). Left out, nothing is
   * known to have answered.
   */
  | {
      status: "unreachable";
      answered?: "refused" | "failed";
      redirectedTo?: string;
    };

/**
 * Validates one fully-qualified candidate URL for a given service.
 * Implementations must resolve (never reject) — map errors to "unreachable".
 * The provided signal is aborted on timeout or cancellation.
 *
 * `headers` carries the custom proxy auth headers configured for the service;
 * without them a server behind an access gateway answers 403 and would look
 * like the wrong service.
 */
export type ServerProbe = (
  url: string,
  signal: AbortSignal,
  headers?: Record<string, string>,
) => Promise<ServerProbeOutcome>;
