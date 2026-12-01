import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createStore, Provider as JotaiProvider } from "jotai";
import { type ReactNode, useState } from "react";

export type PerfStore = ReturnType<typeof createStore>;

/**
 * A fresh QueryClient per mount, so every Reassure run starts with a cold
 * cache, and nothing is garbage collected or retried mid measurement.
 */
export const usePerfQueryClient = () =>
  useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
        },
      }),
  )[0];

export const QueryWrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={usePerfQueryClient()}>
    {children}
  </QueryClientProvider>
);

export const JotaiQueryWrapper = ({ children }: { children: ReactNode }) => (
  <JotaiProvider>
    <QueryWrapper>{children}</QueryWrapper>
  </JotaiProvider>
);

/**
 * Creates a fresh Jotai store (optionally seeded) and a fresh QueryClient on
 * every mount, so each iterative Reassure run starts from identical state.
 * Call `getStore()` inside a scenario to mutate atoms on the mounted store.
 */
export const createPerfWrapper = (seedStore?: (store: PerfStore) => void) => {
  let activeStore: PerfStore | undefined;

  const Wrapper = ({ children }: { children: ReactNode }) => {
    const [store] = useState(() => {
      const nextStore = createStore();
      seedStore?.(nextStore);
      activeStore = nextStore;
      return nextStore;
    });
    const queryClient = usePerfQueryClient();

    return (
      <JotaiProvider store={store}>
        <QueryClientProvider client={queryClient}>
          {children}
        </QueryClientProvider>
      </JotaiProvider>
    );
  };

  const getStore = (): PerfStore => {
    if (!activeStore) {
      throw new Error(
        "createPerfWrapper: getStore() called before Wrapper mounted",
      );
    }
    return activeStore;
  };

  return { Wrapper, getStore };
};
