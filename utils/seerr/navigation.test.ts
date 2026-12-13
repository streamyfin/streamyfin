import {
  SEERR_TAB_GROUPS,
  seerrTabGroup,
  seerrTabGroupOrHome,
} from "./navigation";

describe("seerrTabGroup", () => {
  test.each(SEERR_TAB_GROUPS)("accepts %s", (group) => {
    expect(seerrTabGroup(["(auth)", "(tabs)", group, "seerr", "page"])).toBe(
      group,
    );
  });

  test("rejects (tv-settings), which never mounts the Seerr routes", () => {
    expect(
      seerrTabGroup(["(auth)", "(tabs)", "(tv-settings)", "index"]),
    ).toBeUndefined();
  });

  test("rejects a group that does not exist", () => {
    expect(seerrTabGroup(["(auth)", "(tabs)", "(nonsense)"])).toBeUndefined();
  });

  test("rejects segments too short to name a tab group", () => {
    expect(seerrTabGroup(["(auth)", "(tabs)"])).toBeUndefined();
    expect(seerrTabGroup(["(auth)"])).toBeUndefined();
    expect(seerrTabGroup([])).toBeUndefined();
  });
});

describe("seerrTabGroupOrHome", () => {
  test("keeps a group that mounts the Seerr routes", () => {
    expect(seerrTabGroupOrHome(["(auth)", "(tabs)", "(more)"])).toBe("(more)");
  });

  test("falls back to (home) outside them", () => {
    expect(seerrTabGroupOrHome(["(auth)", "(tabs)", "(tv-settings)"])).toBe(
      "(home)",
    );
    expect(seerrTabGroupOrHome([])).toBe("(home)");
  });
});
