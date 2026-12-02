/** Read a few facts from the ORIGINAL file bytes without decoding or re-encoding anything (the bytes are never modified). */

export type FileKind = 'jpeg' | 'heic' | 'other';

export function sniff(b: Uint8Array): FileKind {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (b.length > 12 && String.fromCharCode(b[4], b[5], b[6], b[7]) === 'ftyp') {
    const brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
    if (/^(heic|heix|hevc|hevx|heim|heis|hevm|hevs|mif1|msf1)$/.test(brand)) return 'heic';
  }
  return 'other';
}

export interface JpegFacts { width: number | null; height: number | null; orientation: number | null }

/** Pixel size from the SOF marker and the EXIF orientation tag, if present. Returns nulls when it cannot tell. */
export function jpegFacts(b: Uint8Array): JpegFacts {
  const out: JpegFacts = { width: null, height: null, orientation: null };
  let i = 2;
  while (i + 4 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const marker = b[i + 1];
    if (marker === 0xff) { i++; continue; }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { i += 2; continue; }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (marker === 0xe1 && out.orientation === null) out.orientation = exifOrientation(b, i + 4, i + 2 + len);
    if ((marker >= 0xc0 && marker <= 0xcf) && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      out.height = (b[i + 5] << 8) | b[i + 6];
      out.width = (b[i + 7] << 8) | b[i + 8];
      break;
    }
    if (marker === 0xda) break; // start of scan: no more headers
    i += 2 + len;
  }
  return out;
}

function exifOrientation(b: Uint8Array, start: number, end: number): number | null {
  if (end > b.length || String.fromCharCode(b[start], b[start + 1], b[start + 2], b[start + 3]) !== 'Exif') return null;
  const t = start + 6;
  const little = b[t] === 0x49;
  const u16 = (o: number) => (little ? b[o] | (b[o + 1] << 8) : (b[o] << 8) | b[o + 1]);
  const u32 = (o: number) => (little ? (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0 : ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0);
  if (u16(t + 2) !== 42) return null;
  const ifd = t + u32(t + 4);
  if (ifd + 2 > b.length) return null;
  const n = u16(ifd);
  for (let k = 0; k < n; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 > b.length) return null;
    if (u16(e) === 0x0112) { const v = u16(e + 8); return v >= 1 && v <= 8 ? v : null; }
  }
  return null;
}

/** True when the upright picture is taller than wide (EXIF orientation 5-8 swaps the stored width and height). */
export function isPortrait(f: JpegFacts): boolean | null {
  if (!f.width || !f.height) return null;
  const swapped = f.orientation !== null && f.orientation >= 5;
  const w = swapped ? f.height : f.width;
  const h = swapped ? f.width : f.height;
  return h > w;
}

export async function sha256Hex(buf: ArrayBuffer): Promise<string | null> {
  const subtle = typeof crypto !== 'undefined' ? crypto.subtle : undefined;
  if (!subtle) return null; // insecure origin: the server still hashes the bytes itself
  const d = new Uint8Array(await subtle.digest('SHA-256', buf));
  return Array.from(d, x => x.toString(16).padStart(2, '0')).join('');
}

export type OsFamily = 'ios_safari' | 'ios_other' | 'android' | 'unknown';
export function detectOs(ua: string): OsFamily {
  if (/iPhone|iPad|iPod/.test(ua)) return /CriOS|FxiOS|EdgiOS/.test(ua) ? 'ios_other' : 'ios_safari';
  if (/Android/.test(ua)) return 'android';
  return 'unknown';
}
