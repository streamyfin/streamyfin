import type { Api } from "@jellyfin/sdk";
import type { BaseItemPerson } from "@jellyfin/sdk/lib/generated-client/models";
import {
  getItemImageUrl,
  getItemImageUrlById,
} from "@/utils/jellyfin/image/getItemImageUrl";

/**
 * Who is on screen and when, from the X-Ray server plugin
 * (https://github.com/jobinlawrance/jellyfin-xray). Its API guide:
 * https://jobinlawrance.github.io/jellyfin-xray/
 */
export type XRayPerson = {
  /** The person's Jellyfin item id, without dashes. Optional. */
  Id?: string;
  Name: string;
  /** The character. Optional. */
  Role?: string;
};

export type XRayScene = {
  /** Seconds from the start of the file. */
  Start: number;
  /** Seconds; not part of the scene itself. */
  End: number;
  /** Indexes into the timeline's People, leading roles first. */
  People: number[];
};

export type XRayTimeline = {
  Preview: boolean;
  People: XRayPerson[];
  Scenes: XRayScene[];
};

/** A person of the scene, ready to draw. */
export type InScenePerson = {
  name: string;
  role?: string;
  imageUrl?: string;
};

/** What the players receive: the cast once, and each scene as indexes into it. */
export type InSceneTimeline = {
  people: InScenePerson[];
  scenes: { startSec: number; endSec: number; people: number[] }[];
};

/** The headshot's box in the In Scene panel, in layout points. */
export const IN_SCENE_IMAGE_SIZE = 40;

// A Jellyfin item id, with or without dashes: anything else is never put into
// an image path.
const JELLYFIN_ID =
  /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

const isPerson = (value: unknown): value is XRayPerson =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as XRayPerson).Name === "string";

const isScene = (value: unknown): value is XRayScene => {
  const scene = value as XRayScene;
  return (
    typeof scene === "object" &&
    scene !== null &&
    Number.isFinite(scene.Start) &&
    Number.isFinite(scene.End) &&
    Array.isArray(scene.People) &&
    scene.People.every((index) => Number.isInteger(index) && index >= 0)
  );
};

/**
 * The plugin's answer as a timeline, or null when it is not one. A malformed
 * person or scene rejects the whole timeline, so the players never meet one;
 * an id that is not a Jellyfin id is dropped, and that person shown without a
 * headshot.
 */
const parseTimeline = (data: unknown): XRayTimeline | null => {
  const timeline = data as XRayTimeline | null | undefined;
  if (
    !Array.isArray(timeline?.People) ||
    !Array.isArray(timeline?.Scenes) ||
    !timeline.People.every(isPerson) ||
    !timeline.Scenes.every(isScene)
  ) {
    return null;
  }
  return {
    Preview: timeline.Preview === true,
    People: timeline.People.map((person) => ({
      Id:
        typeof person.Id === "string" && JELLYFIN_ID.test(person.Id)
          ? person.Id
          : undefined,
      Name: person.Name,
      Role: typeof person.Role === "string" ? person.Role : undefined,
    })),
    Scenes: timeline.Scenes.map((scene) => ({
      Start: scene.Start,
      End: scene.End,
      People: scene.People,
    })),
  };
};

const xrayPath = (mediaSourceId: string) =>
  `/XRay/Items/${encodeURIComponent(mediaSourceId)}`;

/**
 * The timeline of a media source, or null when the server has none: the plugin
 * is not installed, the video has not been analysed yet, or the request failed.
 */
export const fetchXRayTimeline = async (
  api: Api,
  mediaSourceId: string,
): Promise<XRayTimeline | null> => {
  try {
    const { data } = await api.pluginGet<unknown>(xrayPath(mediaSourceId));
    return parseTimeline(data);
  } catch {
    // A 404 is the normal answer without the plugin; X-Ray is never worth
    // failing playback for.
    return null;
  }
};

const sameId = (a: string | null | undefined, b: string | null | undefined) =>
  !!a &&
  !!b &&
  a.replace(/-/g, "").toLowerCase() === b.replace(/-/g, "").toLowerCase();

/**
 * The timeline the players draw: headshots come from the item's cast, which
 * carries their tags, and only a person missing from it falls back to an
 * untagged request by id.
 */
export const toInSceneTimeline = (
  timeline: XRayTimeline,
  api: Api | null | undefined,
  cast: BaseItemPerson[] | null | undefined,
): InSceneTimeline => ({
  people: timeline.People.map((person) => {
    const size = { width: IN_SCENE_IMAGE_SIZE, height: IN_SCENE_IMAGE_SIZE };
    const member = cast?.find((m) => sameId(m.Id, person.Id));
    const imageUrl = member
      ? getItemImageUrl(api, member, "primary", size)
      : person.Id
        ? getItemImageUrlById(api, person.Id, "Primary", size)
        : undefined;
    return {
      name: person.Name,
      role: person.Role || undefined,
      imageUrl: imageUrl ?? undefined,
    };
  }),
  scenes: timeline.Scenes.map((scene) => ({
    startSec: scene.Start,
    endSec: scene.End,
    people: scene.People,
  })),
});

/** The people of the scene at a position, leading roles first. */
export const peopleInScene = (
  timeline: InSceneTimeline | null | undefined,
  positionSec: number,
): InScenePerson[] => {
  const scene = timeline?.scenes.find(
    (s) => positionSec >= s.startSec && positionSec < s.endSec,
  );
  if (!scene || !timeline) return [];
  return scene.people.flatMap((index) => timeline.people[index] ?? []);
};
