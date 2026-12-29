/**
 * Draws one before/after image for a PR: two screenshots side by side, with what changed
 * pointed out and labelled. See .claude/skills/pr-screenshots/SKILL.md.
 *
 * bun scripts/pr-screenshot.ts <image.json>
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

type Mark = {
  change: "New" | "Changed";
  /** Where the arrow ends: x, y on the change's right edge, in pixels of the after screenshot. */
  at: [number, number];
  /** Comes in from above, with `at` on the top edge, when it would cross other things. */
  above?: boolean;
  title: string;
  body?: string;
};

type Spec = {
  platform: "iOS" | "Android";
  before: string;
  after: string;
  marks: Mark[];
  out: string;
};

const PURPLE = "#A855F7";
const FONT = "Helvetica Neue, Helvetica, Arial, sans-serif";
/** The most room a phone gets. A landscape one fills the width instead. */
const PHONE_WIDTH = 960;
const PHONE_HEIGHT = 2052;
const PHONE_Y = 120;
const COLUMN = 1060;
const MARGIN = 130;
const BEZEL = 16;
const CORNER = { iOS: 118, Android: 72 };
const LABEL = { x: 2 * COLUMN + MARGIN + 210, width: 640, gap: 80 };
const TITLE = { size: 60, line: 72 };
const TAG = { size: 36, height: 60, line: 84 };
const BODY = { size: 44, line: 60 };
const WIDTH = LABEL.x + LABEL.width + 60;
/** The row under the phones: Before and After. */
const FOOTER = { gap: 76, height: 48 };
/** The platform, in the top right corner, level with the top of the phones. */
const PLATFORM = { margin: PHONE_Y - BEZEL, bottom: PHONE_Y + 90 };
/** Between the arrow and what it points at. */
const ARROW_GAP = 16;
/** How far over its target an arrow from above runs. */
const ARROW_RISE = 34;
const HEIGHT = PHONE_Y + PHONE_HEIGHT + FOOTER.gap + FOOTER.height + 80;

const escapeXml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

/** Breaks a text into lines. Helvetica averages about half an em per character. */
function wrap(text: string, size: number): string[] {
  const limit = Math.floor(LABEL.width / (size * 0.52));
  const lines: string[] = [];
  for (const word of text.split(/\s+/)) {
    const last = lines.at(-1);
    if (last !== undefined && last.length + word.length < limit) {
      lines[lines.length - 1] = `${last} ${word}`;
    } else {
      lines.push(word);
    }
  }
  return lines;
}

/** A filled badge with its text in the middle. */
function badge(
  text: string,
  at: { x: number; y: number; width: number; height: number },
  size: number,
  color: string,
) {
  return `<rect x="${at.x}" y="${at.y}" width="${at.width}" height="${at.height}" rx="${at.height / 2}" fill="${color}"/><text x="${at.x + at.width / 2}" y="${at.y + at.height / 2 + size * 0.36}" text-anchor="middle" font-size="${size}" font-weight="700" fill="#fff">${text}</text>`;
}

function pngSize(png: Buffer): { width: number; height: number } {
  if (png.toString("latin1", 1, 4) !== "PNG") throw new Error("Not a PNG");
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

function phone(
  file: string,
  title: "Before" | "After",
  column: number,
  platform: Spec["platform"],
) {
  const png = readFileSync(file);
  const size = pngSize(png);
  const scale = Math.min(PHONE_HEIGHT / size.height, PHONE_WIDTH / size.width);
  const width = size.width * scale;
  const height = size.height * scale;
  const x = MARGIN + column * COLUMN + (COLUMN - width) / 2;
  const y = PHONE_Y + (PHONE_HEIGHT - height) / 2;
  const radius = CORNER[platform];
  const svg = `
    <text x="${x + width / 2}" y="${y + height + FOOTER.gap + FOOTER.height}" text-anchor="middle" font-size="64" font-weight="700" fill="#fff">${title}</text>
    <rect x="${x - BEZEL}" y="${y - BEZEL}" width="${width + 2 * BEZEL}" height="${height + 2 * BEZEL}" rx="${radius + BEZEL}" fill="#17161c" stroke="#3a3842" stroke-width="3"/>
    <clipPath id="screen${column}"><rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${radius}"/></clipPath>
    <image x="${x}" y="${y}" width="${width}" height="${height}" clip-path="url(#screen${column})" xlink:href="data:image/png;base64,${png.toString("base64")}"/>`;
  return { svg, size, x, y, scale };
}

function draw(spec: Spec, folder: string): string {
  if (!spec.marks?.length) throw new Error("Mark what is new or changed");
  const before = phone(
    resolve(folder, spec.before),
    "Before",
    0,
    spec.platform,
  );
  const after = phone(resolve(folder, spec.after), "After", 1, spec.platform);
  if (
    before.size.width !== after.size.width ||
    before.size.height !== after.size.height
  ) {
    throw new Error("Take both screenshots on the same device");
  }

  let free = PLATFORM.bottom;
  const placed = [...spec.marks]
    .sort((a, b) => a.at[1] - b.at[1])
    .map((mark) => {
      const to = {
        x: after.x + mark.at[0] * after.scale + (mark.above ? 0 : ARROW_GAP),
        y: after.y + mark.at[1] * after.scale - (mark.above ? ARROW_GAP : 0),
      };
      const level = to.y - (mark.above ? ARROW_RISE : 0);
      const titles = wrap(mark.title, TITLE.size);
      const bodies = mark.body ? wrap(mark.body, BODY.size) : [];
      const height =
        TAG.line + titles.length * TITLE.line + bodies.length * BODY.line;
      const top = Math.max(free, level - TAG.line - TITLE.line / 2);
      free = top + height + LABEL.gap;
      return { mark, to, titles, bodies, height, top };
    });

  // Labels pushed past the bottom move back up, the last one first.
  let limit = HEIGHT - LABEL.gap;
  for (const label of placed.toReversed()) {
    label.top = Math.min(label.top, limit - label.height);
    limit = label.top - LABEL.gap;
  }
  if (placed[0].top < PLATFORM.bottom) throw new Error("Too much label text");

  const marks = placed.map(({ mark, to, titles, bodies, top }) => {
    const titleTop = top + TAG.line;
    const bodyTop = titleTop + titles.length * TITLE.line;
    const from = { x: LABEL.x - 28, y: titleTop + TITLE.line / 2 };
    const bend = mark.above
      ? { x: to.x, y: Math.min(from.y, to.y - ARROW_RISE) }
      : { x: (from.x + to.x) / 2, y: Math.min(from.y, to.y) - 14 };
    const tag = badge(
      mark.change.toUpperCase(),
      {
        x: LABEL.x,
        y: top,
        width: mark.change === "New" ? 130 : 230,
        height: TAG.height,
      },
      TAG.size,
      PURPLE,
    );
    const lines = [
      ...titles.map(
        (line, i) =>
          `<text x="${LABEL.x}" y="${titleTop + 54 + i * TITLE.line}" font-size="${TITLE.size}" font-weight="700" fill="#fff">${escapeXml(line)}</text>`,
      ),
      ...bodies.map(
        (line, i) =>
          `<text x="${LABEL.x}" y="${bodyTop + 48 + i * BODY.line}" font-size="${BODY.size}" fill="#b9b4c7">${escapeXml(line)}</text>`,
      ),
    ];
    return `
    <path d="M${from.x} ${from.y} Q${bend.x} ${bend.y} ${to.x} ${to.y}" fill="none" stroke="${PURPLE}" stroke-width="7" stroke-linecap="round" marker-end="url(#head)"/>
    ${tag}
    ${lines.join("\n    ")}`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${WIDTH}" height="${HEIGHT}" font-family="${FONT}">
    <defs>
      <radialGradient id="bg" cx="50%" cy="38%" r="75%"><stop offset="0" stop-color="#22123a"/><stop offset="0.55" stop-color="#0e0a17"/><stop offset="1" stop-color="#07060b"/></radialGradient>
      <marker id="head" viewBox="0 0 12 12" refX="9" refY="6" markerWidth="5.5" markerHeight="5.5" orient="auto"><path d="M1 1 L11 6 L1 11 z" fill="${PURPLE}"/></marker>
    </defs>
    <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#bg)"/>
    <text x="${WIDTH - PLATFORM.margin}" y="${PLATFORM.margin + 46}" text-anchor="end" font-size="64" font-weight="700" fill="#fff">${spec.platform}</text>${before.svg}${after.svg}${marks.join("")}
  </svg>`;
}

const file = process.argv[2];
if (!file) throw new Error("Usage: bun scripts/pr-screenshot.ts <image.json>");
const spec: Spec = JSON.parse(readFileSync(file, "utf8"));
const out = resolve(dirname(file), spec.out);
execFileSync("rsvg-convert", ["--unlimited", "-o", out], {
  input: draw(spec, dirname(file)),
});
console.log(out);
