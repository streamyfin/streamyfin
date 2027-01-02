import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { act, render } from "@testing-library/react-native";
import { useImperativeHandle, useRef } from "react";
import usePlaybackSpeed from "@/hooks/usePlaybackSpeed";
import { usePlayerSpeed } from "@/hooks/usePlayerSpeed";
import { defaultValues, type Settings } from "@/utils/atoms/settings";

/** What the engine on screen plays at. A new one starts at 1x. */
let engineSpeed = 0;
let engineLoads: () => void = () => {};
/** What the controls are told. */
let shownSpeed = 0;
let pickSpeed: (speed: number) => Promise<void> = async () => {};

function Engine({ ref, onLoad }: { ref?: any; onLoad: () => void }) {
  useImperativeHandle(ref, () => {
    engineSpeed = 1;
    return {
      setSpeed: async (speed: number) => {
        engineSpeed = speed;
      },
    };
  }, []);
  engineLoads = onLoad;
  return null;
}

/**
 * The phone's player page: the same one from an episode to the next, with no
 * engine until the next item, then its stream, are there.
 */
function Page({
  item,
  hasStream,
  settings,
}: {
  item: BaseItemDto | null;
  hasStream: boolean;
  settings: Settings;
}) {
  const playerRef = useRef(null);
  const { playbackSpeed } = usePlaybackSpeed(item, settings);
  const player = usePlayerSpeed(playerRef, item?.Id, playbackSpeed);
  shownSpeed = player.speed;
  pickSpeed = player.pickSpeed;
  return hasStream ? (
    <Engine ref={playerRef} onLoad={player.onEngineLoad} />
  ) : null;
}

const episode = (Id: string): BaseItemDto => ({ Id, SeriesId: "series-1" });

/** Plays the first episode, then the next one, as autoplay does. */
const playTwo = async (settings: Partial<Settings>) => {
  const page = (item: BaseItemDto | null, hasStream: boolean) => (
    <Page
      item={item}
      hasStream={hasStream}
      settings={{ ...defaultValues, ...settings }}
    />
  );
  const { rerender } = await render(page(episode("ep1"), true));
  await act(async () => engineLoads());
  const first = { engineSpeed, shownSpeed };
  await rerender(page(null, false));
  await rerender(page(episode("ep2"), false));
  await rerender(page(episode("ep2"), true));
  await act(async () => engineLoads());
  return [first, { engineSpeed, shownSpeed }];
};

test.each([
  ["1x after an episode of its own speed", { ep1: 2 }, {}, 2, 1],
  ["its own speed after 1x", { ep2: 2 }, {}, 1, 2],
  ["the series speed, twice in a row", {}, { "series-1": 1.5 }, 1.5, 1.5],
  ["the series speed after another", { ep1: 2 }, { "series-1": 1.5 }, 2, 1.5],
])(
  "the next episode plays and shows %s",
  async (_name, playbackSpeedPerMedia, playbackSpeedPerShow, first, next) => {
    expect(
      await playTwo({ playbackSpeedPerMedia, playbackSpeedPerShow } as any),
    ).toEqual([
      { engineSpeed: first, shownSpeed: first },
      { engineSpeed: next, shownSpeed: next },
    ]);
  },
);

describe("within one episode", () => {
  const page = (hasStream: boolean, settings: Partial<Settings> = {}) => (
    <Page
      item={episode("ep1")}
      hasStream={hasStream}
      settings={{ ...defaultValues, ...settings }}
    />
  );

  // The server's settings are read again each time the app comes back to the
  // front, with the film still open.
  test("plays at 1x once the server's default goes back to it", async () => {
    const { rerender } = await render(page(true, { defaultPlaybackSpeed: 2 }));
    await act(async () => engineLoads());
    expect(engineSpeed).toBe(2);

    await rerender(page(true, { defaultPlaybackSpeed: 1 }));

    expect({ engineSpeed, shownSpeed }).toEqual({
      engineSpeed: 1,
      shownSpeed: 1,
    });
  });

  // A quality change brings a new engine. With the default speed locked by the
  // server, a speed picked for everything is never saved.
  test("keeps the speed picked in the menu through a new engine", async () => {
    const locked = { defaultPlaybackSpeed: 1.5 };
    const { rerender } = await render(page(true, locked));
    await act(async () => engineLoads());
    await act(async () => pickSpeed(2));

    await rerender(page(false, locked));
    await rerender(page(true, locked));
    await act(async () => engineLoads());

    expect({ engineSpeed, shownSpeed }).toEqual({
      engineSpeed: 2,
      shownSpeed: 2,
    });
  });
});
