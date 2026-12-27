import {
  GeneralCommandType,
  PlaystateCommand,
} from "@jellyfin/sdk/lib/generated-client/models";
import { makeApi } from "@/test-utils/jellyfinApi";
import { createPlayOnServer } from "./server";

const setUp = (body: unknown = []) => {
  const api = makeApi(body);
  const server = createPlayOnServer({
    api,
    userId: "user-1",
    serverId: "server-1",
    userName: "Alex",
  });
  const sent = () => {
    const [{ url = "", data }] = [
      ...api.mock.history.post,
      ...api.mock.history.get,
    ];
    const { pathname, searchParams } = new URL(url);
    return { pathname, searchParams, body: data && JSON.parse(data) };
  };
  return { server, sent };
};

test("asks for what the signed in user can control, however long it has been idle", async () => {
  const { server, sent } = setUp([{ Id: "s" }]);
  expect(await server.sessions()).toEqual([{ Id: "s" }]);
  const { searchParams } = sent();
  expect(searchParams.get("controllableByUserId")).toBe("user-1");
  expect(searchParams.has("activeWithinSeconds")).toBe(false);
});

// Taken for an empty list, it would end the session of a device that plays.
test("a proxy's page in place of the list is a failed read", async () => {
  const { server } = setUp("<html></html>");
  await expect(server.sessions()).rejects.toThrow();
});

test("a play always names where to start", async () => {
  const { server, sent } = setUp();
  await server.play("s", {
    items: [
      { id: "a", isFolder: false },
      { id: "b", isFolder: false },
    ],
    startIndex: 1,
    mediaSourceId: "version",
    audioStreamIndex: 1,
    subtitleStreamIndex: -1,
  });
  const { pathname, searchParams } = sent();
  expect(pathname).toBe("/Sessions/s/Playing");
  expect(searchParams.getAll("itemIds")).toEqual(["a", "b"]);
  expect(Object.fromEntries(searchParams)).toMatchObject({
    playCommand: "PlayNow",
    startIndex: "1",
    startPositionTicks: "0",
    mediaSourceId: "version",
    audioStreamIndex: "1",
    subtitleStreamIndex: "-1",
  });
});

test("a seek carries its position in ticks", async () => {
  const { server, sent } = setUp();
  await server.playstate("s", PlaystateCommand.Seek, 900);
  expect(sent().pathname).toBe("/Sessions/s/Playing/Seek");
  expect(sent().searchParams.get("seekPositionTicks")).toBe("900");
});

test("a command carries its arguments", async () => {
  const { server, sent } = setUp();
  await server.command("s", GeneralCommandType.SetVolume, { Volume: "40" });
  expect(sent().body).toEqual({
    Name: "SetVolume",
    Arguments: { Volume: "40" },
  });
});

// Without a header the server signs it "Message from Server".
test("a message is from its sender", async () => {
  const { server, sent } = setUp();
  await server.message("s", "Dinner");
  expect(sent().body).toMatchObject({ Header: "Alex", Text: "Dinner" });
});
