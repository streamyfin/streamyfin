import type { CastMediaStatus } from "@/modules/mpv-player/src/cast/Cast.types";
import { finishedCastItemStep } from "./finishedCastItem";

const status = (
  playerState: CastMediaStatus["playerState"],
  idleReason?: CastMediaStatus["idleReason"],
): CastMediaStatus => ({
  playerState,
  idleReason,
  currentItemId: null,
  streamPosition: 0,
  playbackRate: 1,
  volume: 1,
  isMuted: false,
  mediaInfo: null,
  customData: null,
});

const item = { itemId: "item-1", playSessionId: "ps-1" };

test.each([
  ["the end of an item", item, undefined, "ps-1"],
  // The receiver may leave the play session out: the item names the playback then.
  [
    "the end of an item without a play session",
    { itemId: "item-1" },
    undefined,
    "item-1",
  ],
  ["the end of the next playback", item, "ps-0", "ps-1"],
])("checks the server after %s", (_name, last, checkedKey, key) => {
  expect(
    finishedCastItemStep(status("idle", "finished"), last, checkedKey),
  ).toEqual({ action: "check", key });
});

test.each([
  // A volume change sends the idle status again.
  ["the same end sent again", status("idle", "finished"), item, "ps-1"],
  ["a stop", status("idle", "cancelled"), item, undefined],
  ["another load", status("idle", "interrupted"), item, undefined],
  [
    "a stream the receiver could not play",
    status("idle", "error"),
    item,
    undefined,
  ],
  [
    "an end before any item was seen",
    status("idle", "finished"),
    {},
    undefined,
  ],
  // Once the last item finished, the receiver drops its media session: the status goes empty within the check.
  ["an empty status", null, item, "ps-1"],
  ["an unknown state", status("unknown"), item, "ps-1"],
])("leaves the check as it is on %s", (_name, value, last, checkedKey) => {
  expect(finishedCastItemStep(value, last, checkedKey)).toEqual({
    action: "none",
  });
});

test.each(["loading", "buffering", "playing", "paused"] as const)(
  "cancels the check once the receiver is %s again",
  (playerState) => {
    expect(finishedCastItemStep(status(playerState), item, "ps-1")).toEqual({
      action: "cancel",
    });
  },
);

// A session back from its suspension heard nothing the receiver said meanwhile, and the receiver drops its media
// session once its item finished: an answer with no media, the item last heard under way or finished, is that end.
test.each([
  ["playing", status("playing")],
  ["loading", status("loading")],
  ["buffering", status("buffering")],
  ["paused", status("paused")],
  ["finished", status("idle", "finished")],
])(
  "checks the server on no media after a return, the item last heard %s",
  (_name, heardBefore) => {
    expect(finishedCastItemStep(null, item, undefined, heardBefore)).toEqual({
      action: "check",
      key: "ps-1",
    });
  },
);

test.each([
  ["stopped", status("idle", "cancelled"), undefined],
  ["failed", status("idle", "error"), undefined],
  ["nothing", undefined, undefined],
  // The end heard before the suspension was checked then.
  ["finished, its end checked", status("idle", "finished"), "ps-1"],
])(
  "leaves the check as it is on no media after a return, the item last heard %s",
  (_name, heardBefore, checkedKey) => {
    expect(finishedCastItemStep(null, item, checkedKey, heardBefore)).toEqual({
      action: "none",
    });
  },
);
