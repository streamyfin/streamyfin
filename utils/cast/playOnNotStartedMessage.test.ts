import type { TFunction } from "i18next";
import type { RemoteLoadOutcome } from "@/modules/mpv-player/src/cast/Cast.types";
import { playOnNotStartedMessage } from "./playOnNotStartedMessage";

const t = ((key: string, { name }: { name: string }) =>
  `${key} ${name}`) as unknown as TFunction;

test.each<[RemoteLoadOutcome, string | null]>([
  ["loaded", null],
  // A newer play took its place: nothing failed.
  ["superseded", null],
  ["timedOut", "player.play_on_did_not_start Tablet"],
  ["failed", "home.sessions.play_failed Tablet"],
  ["notSent", "home.sessions.play_failed Tablet"],
])("a play %s says %s", (outcome, message) => {
  expect(playOnNotStartedMessage(t, { outcome }, "Tablet")).toBe(message);
});
