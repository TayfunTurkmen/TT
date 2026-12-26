import fs from "node:fs";
import { getStorageDirectory } from "@/lib/r2-media";
import { resolvePublicMediaFile } from "@/lib/media-security";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ path: string[] }> },
) {
  const { path: segments } = await params;
  const entry = await resolvePublicMediaFile(getStorageDirectory(), segments || []);
  if (!entry) return new Response("Not Found", { status: 404 });
  try {
    const data = await fs.promises.readFile(entry.target);
    const headers = new Headers({
      "Content-Type": entry.contentType,
      "Content-Length": String(data.byteLength),
      "Cache-Control": "public, max-age=31536000, immutable",
      "X-Content-Type-Options": "nosniff",
    });
    if (entry.contentType.startsWith("image/svg+xml")) {
      // Also protects legacy files opened directly in the same-origin browser.
      headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    }
    return new Response(new Uint8Array(data), { headers });
  } catch { return new Response("Not Found", { status: 404 }); }
}
