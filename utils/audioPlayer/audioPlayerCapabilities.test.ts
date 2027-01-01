import type {
  AudioPlayerCapabilities,
  AudioPlayerKind,
} from "@/modules/mpv-player/src/AudioPlayerPresentation.types";
import type { OutputFeatures } from "@/services/audio/output";
import {
  type AudioPlayerQueueState,
  audioPlayerCapabilities,
} from "./audioPlayerCapabilities";

const phone: OutputFeatures = {
  rate: { min: 0.5, max: 3 },
  queueEdit: true,
  sleepTimer: true,
};

const fixedRatePhone: OutputFeatures = { ...phone, rate: null };

/** A receiver that only plays the list it was given. */
const bareReceiver: OutputFeatures = {
  rate: null,
  queueEdit: false,
  sleepTimer: false,
};

const midQueue: AudioPlayerQueueState = { canGoNext: true, hasChapters: false };
const midBook: AudioPlayerQueueState = { canGoNext: true, hasChapters: true };

const music: AudioPlayerCapabilities = {
  shuffle: true,
  shuffleEnabled: true,
  repeat: true,
  favorite: true,
  queue: true,
  queueEdit: true,
  sleepTimer: true,
  speed: null,
  bookmark: false,
  bookPanel: false,
  showsPreviousNext: true,
  canGoNext: true,
};

const book: AudioPlayerCapabilities = {
  shuffle: false,
  shuffleEnabled: false,
  repeat: false,
  favorite: false,
  queue: false,
  queueEdit: false,
  sleepTimer: true,
  speed: { min: 0.5, max: 3 },
  bookmark: true,
  bookPanel: true,
  showsPreviousNext: true,
  canGoNext: true,
};

type Case = [
  name: string,
  kind: AudioPlayerKind,
  features: OutputFeatures,
  queue: AudioPlayerQueueState,
  expected: AudioPlayerCapabilities,
];

const cases: Case[] = [
  ["music on the phone", "music", fixedRatePhone, midQueue, music],
  [
    "music on a TV that cannot edit its queue",
    "music",
    bareReceiver,
    midQueue,
    { ...music, shuffleEnabled: false, queueEdit: false, sleepTimer: false },
  ],
  [
    "music on a device that cannot repeat",
    "music",
    { ...fixedRatePhone, repeat: false },
    midQueue,
    { ...music, repeat: false },
  ],
  [
    "the last track",
    "music",
    fixedRatePhone,
    { ...midQueue, canGoNext: false },
    { ...music, canGoNext: false },
  ],
  [
    "music on an output that changes speed, which is for books",
    "music",
    { ...phone, rate: { min: 0.5, max: 2 } },
    midQueue,
    music,
  ],
  ["a book on the phone", "book", phone, midBook, book],
  [
    "a book on an output with one speed",
    "book",
    fixedRatePhone,
    midBook,
    { ...book, speed: null },
  ],
  [
    "a book with a single chapter",
    "book",
    phone,
    { ...midBook, hasChapters: false },
    { ...book, showsPreviousNext: false },
  ],
  [
    "a book on a TV without a sleep timer",
    "book",
    bareReceiver,
    midBook,
    { ...book, speed: null, sleepTimer: false },
  ],
];

describe("audioPlayerCapabilities", () => {
  it.each(cases)("%s", (_name, kind, features, queue, expected) => {
    expect(audioPlayerCapabilities(kind, features, queue)).toEqual(expected);
  });
});
