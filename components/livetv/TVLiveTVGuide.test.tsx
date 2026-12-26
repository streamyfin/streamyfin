import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import { createStore, Provider as JotaiProvider } from "jotai";
import { Platform } from "react-native";
import { apiAtom } from "@/providers/JellyfinProvider";
import { makeApi } from "@/test-utils/jellyfinApi";
import { TVLiveTVGuide } from "./TVLiveTVGuide";

// react-test-renderer has no native view behind TVFocusGuideView: its
// component calls setDestinations on a native ref that never exists.
const RN = jest.requireActual("react-native");
Object.defineProperty(RN, "TVFocusGuideView", {
  value: RN.View,
  configurable: true,
});

jest.mock("@/providers/JellyfinProvider", () =>
  jest
    .requireActual("@/test-utils/jellyfinProvider")
    .makeJellyfinAtomsModule(null, { Id: "user-1" }),
);
jest.mock("@/hooks/usePlayMedia", () => ({
  usePlayMedia: () => async () => {},
}));
jest.mock("@/providers/InactivityProvider", () => ({
  useInactivity: () => ({ resetInactivityTimer: () => {} }),
}));

const CHANNELS_PER_PAGE = 20;

const lineup = (total: number) => ({
  Items: Array.from({ length: total }, (_, i) => ({
    Id: `channel-${i}`,
    Name: `Channel ${i}`,
    Type: "TvChannel",
  })) satisfies BaseItemDto[],
  TotalRecordCount: total,
});

const programsFor = (channelIds: string[]) => ({
  Items: channelIds.map((id) => ({
    Id: `program-${id}`,
    Name: `Program ${id}`,
    ChannelId: id,
    StartDate: new Date(Date.now() - 60_000).toISOString(),
    EndDate: new Date(Date.now() + 60_000).toISOString(),
  })) satisfies BaseItemDto[],
});

const renderGuide = async (total: number) => {
  const api = makeApi();
  const server = { total, programsAnswer: true };
  api.mock
    .onGet(/\/LiveTv\/Channels\?/)
    .reply(() => [200, lineup(server.total)]);
  api.mock
    .onPost(/\/LiveTv\/Programs$/)
    .reply(({ data }) =>
      server.programsAnswer
        ? [200, programsFor(JSON.parse(data).ChannelIds)]
        : new Promise(() => {}),
    );
  const store = createStore();
  store.set(apiAtom, api);
  const client = new QueryClient({
    defaultOptions: {
      queries: { gcTime: Number.POSITIVE_INFINITY, retry: false },
    },
  });
  await render(
    <QueryClientProvider client={client}>
      <JotaiProvider store={store}>
        <TVLiveTVGuide />
      </JotaiProvider>
    </QueryClientProvider>,
  );
  await screen.findByText("Program channel-0");

  const shrinkLineup = async (nextTotal: number, programsAnswer = true) => {
    Object.assign(server, { total: nextTotal, programsAnswer });
    await act(async () => {
      await client.invalidateQueries({
        queryKey: ["livetv", "tv-guide", "channels"],
      });
    });
    await waitFor(() =>
      expect(screen.queryByText(`Channel ${nextTotal}`)).toBeNull(),
    );
  };
  return { shrinkLineup };
};

// On Android TV, whatever holds the focus must outlive a shorter lineup: once
// it is gone, the first tab takes the focus and opens.
test("keeps the paging row when the lineup shrinks to one page", async () => {
  const { shrinkLineup } = await renderGuide(CHANNELS_PER_PAGE * 2);
  const next = screen.getByText("live_tv.next");

  await shrinkLineup(CHANNELS_PER_PAGE - 1);

  expect(screen.getByText("live_tv.next")).toBe(next);
});

test("keeps the paging row when the lineup empties", async () => {
  const { shrinkLineup } = await renderGuide(CHANNELS_PER_PAGE * 2);
  const next = screen.getByText("live_tv.next");

  await shrinkLineup(0);

  await screen.findByText("live_tv.no_programs");
  expect(screen.getByText("live_tv.next")).toBe(next);
});

test("goes back to the last page when the lineup shrinks", async () => {
  const { shrinkLineup } = await renderGuide(CHANNELS_PER_PAGE * 3);
  await fireEvent.press(screen.getByText("live_tv.next"));
  await fireEvent.press(screen.getByText("live_tv.next"));
  await screen.findByText(`Program channel-${CHANNELS_PER_PAGE * 2}`);

  await shrinkLineup(CHANNELS_PER_PAGE * 2);

  await screen.findByText(`Program channel-${CHANNELS_PER_PAGE}`);
  expect(screen.queryByText("live_tv.no_programs")).toBeNull();
});

test("keeps the programs on screen while those of a shorter lineup load", async () => {
  const { shrinkLineup } = await renderGuide(3);

  await shrinkLineup(2, false);

  expect(screen.getByText("Program channel-0")).toBeOnTheScreen();
});

// The controls that ask the native side for the focus.
const focusSeekers = () =>
  screen.container.queryAll((view) => view.props.hasTVPreferredFocus === true);

// Android TV cannot give the focus back once the whole grid is gone.
test("the paging row takes the focus of a program when the lineup empties", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  const { shrinkLineup } = await renderGuide(CHANNELS_PER_PAGE * 2);
  await fireEvent(screen.getByText("Program channel-0"), "focusCapture");

  await shrinkLineup(0);

  await screen.findByText("live_tv.no_programs");
  const [taker, ...others] = focusSeekers();
  expect(others).toEqual([]);
  expect(within(taker).getByText("live_tv.previous")).toBeOnTheScreen();
});

test("the paging row leaves the focus alone when no program had it", async () => {
  jest.replaceProperty(Platform, "OS", "android");
  const { shrinkLineup } = await renderGuide(CHANNELS_PER_PAGE * 2);

  await shrinkLineup(0);

  await screen.findByText("live_tv.no_programs");
  expect(focusSeekers()).toEqual([]);
});

test("shows no paging row for a lineup of one page", async () => {
  await renderGuide(CHANNELS_PER_PAGE);

  expect(screen.queryByText("live_tv.next")).toBeNull();
});
