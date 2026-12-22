const mockDocuments =
  "file:///var/mobile/Containers/Data/Application/9F8E7D6C-0000-4000-8000-000000000002/Documents/";

// The shared double keeps Documents at the root of the disk, where no container can move.
jest.mock("expo-file-system", () => ({
  Paths: {
    get document() {
      return { uri: mockDocuments };
    },
  },
}));

import type { MediaSourceInfo } from "@jellyfin/sdk/lib/generated-client/models";
import { Platform } from "react-native";
import {
  extensionFor,
  mediaFileName,
  recordId,
  resolveFileUri,
  toStoredPath,
} from "./files";

const oldDocuments =
  "file:///var/mobile/Containers/Data/Application/0A1B2C3D-0000-4000-8000-000000000001/Documents/";

const source = (fields: MediaSourceInfo): MediaSourceInfo => fields;

describe("naming a file", () => {
  it("names a file by item and source", () => {
    expect(recordId("a", "b")).toBe("a.b");
    expect(mediaFileName("a", "b", "mkv")).toBe("a.b.mkv");
  });

  // The ids come from the server and the name is joined onto Documents as it is.
  it("stays inside its directory whatever the ids hold", () => {
    expect(mediaFileName("../a", "b/c", "m/v")).toBe("___a.b_c.m_v");
  });

  it.each([
    ["the path's extension", { Path: "/m/Film.MKV", Container: "avi" }, "mkv"],
    ["a Windows path's", { Path: "D:\\m.x\\Film.Avi" }, "avi"],
    ["the first container", { Container: "mov,mp4,m4a" }, "mov"],
    [
      "the container of a path without one",
      { Path: "/m.x/Film", Container: "ts" },
      "ts",
    ],
    [
      "the container of a remote source",
      { Path: "http://tv.example/a.php?u=b.c", Container: "ts" },
      "ts",
    ],
    ["mp4 when the source says nothing", {}, "mp4"],
  ])("keeps %s for an original", (_label, fields, extension) => {
    expect(extensionFor(source(fields), false)).toBe(extension);
  });

  it("names a conversion mp4", () => {
    expect(extensionFor(source({ Path: "/m/Film.mkv" }), true)).toBe("mp4");
  });
});

describe("storing where a file is", () => {
  it("gives back the same location", () => {
    const uri = `${mockDocuments}film_1999_trickplay/0.jpg`;
    const stored = toStoredPath(uri);
    expect(stored).toEqual({
      location: "internal",
      relativePath: "film_1999_trickplay/0.jpg",
    });
    expect(stored && resolveFileUri(stored)).toBe(uri);
  });

  it("resolves a path stored under an older iOS container", () => {
    const stored = toStoredPath(`${oldDocuments}film_1999.mp4`);
    expect(stored && resolveFileUri(stored)).toBe(
      `${mockDocuments}film_1999.mp4`,
    );
  });

  it.each([
    ["a URI", `${mockDocuments}film.mp4`],
    ["a plain path", `${mockDocuments.slice("file://".length)}film.mp4`],
    ["a directory", `${mockDocuments}film.mp4/`],
  ])("never stores an absolute path, given %s", (_label, stored) => {
    expect(toStoredPath(stored)?.relativePath).toBe("film.mp4");
  });

  it.each([
    ["a server URL", "https://jellyfin.example/Videos/1/Subtitles/3"],
    ["a file elsewhere", "file:///var/mobile/Media/film.mp4"],
    ["Documents itself", mockDocuments],
    ["a way out of Documents", `${mockDocuments}../Library/a.plist`],
    ["an encoded one", `${mockDocuments}a/%2E%2e/%2e./Library/a.plist`],
  ])("has no relative path for %s", (_label, stored) => {
    expect(toStoredPath(stored)).toBeUndefined();
  });

  // Every Android app keeps its files in a directory laid out the same way, so what looks like
  // an older container is another app.
  it("does not take another directory for an older container on Android", () => {
    const platform = jest.replaceProperty(Platform, "OS", "android");
    expect(toStoredPath(`${oldDocuments}film.mp4`)).toBeUndefined();
    expect(toStoredPath(`${mockDocuments}film.mp4`)).toBeDefined();
    platform.restore();
  });
});
