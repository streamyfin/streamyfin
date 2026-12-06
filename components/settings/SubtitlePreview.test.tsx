import { act, render, screen, waitFor } from "@testing-library/react-native";
import type { ReactNode, Ref } from "react";

import { SubtitlePreview } from "./SubtitlePreview";

const mockPlayerProps: Record<string, unknown>[] = [];
/** The commands the preview sends to the clip's mpv. */
const mockPlayer = {
  setSubtitleScale: jest.fn(async () => undefined),
  setSubtitleStyle: jest.fn(async () => undefined),
  setSubtitleMarginY: jest.fn(async () => undefined),
  setSubtitleAlignX: jest.fn(async () => undefined),
  setSubtitleAlignY: jest.fn(async () => undefined),
  setSubtitleAssOverride: jest.fn(async () => undefined),
};

jest.mock("@/modules/mpv-player", () => {
  const { View } = require("react-native");
  const { useImperativeHandle } = require("react");
  return {
    MpvPlayerView: (
      props: Record<string, unknown> & {
        children?: ReactNode;
        ref?: Ref<unknown>;
      },
    ) => {
      useImperativeHandle(props.ref, () => mockPlayer);
      mockPlayerProps.push(props);
      return <View testID='mpv-player' />;
    },
  };
});

jest.mock("expo-asset", () => ({
  Asset: {
    fromModule: () => ({
      downloadAsync: async () => undefined,
      localUri: "file:///sample_subtitled.mp4",
    }),
  },
}));

jest.mock("@/assets/sample_subtitled.mp4", () => 1, { virtual: true });

jest.mock("@/utils/atoms/settings", () => ({
  useSettings: () => ({ settings: {} }),
}));

describe("SubtitlePreview", () => {
  beforeEach(() => {
    mockPlayerProps.length = 0;
  });

  // The clip has no sound and only shows subtitles: as a player for the user's
  // media it stopped their music on iOS and opened in picture in picture when
  // they left the app.
  it("plays the clip without background playback", async () => {
    await render(<SubtitlePreview />);
    await screen.findByTestId("mpv-player");

    const props = mockPlayerProps.at(-1);
    expect(props?.backgroundPlayback).toBe(false);
  });

  // On Android one mpv renderer runs at a time: the preview kept it while its
  // screen stayed under the player, and a remote Play never started. Only the
  // preview says it may give it up, never the player screen's film.
  // The clip that gave mpv up starts again on a new mpv once the player is
  // done, and the style set on the old one went with it.
  it("styles the clip each time it starts", async () => {
    await render(<SubtitlePreview />);
    await screen.findByTestId("mpv-player");
    const tracksReady = () =>
      act(async () => {
        const onTracksReady = mockPlayerProps.at(-1)?.onTracksReady as
          | (() => void)
          | undefined;
        onTracksReady?.();
      });

    await tracksReady();
    await waitFor(() =>
      expect(mockPlayer.setSubtitleStyle).toHaveBeenCalledTimes(1),
    );

    await tracksReady();
    await waitFor(() =>
      expect(mockPlayer.setSubtitleStyle).toHaveBeenCalledTimes(2),
    );
  });

  it("lets a player take the renderer from the clip", async () => {
    await render(<SubtitlePreview />);
    await screen.findByTestId("mpv-player");

    expect(mockPlayerProps.at(-1)?.preview).toBe(true);
  });
});
