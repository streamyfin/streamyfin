import { NO_REMOTE_TARGET } from "@/modules/mpv-player/src/cast/Cast.types";
import { CastNative } from "@/modules/mpv-player/src/cast/CastModule";
import {
  type CastDoubleState,
  castDoubleTarget,
  createCastDoubleState,
  playOnDoubleTarget,
} from "@/test-utils/cast";
import { makeApi } from "@/test-utils/jellyfinApi";
import { controlTablet, letGoOfTablet, tabletPlays } from "@/test-utils/playOn";
import { remoteTransport } from "./remoteTransport";

let mockCast: CastDoubleState = createCastDoubleState();
jest.mock("@/modules/mpv-player/src/cast/CastModule", () => ({
  __esModule: true,
  CastNative: require("@/test-utils/cast").castDoubleModule(() => mockCast),
}));

beforeEach(() => {
  mockCast = createCastDoubleState();
});
afterEach(letGoOfTablet);

test("a Cast receiver is driven through its session", async () => {
  mockCast.remoteTarget = castDoubleTarget("connected");
  await remoteTransport()?.pause();
  await remoteTransport()?.seek(12);
  expect(CastNative?.pause).toHaveBeenCalledWith("session-1");
  expect(CastNative?.seek).toHaveBeenCalledWith(12, "session-1");
});

test("a Play On device is driven through the server", async () => {
  mockCast.remoteTarget = playOnDoubleTarget();
  const api = makeApi();
  await controlTablet(api, tabletPlays({ Id: "film" }, 30));
  await remoteTransport()?.pause();
  await remoteTransport()?.seek(12);
  await remoteTransport()?.play();
  expect(
    api.mock.history.post.map(({ url = "" }) => new URL(url).pathname),
  ).toEqual([
    "/Sessions/session-tablet/Playing/Pause",
    "/Sessions/session-tablet/Playing/Seek",
    "/Sessions/session-tablet/Playing/Unpause",
  ]);
  expect(CastNative?.pause).not.toHaveBeenCalled();
});

test("nothing connected has none", () => {
  mockCast.session = null;
  mockCast.remoteTarget = NO_REMOTE_TARGET;
  expect(remoteTransport()).toBeNull();
});
