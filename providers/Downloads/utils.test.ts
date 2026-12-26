import type { MediaStream } from "@jellyfin/sdk/lib/generated-client/models";
import {
  liveActivityPosterFileName,
  mediaFileName,
  rebaseOntoAppDirectory,
  rebaseOntoDocuments,
  subtitleFileName,
  trickplayDirName,
} from "./utils";

const subtitle: MediaStream = { Type: "Subtitle", Index: 2, Codec: "subrip" };

const GUID = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";

describe("the names of a download's files", () => {
  test("come from the item and the version, which no other download has", () => {
    expect(mediaFileName(GUID, "source-1", "mp4")).toBe(`${GUID}.source-1.mp4`);
  });

  // An older version named the video after its title. Its other files are found again from the
  // name in the download's record, so they have to come out exactly as they were written.
  test.each([
    ["a new download", `${GUID}.source-1.mp4`, `${GUID}.source-1`],
    ["an older episode", "the_show__s01e02.mp4", "the_show__s01e02"],
    ["an older movie", "some_movie_1999.mp4", "some_movie_1999"],
    ["an older movie with no year", "some_movie_.mp4", "some_movie_"],
    ["an older item of another type", `${GUID}.mp4`, GUID],
    ["the first downloads, dots and all", "Mr._Movie.mp4", "Mr._Movie"],
  ])("start alike, for %s", (_label, video, stem) => {
    expect(subtitleFileName(video, subtitle)).toBe(`${stem}_subtitle_2.subrip`);
    expect(subtitleFileName(video, { ...subtitle, Codec: "mov_text" })).toBe(
      `${stem}_subtitle_2.mov_text`,
    );
    expect(subtitleFileName(video, { ...subtitle, Codec: null })).toBe(
      `${stem}_subtitle_2.srt`,
    );
    expect(trickplayDirName(video)).toBe(`${stem}_trickplay`);
  });

  test("keep the Live Activity poster apart", () => {
    expect(liveActivityPosterFileName({ Id: GUID })).toBe(`${GUID}.jpg`);
  });
});

// Everything below comes out of the server's JSON. The SDK types call some of these fields
// numbers, but nothing checks that at runtime, so a string can arrive in any of them.
describe("names built from values the server chooses", () => {
  const asNumber = (value: string) => value as unknown as number;
  const asString = (value: unknown) => value as string;

  test.each<[string, string, string, MediaStream]>([
    ["an item id with a parent-directory prefix", "../../x", "s", subtitle],
    ["an item id with a nested path", "sub/dir", "s", subtitle],
    ["an item id with a backslash", "sub\\dir", "s", subtitle],
    ["an item id that is a parent directory", "..", "s", subtitle],
    ["a media source id with a path in it", "i", "../../x", subtitle],
    ["a media source id that is a parent directory", "i", "..", subtitle],
    ["a codec with a path in it", "i", "s", { ...subtitle, Codec: "srt/../x" }],
    [
      "a codec that is a parent directory",
      "i",
      "s",
      { ...subtitle, Codec: ".." },
    ],
    [
      "a stream index that is a path",
      "i",
      "s",
      { ...subtitle, Index: asNumber("../x") },
    ],
    // The reverse of the cases above: a number or an object where the types say string.
    ["an item id that is a number", asString(123), "s", subtitle],
    [
      "a media source id that is an object",
      "i",
      asString({ path: "../x" }),
      subtitle,
    ],
  ])("are plain file names, given %s", (_label, itemId, sourceId, stream) => {
    const video = mediaFileName(itemId, sourceId, "mp4");

    // Safe characters only, and no dot but the ones the app puts between the parts: nothing in
    // a name can be a separator or form a "." or ".." segment.
    expect(video).toMatch(/^[\w-]+\.[\w-]+\.mp4$/);
    expect(subtitleFileName(video, stream)).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
    expect(trickplayDirName(video)).toMatch(/^[\w-]+\.[\w-]+$/);
    expect(liveActivityPosterFileName({ Id: itemId })).toMatch(/^[\w-]+\.jpg$/);
  });
});

// iOS can move the app's container to a new UUID on an update, and the stored locations of
// downloads still named the old one, so nothing downloaded before an update would play (#2252).
describe("a stored location after the app's container moved", () => {
  const before =
    "file:///var/mobile/Containers/Data/Application/0A1B2C3D-0000-4000-8000-000000000001/Documents";
  const now =
    "file:///var/mobile/Containers/Data/Application/9F8E7D6C-0000-4000-8000-000000000002/Documents/";

  test.each([
    ["a video URI", `${before}/show_s01e01.mp4`, `${now}show_s01e01.mp4`],
    [
      "a video stored as a plain path",
      `${before.replace("file://", "")}/show_s01e01.mp4`,
      `${now.replace("file://", "")}show_s01e01.mp4`,
    ],
    [
      "a trickplay directory",
      `${before}/show_s01e01_trickplay/`,
      `${now}show_s01e01_trickplay/`,
    ],
    [
      "a URI that names the container through /private",
      `file:///private${before.replace("file://", "")}/show_s01e01.mp4`,
      `${now}show_s01e01.mp4`,
    ],
    [
      "a path that names the container through /private",
      `/private${before.replace("file://", "")}/show_s01e01.mp4`,
      `${now.replace("file://", "")}show_s01e01.mp4`,
    ],
    [
      "a file in a folder that is also called Documents",
      `${before}/Documents/show_s01e01.mp4`,
      `${now}Documents/show_s01e01.mp4`,
    ],
  ])("follows the container for %s", (_label, stored, expected) => {
    expect(rebaseOntoDocuments(stored, now)).toBe(expected);
  });

  test.each([
    ["one already in the current container", `${now}show_s01e01.mp4`],
    [
      "a server URL",
      "https://jellyfin.example/Videos/1/Subtitles/2/Stream.srt",
    ],
    ["a file outside Documents", "file:///var/mobile/Library/Caches/x.jpg"],
    // Only the app container's Documents is the old one, not any folder of that name.
    ["a Documents folder outside the app", "file:///Users/x/Documents/x.mp4"],
    [
      "a Documents folder elsewhere in the container",
      "file:///var/mobile/Containers/Shared/AppGroup/Documents/x.mp4",
    ],
    // The same layout as a container, but not under the app's containers.
    [
      "a lookalike container outside the app",
      "file:///Users/x/Application/old/Documents/clip.mp4",
    ],
    ["an empty string", ""],
  ])("leaves %s alone", (_label, stored) => {
    expect(rebaseOntoDocuments(stored, now)).toBe(stored);
  });

  // Android's files directory does not move, so its locations are already current.
  it("leaves an Android location alone", () => {
    const files = "file:///data/user/0/com.fredrikburmester.streamyfin/files/";
    expect(rebaseOntoDocuments(`${files}movie_1999.mp4`, files)).toBe(
      `${files}movie_1999.mp4`,
    );
  });
});

// The look-ahead music cache lives in Library/Caches, two levels into the container, and moves
// with it just as Documents does.
describe("a stored location in a deeper directory of the app's container", () => {
  const container = (uuid: string) =>
    `/var/mobile/Containers/Data/Application/${uuid}`;
  const before = container("0A1B2C3D-0000-4000-8000-000000000001");
  const now = container("9F8E7D6C-0000-4000-8000-000000000002");
  const documents = `file://${now}/Documents/`;
  const caches = `file://${now}/Library/Caches/`;

  test.each([
    [
      "a cached track stored as a plain path",
      `${before}/Library/Caches/streamyfin-audio-cache/t.mp3`,
      `${now}/Library/Caches/streamyfin-audio-cache/t.mp3`,
    ],
    [
      "a cached track stored as a URI",
      `file://${before}/Library/Caches/streamyfin-audio-cache/t.mp3`,
      `file://${now}/Library/Caches/streamyfin-audio-cache/t.mp3`,
    ],
    [
      "a path that names the container through /private",
      `/private${before}/Library/Caches/t.mp3`,
      `${now}/Library/Caches/t.mp3`,
    ],
  ])("follows the container for %s", (_label, stored, expected) => {
    expect(rebaseOntoAppDirectory(stored, caches, documents)).toBe(expected);
  });

  test.each([
    ["one already in the current container", `${now}/Library/Caches/t.mp3`],
    // Each directory only takes what was in it: Documents is rebased by its own call.
    [
      "a file in another directory of the old container",
      `${before}/Documents/streamyfin-audio/t.flac`,
    ],
    [
      "a directory of the same name elsewhere in the old container",
      `${before}/Caches/t.mp3`,
    ],
    [
      "a Library/Caches outside the app's containers",
      "/Users/x/Library/Caches/t.mp3",
    ],
  ])("leaves %s alone", (_label, stored) => {
    expect(rebaseOntoAppDirectory(stored, caches, documents)).toBe(stored);
  });

  // The directory has to be in the container Documents locates, or there is no place in a
  // sibling container to look for it.
  it("leaves every location alone for a directory outside the container", () => {
    const stored = `${before}/Library/Caches/t.mp3`;
    expect(
      rebaseOntoAppDirectory(stored, "file:///tmp/elsewhere/", documents),
    ).toBe(stored);
  });

  it("is rebaseOntoDocuments for Documents itself", () => {
    const stored = `${before}/Documents/show_s01e01.mp4`;
    expect(rebaseOntoAppDirectory(stored, documents, documents)).toBe(
      rebaseOntoDocuments(stored, documents),
    );
    expect(rebaseOntoDocuments(stored, documents)).toBe(
      `${now}/Documents/show_s01e01.mp4`,
    );
  });
});
