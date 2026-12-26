/**
 * Lightweight anti-bot checks for public forms:
 * - honeypot field (`website`) must stay empty
 * - form must not be submitted too quickly
 * - human confirmation checkbox must be checked
 */

export function isLikelyBotSubmission(formData: FormData): boolean {
  const honeypot = String(formData.get("website") ?? "").trim();
  // Elapsed time is measured in the browser (see useFormElapsed), so a visitor
  // whose device clock differs from the server's is not mistaken for a bot.
  const rawElapsed = formData.get("formElapsedMs");
  const elapsed = rawElapsed === null || rawElapsed === "" ? Number.NaN : Number(rawElapsed);
  const tooFast = Number.isFinite(elapsed) && elapsed < 900;
  return Boolean(honeypot) || tooFast;
}

export function hasHumanConfirmation(formData: FormData): boolean {
  const value = String(formData.get("humanCheck") ?? "").trim().toLowerCase();
  return value === "on" || value === "1" || value === "true" || value === "yes";
}

export function verifySimpleFormGuard(formData: FormData): boolean {
  return hasHumanConfirmation(formData) && !isLikelyBotSubmission(formData);
}

// Prevent repeated public submissions from generating unbounded storage and
// notification-email work. The shared global limit also bounds abuse when
// request IP metadata cannot be independently trusted. Per-process defense;
// a multi-replica deployment should additionally enforce limits at its edge.
export function createPublicFormLimiter(windowMs=10*60_000,perIp=5,total=40) {
  const clients = new Map<string,number[]>();
  let global: number[] = [];
  return (ip:string,now=Date.now()) => {
    global=global.filter(t=>now-t<windowMs);
    for (const [key,times] of clients) {
      const fresh=times.filter(t=>now-t<windowMs);
      if(fresh.length)clients.set(key,fresh);else clients.delete(key);
    }
    const key=ip.trim().slice(0,80)||"unknown";
    const times=clients.get(key)||[];
    if(global.length>=total||times.length>=perIp)return false;
    global.push(now);times.push(now);clients.set(key,times);
    return true;
  };
}
export const allowPublicFormSubmission = createPublicFormLimiter();
