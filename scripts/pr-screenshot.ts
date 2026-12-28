/**
 * Draws one before/after image for a PR: two screenshots side by side, with what changed
 * outlined and labelled. See .claude/skills/pr-screenshots/SKILL.md.
 *
 * bun scripts/pr-screenshot.ts <image.json>
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

type Mark = {
  change: "New" | "Changed";
  /** x, y, width, height, in pixels of the after screenshot. */
  rect: [number, number, number, number];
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
const FOOTER = { y: PHONE_Y + PHONE_HEIGHT + 76, height: 112 };
/** The platform, in the top right corner, level with the top of the phones. */
const PLATFORM = { margin: PHONE_Y - BEZEL, bottom: PHONE_Y + 90 };
const HEIGHT = FOOTER.y + FOOTER.height + 80;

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
  const scale = PHONE_HEIGHT / size.height;
  const width = size.width * scale;
  const x = MARGIN + column * COLUMN + (COLUMN - width) / 2;
  const radius = CORNER[platform];
  const svg = `
    ${badge(title, { x: x + width / 2 - 190, y: FOOTER.y, width: 380, height: FOOTER.height }, 64, title === "After" ? PURPLE : "#52525b")}
    <rect x="${x - BEZEL}" y="${PHONE_Y - BEZEL}" width="${width + 2 * BEZEL}" height="${PHONE_HEIGHT + 2 * BEZEL}" rx="${radius + BEZEL}" fill="#17161c" stroke="#3a3842" stroke-width="3"/>
    <clipPath id="screen${column}"><rect x="${x}" y="${PHONE_Y}" width="${width}" height="${PHONE_HEIGHT}" rx="${radius}"/></clipPath>
    <image x="${x}" y="${PHONE_Y}" width="${width}" height="${PHONE_HEIGHT}" clip-path="url(#screen${column})" xlink:href="data:image/png;base64,${png.toString("base64")}"/>`;
  /** Outlines a part of this screenshot. */
  const outline = (rect: Mark["rect"]) => {
    const pad = 12;
    const [left, top, w, h] = rect.map((n) => n * scale);
    const box = {
      x: x + left - pad,
      y: PHONE_Y + top - pad,
      width: w + 2 * pad,
      height: h + 2 * pad,
    };
    const short = Math.min(box.width, box.height);
    const shape = `x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" rx="${short < 150 ? short / 2 : 44}" fill="none"`;
    // The dark edge keeps the outline visible on a page of the same color.
    const svg = `
    <rect ${shape} stroke="#000" stroke-opacity="0.55" stroke-width="18"/>
    <rect ${shape} stroke="${PURPLE}" stroke-width="8" filter="url(#glow)"/>`;
    return { box, svg };
  };
  return { svg, size, outline };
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
  const marks = [...spec.marks]
    .sort((a, b) => a.rect[1] + a.rect[3] / 2 - (b.rect[1] + b.rect[3] / 2))
    .map((mark) => {
      const { box, svg } = after.outline(mark.rect);
      const middle = box.y + box.height / 2;
      const titles = wrap(mark.title, TITLE.size);
      const bodies = mark.body ? wrap(mark.body, BODY.size) : [];
      const top = Math.max(free, middle - TAG.line - TITLE.line / 2);
      const titleTop = top + TAG.line;
      const bodyTop = titleTop + titles.length * TITLE.line;
      free = bodyTop + bodies.length * BODY.line + LABEL.gap;

      const from = { x: LABEL.x - 28, y: titleTop + TITLE.line / 2 };
      const to = { x: box.x + box.width + 12, y: middle };
      const bend = { x: (from.x + to.x) / 2, y: Math.min(from.y, to.y) - 14 };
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
      return `${svg}
    <path d="M${from.x} ${from.y} Q${bend.x} ${bend.y} ${to.x} ${to.y}" fill="none" stroke="${PURPLE}" stroke-width="7" stroke-linecap="round" marker-end="url(#head)"/>
    ${tag}
    ${lines.join("\n    ")}`;
    });

  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${WIDTH}" height="${HEIGHT}" font-family="${FONT}">
    <defs>
      <radialGradient id="bg" cx="50%" cy="38%" r="75%"><stop offset="0" stop-color="#22123a"/><stop offset="0.55" stop-color="#0e0a17"/><stop offset="1" stop-color="#07060b"/></radialGradient>
      <marker id="head" viewBox="0 0 12 12" refX="9" refY="6" markerWidth="5.5" markerHeight="5.5" orient="auto"><path d="M1 1 L11 6 L1 11 z" fill="${PURPLE}"/></marker>
      <filter id="glow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="9" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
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
