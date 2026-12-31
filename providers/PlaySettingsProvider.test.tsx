import { act, render, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import type { getStreamUrl } from "@/utils/jellyfin/media/getStreamUrl";
import { PlaySettingsProvider, usePlaySettings } from "./PlaySettingsProvider";

const streamUrl = {
  url: "https://jellyfin.example.com/stream",
  sessionId: "session-1",
  mediaSource: { Id: "source-1" },
};
const mockGetStreamUrl = jest.fn(async (..._args: unknown[]) => streamUrl);

jest.mock("@/utils/jellyfin/media/getStreamUrl", () => ({
  getStreamUrl: (...args: Parameters<typeof getStreamUrl>) =>
    mockGetStreamUrl(...args),
}));
jest.mock("@/utils/atoms/settings", () => {
  const { atom } = jest.requireActual("jotai") as typeof import("jotai");
  return {
    getActivePlayerType: () => "mpv",
    settingsAtom: atom({ audioTranscodeMode: "auto" }),
  };
});
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai") as typeof import("jotai");
  return {
    apiAtom: atom({ basePath: "https://jellyfin.example.com" }),
    userAtom: atom({ Id: "user-1" }),
  };
});

let playSettings: ReturnType<typeof usePlaySettings>;

const Probe = () => {
  playSettings = usePlaySettings();
  return (
    <Text>{`item:${playSettings.playSettings?.item?.Name ?? "none"} url:${
      playSettings.playUrl ?? "none"
    }`}</Text>
  );
};

const mount = () =>
  render(
    <PlaySettingsProvider>
      <Probe />
    </PlaySettingsProvider>,
  );

const item = { Id: "item-1", Name: "Movie 1", Type: "Movie" } as never;

describe("PlaySettingsProvider", () => {
  beforeEach(() => {
    mockGetStreamUrl.mockClear();
  });

  it("throws when the context is read outside the provider", async () => {
    const Bad = () => {
      usePlaySettings();
      return null;
    };
    await expect(render(<Bad />)).rejects.toThrow(
      "usePlaySettings must be used within a PlaySettingsProvider",
    );
  });

  it("negotiates the stream and publishes url, session and source", async () => {
    await mount();

    expect(screen.getByText("item:none url:none")).toBeTruthy();

    let result: unknown;
    await act(async () => {
      result = await playSettings.setPlaySettings({ item });
    });

    expect(result).toEqual(streamUrl);
    expect(mockGetStreamUrl).toHaveBeenCalledTimes(1);
    // The item names no default audio track: the server chooses it.
    expect(mockGetStreamUrl).toHaveBeenCalledWith(
      expect.objectContaining({ audioStreamIndex: undefined }),
    );
    expect(screen.getByText(`item:Movie 1 url:${streamUrl.url}`)).toBeTruthy();
    expect(playSettings.playSessionId).toBe(streamUrl.sessionId);
    expect(playSettings.mediaSource).toEqual(streamUrl.mediaSource);
  });

  it("hands the updater the previous settings", async () => {
    await mount();

    await act(async () => {
      await playSettings.setPlaySettings({ item });
    });

    let received: unknown;
    await act(async () => {
      await playSettings.setPlaySettings((prev) => {
        received = prev;
        return {
          item: { Id: "item-1", Name: "Movie 2", Type: "Movie" } as never,
        };
      });
    });

    expect((received as { item: { Name: string } }).item.Name).toBe("Movie 1");
    expect(screen.getByText(/item:Movie 2/)).toBeTruthy();
  });

  it("clears the settings on null without negotiating", async () => {
    await mount();

    await act(async () => {
      await playSettings.setPlaySettings({ item });
    });
    mockGetStreamUrl.mockClear();

    let result: unknown;
    await act(async () => {
      result = await playSettings.setPlaySettings(null);
    });

    expect(result).toBeNull();
    expect(mockGetStreamUrl).not.toHaveBeenCalled();
    // The last negotiated url is kept; only the settings clear.
    expect(screen.getByText(/item:none/)).toBeTruthy();
  });

  it("sets offline settings without negotiating", async () => {
    await mount();

    await act(async () => {
      playSettings.setOfflineSettings({ item });
    });

    expect(mockGetStreamUrl).not.toHaveBeenCalled();
    expect(screen.getByText(/item:Movie 1/)).toBeTruthy();
  });
});
