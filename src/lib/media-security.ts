import fs from "node:fs";
import path from "node:path";

const TYPES: Record<string, string> = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".webp": "image/webp", ".gif": "image/gif", ".avif": "image/avif",
  ".ico": "image/x-icon", ".svg": "image/svg+xml; charset=utf-8",
};

export function detectRasterImage(bytes: Uint8Array): { extension: string; mime: string } | null {
  const match = (offset: number, ...magic: number[]) => magic.every((n, i) => bytes[offset + i] === n);
  const ascii = (offset: number, text: string) => match(offset, ...Array.from(text, c => c.charCodeAt(0)));
  let extension: string | null = null;
  if (match(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) extension = ".png";
  else if (match(0, 0xff, 0xd8, 0xff)) extension = ".jpg";
  else if (ascii(0, "GIF87a") || ascii(0, "GIF89a")) extension = ".gif";
  else if (ascii(0, "RIFF") && ascii(8, "WEBP")) extension = ".webp";
  else if (ascii(4, "ftyp") && (ascii(8, "avif") || ascii(8, "avis"))) extension = ".avif";
  else if (match(0, 0, 0, 1, 0)) extension = ".ico";
  return extension ? { extension, mime: TYPES[extension] } : null;
}

export function safeMediaRelativePath(segments: string[]): string | null {
  if (segments.length < 2 || segments[0] !== "media" ||
    segments.some(segment => !segment || segment.startsWith(".") || /[\\/:\x00-\x1f\x7f]/.test(segment))) return null;
  const ext = path.extname(segments[segments.length - 1]).toLowerCase();
  return TYPES[ext] ? path.join(...segments) : null;
}

export function mediaContentType(filename: string) {
  return TYPES[path.extname(filename).toLowerCase()] ?? null;
}

function inside(root: string, target: string) {
  const relative = path.relative(root, target);
  return Boolean(relative) && relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}

export async function resolvePublicMediaFile(root: string, segments: string[]) {
  const relative = safeMediaRelativePath(segments);
  if (!relative) return null;
  try {
    const base = await fs.promises.realpath(root);
    const publicRoot = await fs.promises.realpath(path.join(base, "media"));
    if (!inside(base, publicRoot)) return null;
    const target = await fs.promises.realpath(path.resolve(base, relative));
    if (!inside(publicRoot, target) || !mediaContentType(target)) return null;
    const stat = await fs.promises.stat(target);
    if (!stat.isFile()) return null;
    return { target, stat, contentType: mediaContentType(target)! };
  } catch { return null; }
}

export async function writePublicMediaFile(root: string, segments: string[], data: Buffer) {
  if (!safeMediaRelativePath(segments)) throw new Error("Invalid media storage key");
  await fs.promises.mkdir(root, {recursive:true});
  const base = await fs.promises.realpath(root);
  let directory = base;
  for (const segment of segments.slice(0,-1)) {
    const next = path.join(directory,segment);
    await fs.promises.mkdir(next).catch((error: NodeJS.ErrnoException) => { if(error.code!=="EEXIST") throw error; });
    const real = await fs.promises.realpath(next);
    if (!inside(base,real) || real!==next || !(await fs.promises.stat(real)).isDirectory()) {
      throw new Error("Invalid media storage directory");
    }
    directory = real;
  }
  const target = path.join(directory,segments[segments.length-1]);
  if (!inside(base,target)) throw new Error("Invalid media storage path");
  // Generated thumbnails may legitimately be updated, but never follow a
  // preexisting symlink in the writable persistent media directory.
  const file = await fs.promises.open(target, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | fs.constants.O_NOFOLLOW, 0o640);
  try { await file.writeFile(data); } finally { await file.close(); }
}

export async function readBoundedBytes(request: Request, limit: number): Promise<ArrayBuffer> {
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > limit) throw new RangeError("request-too-large");
  if (!request.body) throw new Error("missing-request");
  const reader = request.body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        throw new RangeError("request-too-large");
      }
      chunks.push(value);
    }
    const buffer = new ArrayBuffer(size);
    const output = new Uint8Array(buffer);
    let offset = 0;
    for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.byteLength; }
    return buffer;
  } finally { reader.releaseLock(); }
}
