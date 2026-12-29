import {
  handleNotificationAction,
  isForAnotherAccount,
  registerNotificationCategories,
} from "./notificationActions";

jest.mock("./notificationPreferences", () => ({
  pauseNotifications: jest.fn().mockResolvedValue({ answer: "paused" }),
  muteShow: jest.fn().mockResolvedValue({ answer: "muted" }),
}));

const { pauseNotifications, muteShow } = jest.requireMock(
  "./notificationPreferences",
);
const api = {} as never;
const response = (
  actionIdentifier: string,
  data: Record<string, unknown> = {},
) =>
  ({
    actionIdentifier,
    notification: { request: { content: { data } } },
  }) as never;

// An id as the plugin writes it and as Jellyfin may, and the account signed in.
const HOME = "0f8fad5bd9cb469fa16570867728950e";
const DASHED = "0F8FAD5B-D9CB-469F-A165-70867728950E";
const ALICE = "9bd5926326d651153928e0d11c6ee7cb";
const BOB = "7a1c0e0e5d4b4f0c8a3b2c1d0e9f8a7b";
const alice = { Id: ALICE, ServerId: HOME };

describe("whose account a notification is for", () => {
  test.each([
    ["the same server and account", { serverId: HOME, userId: ALICE }, false],
    ["the same, written with dashes", { serverId: DASHED }, false],
    ["another server", { serverId: BOB, userId: ALICE }, true],
    ["another account", { serverId: HOME, userId: BOB }, true],
    ["an older plugin, which does not say", {}, false],
    ["ids that are no text", { serverId: 1, userId: null }, false],
  ])("%s", (_, data, another) => {
    expect(isForAnotherAccount(response("pause", data), alice)).toBe(another);
  });

  test("a session that does not know its server goes by the account", () => {
    const user = { Id: ALICE };
    const from = (userId: string) =>
      response("pause", { serverId: HOME, userId });
    expect(isForAnotherAccount(from(ALICE), user)).toBe(false);
    expect(isForAnotherAccount(from(BOB), user)).toBe(true);
  });

  // A stored user that cannot be read leaves the app signed in without one, and its buttons
  // would go to the account of the stored token.
  test("an unknown account goes by whether the notification names one", () => {
    expect(
      isForAnotherAccount(response("pause", { userId: ALICE }), null),
    ).toBe(true);
    expect(
      isForAnotherAccount(response("pause", { serverId: HOME }), null),
    ).toBe(true);
    expect(isForAnotherAccount(response("pause"), null)).toBe(false);
  });
});

describe("a notification's buttons", () => {
  test("pause everything for eight hours", async () => {
    expect(await handleNotificationAction(response("pause"), api)).toEqual({
      done: "paused",
      mine: { answer: "paused" },
    });
    expect(pauseNotifications).toHaveBeenCalledWith(api, 8);
  });

  test("turn the show off", async () => {
    expect(
      await handleNotificationAction(
        response("muteShow", { seriesId: "9bd5926326d651153928e0d11c6ee7cb" }),
        api,
      ),
    ).toEqual({ done: "muted", mine: { answer: "muted" } });
    expect(muteShow).toHaveBeenCalledWith(
      api,
      "9bd5926326d651153928e0d11c6ee7cb",
    );
  });

  // The data of a notification is not the server's word: anyone with the device's push token
  // can send one, and a show id built as a path would send the button to another route.
  test.each([
    "../../../../System/Restart",
    "9bd5926326d651153928e0d11c6ee7cb/../../Users",
    "show?x=",
  ])("do nothing with a show id that is not an id: %s", async (seriesId) => {
    expect(
      await handleNotificationAction(response("muteShow", { seriesId }), api),
    ).toBeNull();
    expect(muteShow).not.toHaveBeenCalled();
  });

  // A message from a plugin that sends no show id does nothing.
  test("do nothing without the show", async () => {
    expect(
      await handleNotificationAction(response("muteShow"), api),
    ).toBeNull();
    expect(muteShow).not.toHaveBeenCalled();
  });

  test("leave a plain tap to the route it opens", async () => {
    expect(
      await handleNotificationAction(
        response("expo.modules.notifications.actions.DEFAULT"),
        api,
      ),
    ).toBeNull();
    expect(pauseNotifications).not.toHaveBeenCalled();
  });

  test("are declared per category the plugin names, opening the app", async () => {
    const setNotificationCategoryAsync = jest.fn();

    await registerNotificationCategories(
      { setNotificationCategoryAsync },
      (key: string) => key,
    );

    expect(setNotificationCategoryAsync).toHaveBeenCalledWith("episode", [
      expect.objectContaining({
        identifier: "pause",
        options: { opensAppToForeground: true },
      }),
      expect.objectContaining({
        identifier: "muteShow",
        buttonTitle: "home.settings.notifications.actions.mute_show",
      }),
    ]);
    expect(setNotificationCategoryAsync).toHaveBeenCalledWith("general", [
      expect.objectContaining({ identifier: "pause" }),
    ]);
  });
});
