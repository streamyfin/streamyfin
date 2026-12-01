import { getDefaultStore } from "jotai";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { clearMmkv } from "@/test-utils/mmkv";

type MockedApi = {
  mock?: {
    resetHistory: () => void;
  };
};

export interface ResetPerfRunOptions {
  /** Explicit mocked Jellyfin API instance to reset instead of reading `apiAtom`. */
  api?: ReturnType<typeof makeApi>;
}

const getDefaultMockedApi = (): MockedApi | null | undefined => {
  const { apiAtom } = require("@/providers/JellyfinProvider") as {
    apiAtom?: Parameters<ReturnType<typeof getDefaultStore>["get"]>[0];
  };
  if (!apiAtom) return undefined;
  return getDefaultStore().get(apiAtom) as MockedApi | null | undefined;
};

/**
 * Resets shared state between iterative Reassure runs. Pass directly as
 * Reassure's per-run `beforeEach` (or call from a custom `beforeEach` before
 * seeding run state):
 *
 * - Clears the in-memory MMKV store so persisted settings, logs, and queues do
 *   not leak from warmup runs into measured runs.
 * - Resets axios-mock-adapter request history while keeping registered stubs.
 * - Clears any pending fake timers left behind by an earlier run.
 * - Triggers garbage collection when Node runs with `--expose-gc`.
 */
export const resetPerfRunState = (options?: ResetPerfRunOptions) => {
  clearMmkv();

  const api = options?.api ?? getDefaultMockedApi();
  api?.mock?.resetHistory();

  jest.clearAllTimers();
  globalThis.gc?.();
};
