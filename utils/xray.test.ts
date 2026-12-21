import {
  fetchXRayTimeline,
  peopleInScene,
  toInSceneTimeline,
  type XRayTimeline,
} from "./xray";

const timeline: XRayTimeline = {
  Preview: false,
  People: [
    {
      Id: "a3eb27c01b3efd7685f6f2f17e20bc2c",
      Name: "Cary Grant",
      Role: "Peter Joshua",
    },
    { Name: "Audrey Hepburn" },
  ],
  Scenes: [
    { Start: 10, End: 20.5, People: [1, 0] },
    { Start: 30, End: 40, People: [0, 7] },
  ],
};

describe("fetchXRayTimeline", () => {
  test("asks the plugin for the media source", async () => {
    const api = { pluginGet: jest.fn(async () => ({ data: timeline })) };

    expect(await fetchXRayTimeline(api as never, "abc")).toBe(timeline);
    expect(api.pluginGet).toHaveBeenCalledWith("/XRay/Items/abc");
  });

  test("is null without the plugin, never an error", async () => {
    const api = {
      pluginGet: jest.fn(async () => {
        throw new Error("Request failed with status code 404");
      }),
    };

    expect(await fetchXRayTimeline(api as never, "abc")).toBeNull();
  });

  test("is null for an answer that is not a timeline", async () => {
    const api = { pluginGet: jest.fn(async () => ({ data: "<html>" })) };

    expect(await fetchXRayTimeline(api as never, "abc")).toBeNull();
  });
});

describe("peopleInScene", () => {
  const inScene = toInSceneTimeline(timeline, null, []);

  test("lists the scene's people, leading roles first", () => {
    expect(peopleInScene(inScene, 10).map((p) => p.name)).toEqual([
      "Audrey Hepburn",
      "Cary Grant",
    ]);
  });

  test("the scene's end is not part of it", () => {
    expect(peopleInScene(inScene, 40)).toEqual([]);
  });

  test("nobody between scenes", () => {
    expect(peopleInScene(inScene, 25)).toEqual([]);
    expect(peopleInScene(null, 15)).toEqual([]);
  });

  test("skips indexes outside the cast", () => {
    expect(peopleInScene(inScene, 35).map((p) => p.name)).toEqual([
      "Cary Grant",
    ]);
  });

  test("keeps the role, and leaves an empty one out", () => {
    expect(inScene.people[0].role).toBe("Peter Joshua");
    expect(inScene.people[1].role).toBeUndefined();
  });
});
