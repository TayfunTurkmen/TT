import { isAdminAuthenticated } from "@/lib/admin-auth";
import { getMediaEnv, publicMediaUrl, saveMediaFile } from "@/lib/r2-media";
import { NextResponse } from "next/server";
import { detectRasterImage, readBoundedBytes } from "@/lib/media-security";

export const runtime = "nodejs";

const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
const SAFE_NAME_PATTERN = /[^a-z0-9._-]+/g;

function safeFileName(name: string) {
  const base = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(SAFE_NAME_PATTERN, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90);
  return base || "upload";
}

export async function POST(request: Request) {
  if (!(await isAdminAuthenticated())) {
    return NextResponse.json({ ok: false, error: "locked" }, { status: 401 });
  }

  let formData: FormData;
  try {
    const bytes = await readBoundedBytes(request, MAX_UPLOAD_BYTES + 64 * 1024);
    formData = await new Response(bytes, { headers: { "Content-Type": request.headers.get("content-type") || "" } }).formData();
  } catch (error) {
    return NextResponse.json({ ok: false, error: "invalid" }, { status: error instanceof RangeError ? 413 : 400 });
  }
  const file = formData.get("file");
  if (!(file instanceof File)) {
    return NextResponse.json({ ok: false, error: "invalid" }, { status: 400 });
  }
  if (!file.type.startsWith("image/") || file.size < 1 || file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json({ ok: false, error: "invalid" }, { status: 400 });
  }

  const bytes = await file.arrayBuffer();
  const detected = detectRasterImage(new Uint8Array(bytes));
  // Public uploaded assets must be genuine supported raster formats. Generated
  // internal SVG thumbnails use the separate, escaped server-side builder.
  if (!detected) return NextResponse.json({ ok: false, error: "invalid" }, { status: 400 });
  const basename = safeFileName(file.name.replace(/\.[^.]*$/, ""));
  const key = `media/${new Date().toISOString().slice(0, 10)}/${crypto.randomUUID()}-${basename}${detected.extension}`;
  const { bucket, publicBaseUrl } = getMediaEnv();

  if (bucket) {
    await bucket.put(key, bytes, {
      httpMetadata: {
        contentType: detected.mime,
      },
      customMetadata: {
        originalName: file.name.slice(0, 120),
      },
    });

    return NextResponse.json({
      ok: true,
      key,
      url: publicMediaUrl(key, publicBaseUrl),
    });
  }

  // Persistent storage (Coolify / local Docker)
  try {
    const url = await saveMediaFile(key, bytes);
    return NextResponse.json({
      ok: true,
      key,
      url,
    });
  } catch (err) {
    console.error("Failed to save media to persistent storage:", err);
    return NextResponse.json({ ok: false, error: "storage" }, { status: 500 });
  }
}
