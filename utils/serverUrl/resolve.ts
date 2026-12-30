import { hasHeaders } from "@/utils/customHeaders/optionalHeaders";
import { getServerUrlCandidates } from "./candidates";
import type { ServerProbe, ServerProbeOutcome } from "./types";

export type ResolveFailureReason =
  | "empty"
  | "invalid"
  | "wrong-service"
  | "unreachable"
  /** The resolution was superseded or aborted; discard the result. */
  | "cancelled";

export type ResolveResult =
  | { ok: true; url: string; meta?: Record<string, unknown> }
  | {
      ok: false;
      reason: ResolveFailureReason;
      /** The other server the address redirects to, which gave that answer. */
      redirectedTo?: string;
    };

export interface ResolveOptions {
  /** Per-candidate probe timeout in ms. Default 5000. */
  timeoutMs?: number;
  /** Abort the whole resolution (cancels every in-flight probe). */
  signal?: AbortSignal;
  /**
   * Custom proxy auth headers to send with the probe of each candidate. They
   * are secrets, so having any keeps http untried unless https gives no answer
   * at all.
   */
  headers?: (url: string) => Record<string, string>;
}

// Order in which to surface a failure when no candidate validated:
// the more specific/actionable the reason, the earlier it is reported.
const FAILURE_PRIORITY = [
  "wrong-service",
  "unreachable",
] as const satisfies ReadonlyArray<ResolveFailureReason>;

/**
 * Resolve loose user input to a single working, canonical server URL.
 *
 * Generates candidates (https-first), probes them with a per-candidate timeout,
 * and returns the first candidate (in preference order) the probe accepted.
 * They are probed in parallel, or one after the other when there are headers
 * to protect. When none work, the most actionable failure is returned.
 */
export async function resolveServerUrl(
  input: string,
  probe: ServerProbe,
  options: ResolveOptions = {},
): Promise<ResolveResult> {
  const { timeoutMs = 5000, signal, headers } = options;

  if (!input.trim()) return { ok: false, reason: "empty" };
  if (signal?.aborted) return { ok: false, reason: "cancelled" };

  const candidates = getServerUrlCandidates(input);
  if (candidates.length === 0) return { ok: false, reason: "invalid" };

  const launch = (url: string) =>
    runProbe(url, probe, timeoutMs, signal, headers?.(url));
  const guarded = candidates.some((url) => hasHeaders(headers?.(url)));

  // Launch every probe in parallel but await them in preference order
  // (https first): as soon as a preferred candidate validates, adopt it
  // without waiting for lower-priority probes still in flight (a blackholed
  // http fallback would otherwise add its full timeout to a successful
  // https resolution). With headers, each probe waits for its turn instead:
  // launched together, the http one would send them in clear text.
  const probes = guarded ? [] : candidates.map(launch);
  const outcomes: ServerProbeOutcome[] = [];
  let redirectedTo: string | undefined;
  for (let i = 0; i < candidates.length; i++) {
    const outcome = await (guarded ? launch(candidates[i]) : probes[i]);
    // An abort that lands while a probe is completing must win over its
    // result: a cancelled resolution never reports success.
    if (signal?.aborted) return { ok: false, reason: "cancelled" };
    if (outcome.status === "ok") {
      return { ok: true, url: candidates[i], meta: outcome.meta };
    }
    // Something answered, even if only to refuse: the headers stay off http,
    // and the failure to report is this one. A refusal can come from the
    // headers themselves, so it is not reported as a server out of reach.
    if (guarded && (outcome.status === "wrong-service" || outcome.answered)) {
      const failed =
        outcome.status === "unreachable" && outcome.answered === "failed";
      return {
        ok: false,
        reason: failed ? "unreachable" : "wrong-service",
        redirectedTo: outcome.redirectedTo,
      };
    }
    outcomes.push(outcome);
    redirectedTo ??= outcome.redirectedTo;
  }

  // An abort mid-flight surfaces as unreachable probes; report it for what
  // it is so callers discard the attempt instead of showing an error.
  if (signal?.aborted) return { ok: false, reason: "cancelled" };

  // Nothing validated: report the most useful failure.
  for (const reason of FAILURE_PRIORITY) {
    const hit = outcomes.find((outcome) => outcome.status === reason);
    if (hit) {
      return { ok: false, reason, redirectedTo };
    }
  }
  return { ok: false, reason: "unreachable" };
}

async function runProbe(
  url: string,
  probe: ServerProbe,
  timeoutMs: number,
  parentSignal?: AbortSignal,
  headers?: Record<string, string>,
): Promise<ServerProbeOutcome> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  parentSignal?.addEventListener("abort", abort);
  const timer = setTimeout(abort, timeoutMs);

  try {
    return await probe(url, controller.signal, headers);
  } catch {
    return { status: "unreachable" };
  } finally {
    clearTimeout(timer);
    // The outcome is known: close an answer the probe did not read to the end.
    abort();
    parentSignal?.removeEventListener("abort", abort);
  }
}
