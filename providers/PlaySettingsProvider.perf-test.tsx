import { act, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import { measureRenders } from "reassure";
import {
  PlaySettingsProvider,
  usePlaySettings,
} from "@/providers/PlaySettingsProvider";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { settingsAtom } from "@/utils/atoms/settings";

// The stream negotiation is the network boundary; the state the provider
// holds around it is what renders.
jest.mock("@/utils/jellyfin/media/getStreamUrl", () => ({
  getStreamUrl: async () => ({
    url: "https://jellyfin.example.com/Videos/item-1/stream",
    sessionId: "play-session-1",
    mediaSource: { Id: "source-1" },
  }),
}));
jest.mock("@/utils/atoms/settings", () => {
  const { atom } = jest.requireActual("jotai") as typeof import("jotai");
  return {
    getActivePlayerType: () => "mpv",
    settingsAtom: atom<{
      audioTranscodeMode?: string;
      marker?: number;
    } | null>({ audioTranscodeMode: "auto" }),
  };
});

const CONSUMERS = 20;
const SETTING_WRITES = 15;

let controls: ReturnType<typeof usePlaySettings>;

// What a play sheet or a settings row looks like: it reads the context and
// shows what would play.
const Reader = ({ index }: { index: number }) => {
  const { playSettings } = usePlaySettings();
  return (
    <Text>{`Reader ${index}: ${playSettings?.item?.Name ?? "none"}`}</Text>
  );
};

const Controls = () => {
  controls = usePlaySettings();
  return null;
};

describe("PlaySettingsProvider Performance", () => {
  test("settings writes and a play request re-render the consumers", async () => {
    const { Wrapper, getStore } = createPerfWrapper();

    await measureRenders(
      <PlaySettingsProvider>
        {Array.from({ length: CONSUMERS }, (_, index) => (
          <Reader key={index} index={index} />
        ))}
        <Controls />
      </PlaySettingsProvider>,
      {
        wrapper: Wrapper,
        beforeEach: resetPerfRunState,
        scenario: async () => {
          await screen.findByText("Reader 0: none");
          // Settings the provider does not read into its value still rebuild
          // the stream-negotiating callback each write.
          for (let i = 0; i < SETTING_WRITES; i++) {
            await act(async () => {
              getStore().set(settingsAtom, {
                audioTranscodeMode: "auto",
                marker: i,
              } as never);
            });
          }
          await act(async () => {
            await controls.setPlaySettings({
              item: { Id: "item-1", Name: "Movie 1", Type: "Movie" },
            });
          });
          await screen.findByText("Reader 0: Movie 1");
        },
      },
    );
  });
});
