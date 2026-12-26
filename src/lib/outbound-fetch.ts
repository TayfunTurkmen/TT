import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import http from "node:http";
import https from "node:https";

const MAX_BYTES = 900_000;
const DEADLINE_MS = 18_000;
const MAX_REDIRECTS = 4;

const denied = new BlockList();
for (const [base, prefix] of [
  ["0.0.0.0",8], ["10.0.0.0",8], ["100.64.0.0",10], ["127.0.0.0",8],
  ["169.254.0.0",16], ["172.16.0.0",12], ["192.0.0.0",24], ["192.0.2.0",24],
  ["192.168.0.0",16], ["198.18.0.0",15], ["198.51.100.0",24], ["203.0.113.0",24],
  ["224.0.0.0",4], ["240.0.0.0",4],
] as const) denied.addSubnet(base, prefix, "ipv4");
for (const [base,prefix] of [
  ["2001::",23], ["2001:db8::",32], ["2002::",16], ["3fff::",20],
] as const) denied.addSubnet(base,prefix,"ipv6");

function plainHost(hostname: string) { return hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, ""); }

export function publicIp(address: string): boolean {
  const host = plainHost(address), family = isIP(host);
  if (family === 4) return !denied.check(host,"ipv4");
  // Default-deny IPv6 outside global unicast. Excludes mapped, local, multicast,
  // NAT64 and other special addresses, in addition to reserved global ranges.
  return family === 6 && /^[23]/i.test(host) && !denied.check(host,"ipv6");
}

export function isSafePublicHttpUrl(raw: string): { ok: true; url: URL } | { ok: false; reason: string } {
  try {
    const url = new URL(raw.trim()), host = plainHost(url.hostname);
    if (url.protocol !== "http:" && url.protocol !== "https:") return {ok:false,reason:"only-http-https"};
    if (url.username || url.password) return {ok:false,reason:"no-credentials-in-url"};
    if (url.port && url.port !== (url.protocol === "https:" ? "443" : "80")) return {ok:false,reason:"blocked-port"};
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
        host.endsWith(".internal") || host === "metadata.google.internal" || (!isIP(host) && !host.includes("."))) {
      return {ok:false,reason:"blocked-host"};
    }
    if (isIP(host) && !publicIp(host)) return {ok:false,reason:"blocked-ip"};
    return {ok:true,url};
  } catch { return {ok:false,reason:"invalid-url"}; }
}

type Address = { address: string; family: number };
type Resolve = (hostname: string) => Promise<Address[]>;
const resolveHost: Resolve = hostname => lookup(hostname,{all:true,verbatim:true});

export async function resolvePublicAddress(url: URL, resolver: Resolve = resolveHost): Promise<Address> {
  const safe = isSafePublicHttpUrl(url.toString());
  if (!safe.ok) throw new Error(safe.reason);
  const host = plainHost(url.hostname), family = isIP(host);
  const addresses = family ? [{address:host,family}] : await resolver(host);
  // Reject mixed public/private DNS answers instead of allowing fallback.
  if (!addresses.length || addresses.some(a => !publicIp(a.address) || a.family !== isIP(a.address))) {
    throw new Error("blocked-dns-address");
  }
  return addresses[0];
}

type Download = { status: number; location?: string; body?: Uint8Array };
type RequestPinned = (url: URL, endpoint: Address, signal: AbortSignal) => Promise<Download>;

const pinnedRequest: RequestPinned = (url, endpoint, signal) => new Promise((resolve,reject) => {
  const protocol = url.protocol === "https:" ? https : http;
  const host = plainHost(url.hostname);
  // Connect to the exact validated IP; no second DNS lookup and no redirect
  // handling by the transport. Preserve the original Host/SNI for virtual hosts.
  const req = protocol.request({
    hostname:endpoint.address, family:endpoint.family,
    port:url.protocol === "https:" ? 443 : 80,
    ...(url.protocol === "https:" && !isIP(host) ? {servername:host} : {}),
    path:url.pathname + url.search, method:"GET", agent:false, signal,
    headers:{
      Host:url.host, "User-Agent":"TayfunSiteResearchBot/1.0 (+https://tayfunturkmen.com) research-only",
      Accept:"text/html,application/xhtml+xml,text/plain;q=0.9", "Accept-Encoding":"identity",
    },
  }, res => {
    const status = res.statusCode || 0;
    if ([301,302,303,307,308].includes(status)) {
      resolve({status,location:res.headers.location});res.destroy();return;
    }
    if (status < 200 || status >= 300) {resolve({status});res.destroy();return;}
    const type = res.headers["content-type"] || "";
    if (!/^(text\/html|application\/xhtml\+xml|text\/plain)(?:;|$)/i.test(type)) {
      reject(new Error("unsupported-content-type"));res.destroy();return;
    }
    if (Number(res.headers["content-length"] || 0) > MAX_BYTES || 
        (res.headers["content-encoding"] && res.headers["content-encoding"] !== "identity")) {
      reject(new Error("too-large-or-encoded"));res.destroy();return;
    }
    let size=0;const chunks:Buffer[]=[];
    res.on("data",(chunk:Buffer)=>{
      size+=chunk.byteLength;
      if (size > MAX_BYTES) {reject(new Error("too-large"));res.destroy();return;}
      chunks.push(chunk);
    });
    res.on("error",reject);
    res.on("end",()=>resolve({status,body:Buffer.concat(chunks)}));
    res.on("aborted",()=>reject(new Error("response-aborted")));
  });
  req.on("error",reject);req.end();
});

export async function downloadPublicPage(raw: string, dependencies?: {resolve?: Resolve; request?: RequestPinned}) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<never>((_,reject)=>{
    timer=setTimeout(()=>{controller.abort();reject(new Error("fetch-timeout"));},DEADLINE_MS);
  });
  const download=async()=>{
    let current=raw;
    for(let hop=0;hop<=MAX_REDIRECTS;hop++){
      const safe=isSafePublicHttpUrl(current);
      if(!safe.ok)throw new Error(safe.reason);
      const endpoint=await resolvePublicAddress(safe.url,dependencies?.resolve);
      if(controller.signal.aborted)throw new Error("fetch-timeout");
      const res=await (dependencies?.request ?? pinnedRequest)(safe.url,endpoint,controller.signal);
      if([301,302,303,307,308].includes(res.status)){
        if(!res.location || hop===MAX_REDIRECTS)throw new Error("redirect-limit");
        current=new URL(res.location,safe.url).toString();continue;
      }
      if(res.status<200||res.status>=300)throw new Error(`http-${res.status}`);
      if(!res.body || res.body.byteLength>MAX_BYTES)throw new Error("invalid-response");
      return {url:safe.url,body:res.body};
    }
    throw new Error("redirect-limit");
  };
  try{return await Promise.race([download(),timeout]);}
  finally{clearTimeout(timer!);controller.abort();}
}
