import { isRemovingAccount, whileRemovingAccount } from "./tvAccountRemoval";

const LEGACY = "https://media.example/emby";
const ROOT = "https://media.example";

// The server can move to its root while a slow keychain is at it, and the
// sheet opened next has the new address: the card still has to ignore a press.
test("knows an account is being removed under either address of its server", async () => {
  let finish = () => {};
  const removed = whileRemovingAccount(
    LEGACY,
    "user-1",
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );

  expect(isRemovingAccount(LEGACY, "user-1")).toBe(true);
  expect(isRemovingAccount(ROOT, "user-1")).toBe(true);
  expect(isRemovingAccount(ROOT, "user-2")).toBe(false);
  expect(isRemovingAccount("https://other.example", "user-1")).toBe(false);

  finish();
  await removed;
  expect(isRemovingAccount(ROOT, "user-1")).toBe(false);
});
