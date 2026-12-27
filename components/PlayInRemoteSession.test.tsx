import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import i18next from "i18next";
import { createStore } from "jotai";
import { initReactI18next } from "react-i18next";
import { Alert } from "react-native";
import { PlayInRemoteSessionButton } from "@/components/PlayInRemoteSession";
import { apiAtom } from "@/providers/JellyfinProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import en from "@/translations/en.json";
import { settingsAtom } from "@/utils/atoms/settings";

jest.mock("react-i18next", () =>
  jest.requireActual("@/test-utils/realI18next"),
);
jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);
jest.mock("@/hooks/useHaptic", () => ({ useHaptic: () => () => {} }));

beforeAll(() =>
  i18next.use(initReactI18next).init({
    lng: "en",
    resources: { en: { translation: en } },
  }),
);

const RESUME_TICKS = 90 * 10_000_000;
const item: BaseItemDto = {
  Id: "movie-1",
  Name: "The Movie",
  Type: "Movie",
  UserData: { PlaybackPositionTicks: RESUME_TICKS, Key: "x" },
};

const api = createStore().get(apiAtom) as unknown as ReturnType<typeof makeApi>;

const renderButton = async ({
  shown = item,
  mediaSourceId,
  showResumeDialog = false,
}: {
  shown?: BaseItemDto;
  mediaSourceId?: string;
  showResumeDialog?: boolean;
} = {}) => {
  const { Wrapper } = createPerfWrapper((store) =>
    store.set(settingsAtom, { showResumeDialog }),
  );
  await render(
    <PlayInRemoteSessionButton item={shown} mediaSourceId={mediaSourceId} />,
    { wrapper: Wrapper },
  );
};

const tick = () => act(() => jest.advanceTimersByTimeAsync(10));
const openList = async () => {
  await fireEvent.press(screen.getByTestId("play-in-remote-session"));
  await tick();
};
const pickDevice = async () => {
  await fireEvent.press(screen.getByText("Living room"));
  await tick();
};
const played = () =>
  api.mock.history.post.map((request) => {
    const url = new URL(request.url ?? "");
    return { path: url.pathname, ...Object.fromEntries(url.searchParams) };
  });
const playRequest = (position: number) => ({
  path: "/Sessions/session-tv/Playing",
  playCommand: "PlayNow",
  itemIds: "movie-1",
  startPositionTicks: String(position),
});
const answer = async (index: number) => {
  const buttons = jest.mocked(Alert.alert).mock.calls[0][2];
  await act(async () => buttons?.[index].onPress?.());
  await tick();
};

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.spyOn(console, "error").mockImplementation(() => {});
  jest.spyOn(console, "log").mockImplementation(() => {});
  api.mock.reset();
  api.mock.onGet(/\/Sessions/).reply(200, [
    {
      Id: "session-tv",
      DeviceId: "tv",
      DeviceName: "Living room",
      UserName: "alex",
      Client: "Jellyfin Web",
    },
  ]);
  api.mock.onPost(/\/Playing/).reply(204);
});

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

test("asks the server for sessions only while the list is open", async () => {
  await renderButton();
  await act(() => jest.advanceTimersByTimeAsync(20_000));
  expect(api.mock.history.get).toHaveLength(0);

  await openList();
  expect(api.mock.history.get).toHaveLength(1);
  await act(() => jest.advanceTimersByTimeAsync(5_000));
  expect(api.mock.history.get).toHaveLength(2);

  await fireEvent.press(screen.getByTestId("close-remote-sessions"));
  await act(() => jest.advanceTimersByTimeAsync(20_000));
  expect(api.mock.history.get).toHaveLength(2);
});

test("says no device was found when there is none", async () => {
  await renderButton();
  api.mock.reset();
  api.mock.onGet(/\/Sessions/).reply(200, []);
  await openList();
  expect(screen.getByText("No devices found")).toBeTruthy();
});

test("plays the selected version from its resume point and closes the list", async () => {
  await renderButton({ mediaSourceId: "version-2" });
  await openList();
  await pickDevice();
  expect(played()).toEqual([
    { ...playRequest(RESUME_TICKS), mediaSourceId: "version-2" },
  ]);
  expect(screen.queryByText("Living room")).toBeNull();
  expect(Alert.alert).not.toHaveBeenCalled();
});

test("sends position 0 for an item with no progress, without asking", async () => {
  await renderButton({
    shown: { Id: "movie-1", Type: "Movie" },
    showResumeDialog: true,
  });
  await openList();
  await pickDevice();
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(played()).toEqual([playRequest(0)]);
});

test.each([
  ["play from the start", 1, 0],
  ["continue", 2, RESUME_TICKS],
])("asks first when the setting is on: %s", async (_, button, position) => {
  await renderButton({ showResumeDialog: true });
  await openList();
  await pickDevice();
  expect(played()).toEqual([]);
  expect(screen.getByText("Living room")).toBeTruthy();
  await answer(button);
  expect(played()).toEqual([playRequest(position)]);
  expect(screen.queryByText("Living room")).toBeNull();
});

test("sends nothing and keeps the list when the question is cancelled", async () => {
  await renderButton({ showResumeDialog: true });
  await openList();
  await pickDevice();
  await answer(0);
  expect(played()).toEqual([]);
  expect(screen.getByText("Living room")).toBeTruthy();
});

test("keeps the list open and names the device when the request is refused", async () => {
  await renderButton();
  api.mock.resetHandlers();
  api.mock
    .onGet(/\/Sessions/)
    .reply(200, [
      { Id: "session-tv", DeviceId: "tv", DeviceName: "Living room" },
    ]);
  api.mock.onPost(/\/Playing/).reply(403);
  await openList();
  await pickDevice();
  expect(Alert.alert).toHaveBeenCalledWith(
    "Could not start playing on Living room.",
  );
  expect(screen.getByText("Living room")).toBeTruthy();
});

test("ignores a second press while the first is on its way", async () => {
  await renderButton();
  api.mock.resetHandlers();
  api.mock
    .onGet(/\/Sessions/)
    .reply(200, [
      { Id: "session-tv", DeviceId: "tv", DeviceName: "Living room" },
    ]);
  api.mock
    .onPost(/\/Playing/)
    .reply(
      () => new Promise((resolve) => setTimeout(() => resolve([204]), 1_000)),
    );
  await openList();
  await pickDevice();
  await pickDevice();
  expect(played()).toHaveLength(1);
  await act(() => jest.advanceTimersByTimeAsync(1_000));
  expect(screen.queryByText("Living room")).toBeNull();
});

// The first request answers late with `status`, every later one not at all.
const answerFirstLate = (status: number) => {
  api.mock.resetHandlers();
  api.mock
    .onGet(/\/Sessions/)
    .reply(200, [
      { Id: "session-tv", DeviceId: "tv", DeviceName: "Living room" },
    ]);
  api.mock
    .onPost(/\/Playing/)
    .replyOnce(
      () =>
        new Promise((resolve) => setTimeout(() => resolve([status]), 1_000)),
    )
    .onPost(/\/Playing/)
    .reply(() => new Promise(() => {}));
};

test.each([204, 403])(
  "leaves a list opened again alone when an earlier one's request answers %i",
  async (status) => {
    await renderButton();
    answerFirstLate(status);
    await openList();
    await pickDevice();
    await fireEvent.press(screen.getByTestId("close-remote-sessions"));
    await openList();
    await pickDevice();
    expect(played()).toHaveLength(2);
    await act(() => jest.advanceTimersByTimeAsync(1_000));
    expect(screen.getByText("Living room")).toBeTruthy();
    expect(Alert.alert).not.toHaveBeenCalled();
  },
);
