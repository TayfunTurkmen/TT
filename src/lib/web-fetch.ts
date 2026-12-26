import { downloadPublicPage } from "./outbound-fetch";
export { isSafePublicHttpUrl } from "./outbound-fetch";

const EN_STOP = new Set([
  "the",
  "and",
  "for",
  "that",
  "this",
  "with",
  "from",
  "your",
  "have",
  "will",
  "were",
  "been",
  "their",
  "about",
  "into",
  "more",
  "other",
  "some",
  "than",
  "when",
  "what",
  "which",
  "while",
  "where",
  "after",
  "before",
  "also",
  "such",
  "each",
  "many",
  "over",
  "only",
  "most",
  "much",
  "can",
  "not",
  "are",
  "was",
  "but",
  "has",
  "had",
  "its",
  "our",
  "out",
  "you",
  "all",
  "any",
  "may",
  "one",
  "how",
  "who",
  "why",
]);

const TR_STOP = new Set([
  "ve",
  "bir",
  "bu",
  "şu",
  "o",
  "da",
  "de",
  "ki",
  "mi",
  "mı",
  "mu",
  "mü",
  "için",
  "ile",
  "gibi",
  "çok",
  "daha",
  "veya",
  "ya",
  "hem",
  "her",
  "olan",
  "olarak",
  "üzerine",
  "kadar",
  "sonra",
  "önce",
  "içinde",
  "arasında",
  "en",
  "büyük",
  "kendi",
  "olan",
  "ancak",
]);

export async function fetchPageText(urlString: string): Promise<
  | { ok: true; url: string; title: string; text: string }
  | { ok: false; url: string; error: string }
> {
  try {
    const {url, body} = await downloadPublicPage(urlString);
    const html = new TextDecoder("utf-8", {fatal:false}).decode(body);
    const title = extractTitle(html) || url.hostname;
    const text = htmlToPlainText(html);
    if (!text || text.length < 80) return {ok:false,url:url.toString(),error:"too-little-text"};
    return {ok:true,url:url.toString(),title,text};
  } catch (error) {
    return {ok:false,url:urlString,error:error instanceof Error ? error.message : "fetch-failed"};
  }
}

function extractTitle(html: string): string | null {
  const og = html.match(/property=["']og:title["'][^>]*content=["']([^"']+)["']/i);
  if (og?.[1]) return decodeBasicEntities(og[1].trim());
  const t = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (t?.[1]) return decodeBasicEntities(stripTags(t[1]).trim());
  return null;
}

function stripTags(s: string): string {
  return s.replace(/<[^>]+>/g, " ");
}

function decodeBasicEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function htmlToPlainText(html: string): string {
  const noScripts = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ");
  const text = stripTags(noScripts);
  return decodeBasicEntities(text).replace(/\s+/g, " ").trim();
}

export function extractKeywords(text: string, locale: "en" | "tr", limit = 8): string[] {
  const stop = locale === "tr" ? TR_STOP : EN_STOP;
  const words = text
    .toLowerCase()
    .replace(/[^a-zğüşıöç0-9\s]/gi, " ")
    .split(/\s+/)
    .filter((w) => w.length > 3 && !stop.has(w));

  const freq = new Map<string, number>();
  for (const w of words) {
    freq.set(w, (freq.get(w) ?? 0) + 1);
  }
  return [...freq.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([w]) => w)
    .slice(0, limit);
}

export function extractSentences(text: string, max = 12): string[] {
  const parts = text
    .replace(/\s+/g, " ")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 40 && s.length < 520);

  const out: string[] = [];
  for (const s of parts) {
    if (looksLikeBoilerplate(s)) continue;
    out.push(clampWords(s, 48));
    if (out.length >= max) break;
  }
  return out;
}

function looksLikeBoilerplate(s: string): boolean {
  const lower = s.toLowerCase();
  return (
    (lower.includes("cookie") && lower.includes("privacy")) ||
    lower.includes("subscribe to our newsletter") ||
    (lower.includes("sign in") && lower.includes("register")) ||
    lower.includes("javascript:")
  );
}

function clampWords(s: string, maxWords: number): string {
  const w = s.split(/\s+/);
  if (w.length <= maxWords) return s;
  return `${w.slice(0, maxWords).join(" ")} …`;
}
