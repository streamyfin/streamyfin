import * as Notifications from "expo-notifications";
import { setAppBadge } from "./appBadge";

const { getBadgeCountAsync, setBadgeCountAsync } = jest.mocked(Notifications);

test("puts a new number on the icon", async () => {
  getBadgeCountAsync.mockResolvedValue(0);
  await setAppBadge(2);
  expect(setBadgeCountAsync).toHaveBeenCalledWith(2);
});

test("takes the number off", async () => {
  getBadgeCountAsync.mockResolvedValue(2);
  await setAppBadge(0);
  expect(setBadgeCountAsync).toHaveBeenCalledWith(0);
});

// Setting 0 on Android dismisses every notification of the app, a finished
// download included. The task runs every 15 minutes and mostly finds nobody
// watching.
test("leaves an icon without a number alone", async () => {
  getBadgeCountAsync.mockResolvedValue(0);
  await setAppBadge(0);
  expect(setBadgeCountAsync).not.toHaveBeenCalled();
});
