import axios from "axios";
import MockAdapter from "axios-mock-adapter";
import { Directory, File } from "expo-file-system";
import { FILE_DOWNLOAD_TIMEOUT_MS } from "@/constants/Downloads";
import { CACHE, fakeFiles } from "@/test-utils/fileSystem";
import { downloadFile } from "./downloadFile";

const POSTER = "https://jellyfin.example/Items/1/Images/Primary";
const CUSTOM = { "X-Gateway-Token": "invented" };
const destination = () => new File(`${CACHE}/poster.jpg`);
const bytes = (body: string) => new TextEncoder().encode(body).buffer;

let nativeDownload: jest.SpyInstance;
let server: MockAdapter;

beforeEach(() => {
  fakeFiles.clear();
  nativeDownload = jest.spyOn(File, "downloadFileAsync");
  server = new MockAdapter(axios);
  server.onGet(POSTER).reply(200, bytes("poster"));
});

afterEach(() => {
  nativeDownload.mockRestore();
  server.restore();
});

test("without custom headers the download is the native one, options untouched", async () => {
  const options = { headers: { Authorization: "session" } };
  await downloadFile(POSTER, destination(), options, {});

  expect(nativeDownload.mock.calls[0][2]).toBe(options);
  expect(server.history.get).toHaveLength(0);
});

// The native download has a client of its own, which takes them along a redirect.
test("with custom headers it goes through the app's own client", async () => {
  const { signal } = new AbortController();
  const file = await downloadFile(
    POSTER,
    destination(),
    { headers: { Authorization: "session" }, signal },
    CUSTOM,
  );

  expect(nativeDownload).not.toHaveBeenCalled();
  expect(server.history.get[0]).toMatchObject({
    url: POSTER,
    headers: { ...CUSTOM, Authorization: "session" },
    responseType: "arraybuffer",
    signal,
  });
  expect(file.uri).toBe(destination().uri);
  expect(file.size).toBe("poster".length);
});

// React Native's client waits forever, and a download of the film waits for this one.
test("a server gone silent does not hold it forever", async () => {
  await downloadFile(POSTER, destination(), {}, CUSTOM);

  expect(server.history.get[0].timeout).toBe(FILE_DOWNLOAD_TIMEOUT_MS);
});

test.each([
  ["a refusal", () => server.onGet(POSTER).reply(403, bytes("login page"))],
  ["a connection cut", () => server.onGet(POSTER).networkError()],
  ["a timeout", () => server.onGet(POSTER).timeout()],
  // Closed between two chunks: React Native then reports no error, only no body.
  ["a body lost on the way", () => server.onGet(POSTER).reply(200, bytes(""))],
])("%s leaves no file, for a later try to find", async (_, answer) => {
  server.reset();
  answer();

  await expect(downloadFile(POSTER, destination(), {}, CUSTOM)).rejects.toThrow(
    Error,
  );
  expect(destination().exists).toBe(false);
});

test("a file the server says is empty is kept, as natively", async () => {
  server.reset();
  server.onGet(POSTER).reply(200, bytes(""), { "content-length": "0" });

  await downloadFile(POSTER, destination(), {}, CUSTOM);
  expect(destination().exists).toBe(true);
  expect(destination().size).toBe(0);
});

// A full disk: what was written is no file, and a subtitle already there counts as downloaded.
test("a write that fails leaves the file as it was", async () => {
  const write = jest
    .spyOn(File.prototype, "write")
    .mockImplementation(async function (this: File) {
      fakeFiles.add(this.uri);
      throw new Error("ENOSPC");
    });

  await expect(downloadFile(POSTER, destination(), {}, CUSTOM)).rejects.toThrow(
    "ENOSPC",
  );
  expect(new Directory(CACHE).list()).toEqual([]);

  fakeFiles.add(destination().uri);
  fakeFiles.setContent(destination().uri, new Uint8Array(3));
  await expect(
    downloadFile(POSTER, destination(), { idempotent: true }, CUSTOM),
  ).rejects.toThrow("ENOSPC");
  write.mockRestore();
  expect(destination().size).toBe(3);
  expect(new Directory(CACHE).list()).toHaveLength(1);
});

// The callers log what they catch.
test("its error does not carry the headers", async () => {
  server.reset();
  server.onGet(POSTER).reply(403);

  const error = await downloadFile(POSTER, destination(), {}, CUSTOM).catch(
    (e: unknown) => e,
  );

  expect(String(error)).toContain("403");
  expect(JSON.stringify({ ...(error as Error) })).not.toContain("invented");
});

test("a file already there is only replaced when asked, as natively", async () => {
  fakeFiles.add(destination().uri);

  await expect(downloadFile(POSTER, destination(), {}, CUSTOM)).rejects.toThrow(
    "exists",
  );
  await downloadFile(POSTER, destination(), { idempotent: true }, CUSTOM);
  expect(destination().size).toBe("poster".length);
});
