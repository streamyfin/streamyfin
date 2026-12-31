import type * as RealFileSystem from "expo-file-system";

const existing = new Set<string>();
const deleted: string[] = [];
const locked = new Set<string>();
const sizes = new Map<string, number>();
const contents = new Map<string, Uint8Array>();
const downloaded: { url: string; destination: string }[] = [];
/** Handles opened and not yet closed, so a spec can prove they are released. */
let openHandles = 0;
/** Reads made through every handle, so a spec can prove a check stays cheap. */
let handleReads = 0;
/** Makes a handle's size getter report null, as a failed native query does. */
let unreadableHandleSizes = false;

const withoutTrailingSlash = (uri: string) => uri.replace(/\/+$/, "");

/** What `File.size` and `File.info()` report: the bytes a spec gave it. */
const sizeOf = (location: string) =>
  contents.get(location)?.length ?? sizes.get(location) ?? 0;

class FakeEntry {
  /** The entry's location with no trailing slash, which is how the store keys it. */
  protected readonly location: string;

  constructor(...parts: (string | FakeEntry)[]) {
    this.location = parts
      .map((part) =>
        withoutTrailingSlash(typeof part === "string" ? part : part.uri),
      )
      .join("/");
  }

  get uri() {
    return this.location;
  }

  get exists() {
    return existing.has(this.location);
  }

  delete() {
    if (locked.has(this.location)) throw new Error("EPERM");
    existing.delete(this.location);
    sizes.delete(this.location);
    contents.delete(this.location);
    deleted.push(this.location);
  }
}

/**
 * A file opened for reading: the cursor a spec's code moves with `offset`,
 * and reads that serve the bytes `fakeFiles.setContent` put there. A file
 * with only a size reads as that many zero bytes.
 */
class FakeFileHandle {
  offset: number | null = 0;
  private closed = false;
  private readonly location: string;

  constructor(location: string) {
    this.location = location;
    openHandles += 1;
  }

  get size() {
    if (this.closed || unreadableHandleSizes) return null;
    return sizeOf(this.location);
  }

  readBytesSync(length: number): Uint8Array {
    if (this.closed || this.offset === null) {
      throw new Error("The file handle is closed");
    }
    handleReads += 1;
    const start = this.offset;
    const end = Math.min(start + length, sizeOf(this.location));
    this.offset = end;
    const bytes = new Uint8Array(Math.max(0, end - start));
    const content = contents.get(this.location);
    if (content) bytes.set(content.subarray(start, end));
    return bytes;
  }

  close() {
    if (!this.closed) openHandles -= 1;
    this.closed = true;
    this.offset = null;
  }
}

class FakeFile extends FakeEntry {
  /** Records the download and puts the file on the fake disk, without fetching anything. */
  static async downloadFileAsync(url: string, destination: FakeFile) {
    downloaded.push({ url, destination: destination.uri });
    existing.add(destination.uri);
    return destination;
  }

  /**
   * Puts the file on the fake disk with this content, over any it had. It lands after the call
   * returns, as the native write does, so a caller that does not wait finds no file.
   */
  async write(content: ArrayBuffer | string) {
    await Promise.resolve();
    if (locked.has(this.location)) throw new Error("EPERM");
    existing.add(this.location);
    contents.set(
      this.location,
      typeof content === "string"
        ? new TextEncoder().encode(content)
        : new Uint8Array(content),
    );
  }

  /** The file's content as it is at the call, decoded. */
  async text() {
    if (!this.exists) throw new Error("The file does not exist");
    return new TextDecoder().decode(contents.get(this.location));
  }

  /** Re-keys the entry, like the real move: the old path stops existing. */
  move(destination: FakeFile | FakeDirectory | string) {
    const to = withoutTrailingSlash(
      typeof destination === "string" ? destination : destination.uri,
    );
    existing.delete(this.location);
    existing.add(to);
    const size = sizes.get(this.location);
    if (size !== undefined) {
      sizes.delete(this.location);
      sizes.set(to, size);
    }
    const content = contents.get(this.location);
    if (content !== undefined) {
      contents.delete(this.location);
      contents.set(to, content);
    }
  }

  /** Creates the file when it is missing, like the real one. */
  writeSync(content: string) {
    existing.add(this.location);
    contents.set(this.location, new TextEncoder().encode(content));
  }

  /** Sizes are modelled only where a spec sets one (see fakeFiles.setSize). */
  info() {
    return { exists: this.exists, size: this.size };
  }

  /** The modelled size; 0 when none is known, as the real accessor reports it. */
  get size() {
    return sizeOf(this.location);
  }

  open() {
    if (!this.exists) throw new Error("The file does not exist");
    return new FakeFileHandle(this.location);
  }
}

class FakeDirectory extends FakeEntry {
  // Like the real one, a directory's uri ends in a slash.
  get uri() {
    return `${this.location}/`;
  }

  create() {
    existing.add(this.location);
  }

  /** The entries directly inside, every one as a file: nothing here tells the two apart. */
  list() {
    const prefix = `${this.location}/`;
    return [...existing]
      .filter(
        (path) =>
          path.startsWith(prefix) && !path.slice(prefix.length).includes("/"),
      )
      .map((path) => new FakeFile(path));
  }

  delete() {
    super.delete();
    for (const path of existing) {
      if (path.startsWith(`${this.location}/`)) {
        existing.delete(path);
        sizes.delete(path);
        contents.delete(path);
      }
    }
  }
}

/** What the fakes offer and the real classes do not: any name here fails the type check. */
type Invented =
  | Exclude<keyof FakeFile, keyof RealFileSystem.File>
  | Exclude<keyof FakeDirectory, keyof RealFileSystem.Directory>;
({}) satisfies Record<Invented, never>;

/** Where `Paths.document` points in a spec. */
export const DOCUMENTS = "file:///documents";
/** Where `Paths.cache` points in a spec. */
export const CACHE = "file:///cache";
/** The size of the volume Documents is on, as `Paths.totalDiskSpace` reads it in a spec. */
export const DISK_TOTAL = 64_000_000_000;
/** The space left on it, as `Paths.availableDiskSpace` reads it in a spec. */
export const DISK_AVAILABLE = 10_000_000_000;

/**
 * An expo-file-system double for specs that delete or download files: a path exists once a spec
 * adds it, or something downloads to it, and until something deletes it. Every delete and every
 * download is recorded. `moduleNameMapper` wires it for every spec through
 * `test-utils/fileSystemModule.ts`; `fakeFiles` seeds and reads back the fake disk.
 *
 * Only what the app's delete, download and completeness-probe paths call is implemented: the
 * `File` and `Directory` constructors, `uri`, `exists`, `size`, `delete()`,
 * `File.downloadFileAsync()`, `File.write()`, `File.writeSync()`, `File.text()`, `File.move()`, `File.info()`, `File.open()` with its
 * handle's `offset`, `size`, `readBytesSync()` and `close()`, and `create()` and `list()` on a directory.
 */
export const fileSystemModule = {
  File: FakeFile,
  Directory: FakeDirectory,
  FileMode: {
    ReadOnly: "r",
    WriteOnly: "w",
    Append: "wa",
    Truncate: "wt",
  },
  Paths: {
    get document() {
      return new FakeDirectory(DOCUMENTS);
    },
    get cache() {
      return new FakeDirectory(CACHE);
    },
    totalDiskSpace: DISK_TOTAL,
    availableDiskSpace: DISK_AVAILABLE,
  },
};

export const fakeFiles = {
  /** Puts files or directories on the fake disk. */
  add: (...paths: string[]) => {
    for (const path of paths) existing.add(withoutTrailingSlash(path));
  },
  /** Everything still on the fake disk. */
  remaining: () => [...existing],
  /** What was last written to `path`, if anything was. */
  content: (path: string) => {
    const bytes = contents.get(path);
    return bytes && new TextDecoder().decode(bytes);
  },
  /** Every path deleted so far, in order. */
  deleted: () => [...deleted],
  /** Every download so far, in order. */
  downloads: () => [...downloaded],
  /** Gives the file at `path` a size for File.info() to report. */
  setSize: (path: string, bytes: number) =>
    void sizes.set(withoutTrailingSlash(path), bytes),
  /** Gives the file at `path` bytes to read; its size becomes their length. */
  setContent: (path: string, bytes: Uint8Array) =>
    void contents.set(withoutTrailingSlash(path), bytes),
  /** File handles opened and not yet closed. */
  openHandles: () => openHandles,
  /** Reads made through file handles so far. */
  handleReads: () => handleReads,
  /** Makes a handle's size query fail (report null) until cleared. */
  setHandleSizeUnreadable: (value: boolean) => {
    unreadableHandleSizes = value;
  },
  /** Makes deleting or writing `path` throw, as a locked or protected file would. */
  lock: (path: string) => void locked.add(withoutTrailingSlash(path)),
  /** Empties the fake disk. Call it from `beforeEach` so tests stay isolated. */
  clear: () => {
    existing.clear();
    deleted.length = 0;
    downloaded.length = 0;
    locked.clear();
    sizes.clear();
    contents.clear();
    openHandles = 0;
    handleReads = 0;
    unreadableHandleSizes = false;
  },
};
