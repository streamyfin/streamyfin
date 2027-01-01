import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, render, screen } from "@testing-library/react-native";
import { Provider } from "jotai";
import { MusicTrackItem } from "@/components/music/MusicTrackItem";
import { deleteTrack, downloadTrack } from "@/providers/AudioStorage";
import { fakeAudioDownloads } from "@/test-utils/fakeAudioDownloads";

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);

jest.mock("@/providers/JellyfinProvider", () =>
  jest
    .requireActual("@/test-utils/jellyfinProvider")
    .makeJellyfinAtomsModule(
      jest.requireActual("@/test-utils/jellyfinApi").makeApi(),
    ),
);
jest.mock("@/providers/MusicPlayerProvider", () => ({
  useMusicPlayer: () => ({
    playTrack: () => {},
    currentTrack: null,
    isPlaying: false,
    loadingTrackId: null,
  }),
}));
jest.mock(
  "@/hooks/useNetworkStatus",
  () => jest.requireActual("@/test-utils/appProviders").networkStatusModule,
);
jest.mock(
  "expo-file-system",
  () => jest.requireActual("@/test-utils/fileSystem").fileSystemModule,
);
jest.mock(
  "@/modules",
  () =>
    jest.requireActual("@/test-utils/fakeAudioDownloads").audioDownloadsModule,
);
jest.mock("@expo/vector-icons", () => ({
  Ionicons: ({ name }: { name: string }) => {
    const { View } = jest.requireActual("react-native");
    return <View testID={`icon ${name}`} />;
  },
}));

const renderTrack = (track: BaseItemDto) =>
  render(
    <Provider>
      <MusicTrackItem track={track} />
    </Provider>,
  );

const imageUris = () =>
  screen
    .queryAllByTestId(/^image /)
    .map((node) => node.props.testID.replace("image ", ""));

test("shows the album's image when the track carries its tag", async () => {
  await renderTrack({
    Id: "track-1",
    Name: "Song",
    AlbumId: "album-1",
    AlbumPrimaryImageTag: "tag-a",
  });

  const [uri] = imageUris();
  expect(uri).toContain("/Items/album-1/Images/Primary");
  expect(uri).toContain("tag=tag-a");
});

// A placeholder beats a 404: the old URL was built without any tag.
test("shows the placeholder when the track has no image at all", async () => {
  await renderTrack({ Id: "track-2", Name: "Song", AlbumId: "album-1" });

  expect(imageUris()).toEqual([]);
});

describe("a song's download", () => {
  const mark = () => screen.queryByTestId("icon checkmark-circle");
  const ring = () => screen.queryByTestId("download-ring");
  const percent = () => ring()?.props.accessibilityValue.now;
  const start = (itemId: string) =>
    act(async () => {
      await downloadTrack(itemId, "https://jellyfin.example/stream", {
        permanent: true,
      });
    });

  // The row stayed as it was until the file was there: the press seemed lost.
  test("shows from the press on, how far it is, and that it is here", async () => {
    await renderTrack({ Id: "track-3", Name: "Song" });
    expect(ring()).toBeNull();

    await start("track-3");
    expect(ring()).toBeOnTheScreen();
    expect(percent()).toBe(0);

    await act(async () => fakeAudioDownloads.progress("track-3", 0.42));
    expect(percent()).toBe(42);

    await act(async () => fakeAudioDownloads.complete("track-3"));
    expect(ring()).toBeNull();
    expect(mark()).toBeOnTheScreen();

    await act(async () => {
      await deleteTrack("track-3");
    });
    expect(mark()).toBeNull();
  });

  test("a row opened meanwhile shows how far it is", async () => {
    await start("track-4");
    fakeAudioDownloads.progress("track-4", 0.7);
    await renderTrack({ Id: "track-4", Name: "Song" });
    expect(percent()).toBe(70);
  });

  test("a failed one leaves the row as before", async () => {
    await renderTrack({ Id: "track-5", Name: "Song" });
    await start("track-5");
    await act(async () => fakeAudioDownloads.fail("track-5"));
    expect(ring()).toBeNull();
    expect(mark()).toBeNull();
  });
});
