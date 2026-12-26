/* ============================================================
   BUILD STEP — data/photos/*.json  ->  data/gallery.json
   ------------------------------------------------------------
   Every photo is its own small file so the admin centre can show
   them as a grid of thumbnails; a collection has to be one file
   per entry for Sveltia to do that. The site still reads a single
   data/gallery.json, so Netlify rebuilds it on every deploy.

   The per-photo files GROUP their fields (hockey / f1 / extra) to
   keep Adam's form short. gallery.json is FLAT. This script is the
   only thing that knows how to get from one to the other — if you
   change the shape in admin/config.yml, change it here too.

   It never fails the deploy. If data/photos is missing or empty,
   or a file is unreadable, it leaves the committed gallery.json
   alone and says so. A site that deploys slightly stale beats a
   site that doesn't deploy.
   ============================================================ */

import { readdir, readFile, writeFile, stat } from "node:fs/promises";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT   = join(dirname(fileURLToPath(import.meta.url)), "..");
const PHOTOS = join(ROOT, "data", "photos");
const OUT    = join(ROOT, "data", "gallery.json");

/* The flat key order gallery.json has always used. Keeping it stable
   means a rebuild shows up as no diff at all when nothing changed. */
const ORDER = ["src", "thumb", "ar", "title", "cats", "tag", "series", "comp", "team",
               "driver", "track", "session", "event", "loc", "year", "feat",
               "alt", "wm", "exif"];

/* Read a JPEG's pixel size straight out of its header -- no dependency, and it
   only touches the first few KB. The grid needs this so a tile can reserve the
   right height BEFORE its (lazily loaded) image arrives; without it the masonry
   shuffles as you scroll. */
function jpegSize(buf) {
  if (buf.length < 4 || buf[0] !== 0xFF || buf[1] !== 0xD8) return null;
  let i = 2;
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xFF) { i++; continue; }
    const marker = buf[i + 1];
    if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD9)) { i += 2; continue; }
    const len = buf.readUInt16BE(i + 2);
    const isSOF = marker >= 0xC0 && marker <= 0xCF &&
                  marker !== 0xC4 && marker !== 0xC8 && marker !== 0xCC;
    if (isSOF) return { h: buf.readUInt16BE(i + 5), w: buf.readUInt16BE(i + 7) };
    if (len < 2) return null;
    i += 2 + len;
  }
  return null;
}

/* images/f1/sil-01.jpg -> images/thumbs/f1/sil-01.jpg */
const thumbPath = (src) => src.replace(/^images\//, "images/thumbs/");

/* Adds `ar` (whenever the image is readable) and `thumb` (only when that file
   really exists, so a photo added through /admin just serves full size until a
   thumbnail has been generated for it). Neither can fail the build. */
async function measure(out) {
  if (!out.src) return out;
  try {
    const size = jpegSize(await readFile(join(ROOT, out.src)));
    if (size && size.w && size.h) out.ar = size.w + " / " + size.h;
  } catch { /* unreadable: no ar, the tile falls back to 3/2 */ }
  const t = thumbPath(out.src);
  try {
    if ((await stat(join(ROOT, t))).isFile()) out.thumb = t;
  } catch { /* no thumbnail yet */ }
  return out;
}

function flatten(entry) {
  const g = { ...(entry.hockey || {}), ...(entry.f1 || {}), ...(entry.extra || {}) };
  // `team` lives under hockey OR f1 — whichever section the photo used
  const merged = { ...g, src: entry.src, title: entry.title, cats: entry.cats };
  const out = {};
  for (const k of ORDER) if (merged[k] !== undefined && merged[k] !== "") out[k] = merged[k];
  return out;
}

async function main() {
  let names;
  try {
    names = (await readdir(PHOTOS)).filter(n => n.endsWith(".json"));
  } catch {
    console.warn("build-gallery: no data/photos directory — keeping the committed gallery.json");
    return;
  }
  if (!names.length) {
    console.warn("build-gallery: data/photos is empty — keeping the committed gallery.json");
    return;
  }

  const entries = [];
  for (const name of names.sort()) {
    try {
      const e = JSON.parse(await readFile(join(PHOTOS, name), "utf8"));
      if (!e || !e.src) { console.warn(`build-gallery: ${name} has no image, skipped`); continue; }
      entries.push({ ord: typeof e.ord === "number" ? e.ord : Number.MAX_SAFE_INTEGER, name, e });
    } catch (err) {
      console.warn(`build-gallery: ${name} could not be read (${err.message}), skipped`);
    }
  }

  if (!entries.length) {
    console.warn("build-gallery: nothing readable in data/photos — keeping the committed gallery.json");
    return;
  }

  // Position first; a photo added without one falls to the end, newest last.
  entries.sort((a, b) => a.ord - b.ord || a.name.localeCompare(b.name));

  const photos = await Promise.all(entries.map(x => measure(flatten(x.e))));
  await writeFile(OUT, JSON.stringify({ photos }, null, 2) + "\n", "utf8");
  console.log(`build-gallery: wrote ${photos.length} photos to data/gallery.json`);
}

main().catch(err => {
  // Still not a deploy failure — say what happened and leave the file be.
  console.warn("build-gallery: " + err.message + " — keeping the committed gallery.json");
});
