/**
 * Draws one before/after image for a PR: two screenshots side by side, or one above the
 * other when they are wide, with what changed pointed out and labelled. See
 * .claude/skills/pr-screenshots/SKILL.md.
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
  platform: keyof typeof DEVICE;
  before: string;
  after: string;
  marks: Mark[];
  out: string;
};

const PURPLE = "#A855F7";
const OUTLINE = "#0b0712";
const FONT = "Helvetica Neue, Helvetica, Arial, sans-serif";
/** The frame of each device, by the name the image shows. */
const DEVICE = {
  iOS: { corner: 118, bezel: 16 },
  Android: { corner: 72, bezel: 16 },
  iPad: { corner: 36, bezel: 32 },
  "Android tablet": { corner: 28, bezel: 32 },
  "Apple TV": { corner: 6, bezel: 10 },
  "Android TV": { corner: 6, bezel: 10 },
};
/** A phone less elongated than this, such as an iPhone SE, has a screen with square corners. */
const SQUARE_PHONE = { ratio: 1.9, corner: 6 };
/** The most room an upright screen gets. */
const SCREEN_WIDTH = 960;
const SCREEN_HEIGHT = 2052;
/** A wide screen, a TV or anything in landscape, gets both columns and part of the labels'. */
const WIDE_WIDTH = 2280;
const SCREEN_Y = 120;
const COLUMN = 1060;
const MARGIN = 130;
const LABEL = { x: 2 * COLUMN + MARGIN + 210, width: 640 };
const WIDE_LABEL = { x: LABEL.x + 80, width: LABEL.width - 80 };
const LABEL_GAP = 80;
const TITLE = { size: 60, line: 72 };
const TAG = { size: 36, height: 60, line: 84 };
const BODY = { size: 44, line: 60 };
const WIDTH = LABEL.x + LABEL.width + 60;
/** The row under a screen: Before or After. */
const FOOTER = { gap: 76, height: 48 };
/** Between the Before row and the wide screen under it. */
const STACK_GAP = 110;
/** The platform, in the top right corner, level with the top of the screens. */
const PLATFORM = { margin: 104, bottom: SCREEN_Y + 90 };
/** Between the arrow and what it points at. */
const ARROW_GAP = 16;
/** How far over its target an arrow from above runs, and the turn it takes to come down. */
const ARROW_RISE = 86;
const ARROW_TURN = { width: 64, height: 42 };
/** From the tip of an arrow to the end of its line, inside the head. */
const ARROW_HEAD = 34;
/** The straight end of the line, along the axis of the head. */
const ARROW_END = 14;

const escapeXml = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;");

/** Breaks a text into lines. Helvetica averages about half an em per character. */
function wrap(text: string, size: number, width: number): string[] {
  const limit = Math.floor(width / (size * 0.52));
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

const isPhone = (platform: Spec["platform"]) =>
  platform === "iOS" || platform === "Android";

/** The frame around a screenshot, from its device and its shape. */
function frameOf(
  size: { width: number; height: number },
  platform: Spec["platform"],
) {
  const device = DEVICE[platform];
  if (!device) {
    throw new Error(`platform is one of: ${Object.keys(DEVICE).join(", ")}`);
  }
  const ratio =
    Math.max(size.width, size.height) / Math.min(size.width, size.height);
  return isPhone(platform) && ratio < SQUARE_PHONE.ratio
    ? { ...device, corner: SQUARE_PHONE.corner }
    : device;
}

/** Where both screens go. Wide ones are stacked, so their text stays readable in a PR. */
function layout(
  size: { width: number; height: number },
  platform: Spec["platform"],
) {
  const wide = size.width > size.height;
  const scale = wide
    ? WIDE_WIDTH / size.width
    : Math.min(SCREEN_HEIGHT / size.height, SCREEN_WIDTH / size.width);
  const width = size.width * scale;
  const height = size.height * scale;
  // Phones share one height, so an iOS and an Android image line up. The rest fit their screen.
  const room = !wide && isPhone(platform) ? SCREEN_HEIGHT : height;
  const row = room + FOOTER.gap + FOOTER.height;
  const place = (index: number) => ({
    x: wide ? MARGIN : MARGIN + index * COLUMN + (COLUMN - width) / 2,
    y: SCREEN_Y + (room - height) / 2 + (wide ? index * (row + STACK_GAP) : 0),
    width,
    height,
  });
  return {
    scale,
    label: wide ? WIDE_LABEL : LABEL,
    before: place(0),
    after: place(1),
    bottom: Math.ceil(SCREEN_Y + row + (wide ? row + STACK_GAP : 0) + 80),
  };
}

function screen(
  png: Buffer,
  title: "Before" | "After",
  at: { x: number; y: number; width: number; height: number },
  device: { corner: number; bezel: number },
) {
  const { x, y, width, height } = at;
  const { corner, bezel } = device;
  return `
    <text x="${x + width / 2}" y="${y + height + FOOTER.gap + FOOTER.height}" text-anchor="middle" font-size="64" font-weight="700" fill="#fff">${title}</text>
    <rect x="${x - bezel}" y="${y - bezel}" width="${width + 2 * bezel}" height="${height + 2 * bezel}" rx="${corner + bezel}" fill="#17161c" stroke="#3a3842" stroke-width="3"/>
    <clipPath id="screen${title}"><rect x="${x}" y="${y}" width="${width}" height="${height}" rx="${corner}"/></clipPath>
    <image x="${x}" y="${y}" width="${width}" height="${height}" clip-path="url(#screen${title})" xlink:href="data:image/png;base64,${png.toString("base64")}"/>`;
}

type Point = { x: number; y: number };

/** An arrow, line and head in one color, with a thin dark outline to stand out on a light poster. */
function arrow(from: Point, to: Point, above?: boolean): string {
  const level = above ? to.y - ARROW_RISE : to.y;
  const x = to.x + (above ? ARROW_TURN.width : ARROW_HEAD + ARROW_END);
  const middle = (from.x + x) / 2;
  const end = above
    ? `Q${to.x} ${level} ${to.x} ${level + ARROW_TURN.height} V${to.y - ARROW_HEAD}`
    : `H${to.x + ARROW_HEAD}`;
  const shape = `<path d="M${from.x} ${from.y} C${middle} ${from.y} ${middle} ${level} ${x} ${level} ${end}" fill="none"/><path d="M-5 0 L-36 -19 Q-30 0 -36 19 Z" transform="translate(${to.x} ${to.y}) rotate(${above ? 90 : 180})"/>`;
  const layer = (color: string, width: number) =>
    `<g fill="${color}" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round">${shape}</g>`;
  return layer(OUTLINE, 18) + layer(PURPLE, 9);
}

function draw(spec: Spec, folder: string): string {
  if (!spec.marks?.length) throw new Error("Mark what is new or changed");
  const before = readFileSync(resolve(folder, spec.before));
  const after = readFileSync(resolve(folder, spec.after));
  const size = pngSize(before);
  const afterSize = pngSize(after);
  if (size.width !== afterSize.width || size.height !== afterSize.height) {
    throw new Error("Take both screenshots on the same device");
  }
  const device = frameOf(size, spec.platform);
  const place = layout(size, spec.platform);
  const { label } = place;

  let free = PLATFORM.bottom;
  const placed = [...spec.marks]
    .sort((a, b) => a.at[1] - b.at[1])
    .map((mark) => {
      const to = {
        x:
          place.after.x +
          mark.at[0] * place.scale +
          (mark.above ? 0 : ARROW_GAP),
        y:
          place.after.y +
          mark.at[1] * place.scale -
          (mark.above ? ARROW_GAP : 0),
      };
      const level = to.y - (mark.above ? ARROW_RISE : 0);
      const titles = wrap(mark.title, TITLE.size, label.width);
      const bodies = mark.body ? wrap(mark.body, BODY.size, label.width) : [];
      const height =
        TAG.line + titles.length * TITLE.line + bodies.length * BODY.line;
      const top = Math.max(free, level - TAG.line - TITLE.line / 2);
      free = top + height + LABEL_GAP;
      return { mark, to, titles, bodies, height, top };
    });

  // Labels pushed past the bottom move back up, the last one first.
  let limit = place.bottom - LABEL_GAP;
  for (const item of placed.toReversed()) {
    item.top = Math.min(item.top, limit - item.height);
    limit = item.top - LABEL_GAP;
  }
  if (placed[0].top < PLATFORM.bottom) throw new Error("Too much label text");

  const marks = placed.map(({ mark, to, titles, bodies, top }) => {
    const titleTop = top + TAG.line;
    const bodyTop = titleTop + titles.length * TITLE.line;
    const from = { x: label.x - 28, y: titleTop + TITLE.line / 2 };
    const tag = badge(
      mark.change.toUpperCase(),
      {
        x: label.x,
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
          `<text x="${label.x}" y="${titleTop + 54 + i * TITLE.line}" font-size="${TITLE.size}" font-weight="700" fill="#fff">${escapeXml(line)}</text>`,
      ),
      ...bodies.map(
        (line, i) =>
          `<text x="${label.x}" y="${bodyTop + 48 + i * BODY.line}" font-size="${BODY.size}" fill="#b9b4c7">${escapeXml(line)}</text>`,
      ),
    ];
    return `
    ${arrow(from, to, mark.above)}
    ${tag}
    ${lines.join("\n    ")}`;
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${WIDTH}" height="${place.bottom}" font-family="${FONT}">
    <defs>
      <radialGradient id="bg" cx="50%" cy="38%" r="75%"><stop offset="0" stop-color="#22123a"/><stop offset="0.55" stop-color="#0e0a17"/><stop offset="1" stop-color="#07060b"/></radialGradient>
    </defs>
    <rect width="${WIDTH}" height="${place.bottom}" fill="url(#bg)"/>
    <text x="${WIDTH - PLATFORM.margin}" y="${PLATFORM.margin + 46}" text-anchor="end" font-size="64" font-weight="700" fill="#fff">${spec.platform}</text>${screen(before, "Before", place.before, device)}${screen(after, "After", place.after, device)}${marks.join("")}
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
