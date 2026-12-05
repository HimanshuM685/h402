// Guards for what outside merchants give us: URLs the market then fetches (SSRF), and text agents later read.
import { lookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";

const blocked = new BlockList();
for (const [a, p] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) blocked.addSubnet(a, p, "ipv4");
for (const [a, p] of [["::", 128], ["::1", 128], ["64:ff9b::", 96], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8]] as const)
  blocked.addSubnet(a, p, "ipv6");

const reject = () => Object.assign(new Error("baseUrl must be a public https:// origin"), { status: 422 });

/** Throws 422 unless the URL is https on a public host whose every DNS address is public. */
// ponytail: checked at registration and before each verify; a DNS rebind between this check and the fetch is still possible.
// Pin the resolved address in a custom undici dispatcher if outside merchants become untrusted at scale.
export async function assertPublicHttps(raw: string, resolve = (host: string) => lookup(host, { all: true })) {
  let url: URL;
  try { url = new URL(raw); } catch { throw reject(); }
  if (url.protocol !== "https:" || url.username || url.password) throw reject();
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!isIP(host) && !host.includes(".")) throw reject();
  const addresses = isIP(host) ? [{ address: host, family: isIP(host) }] : await resolve(host).catch(() => []);
  if (!addresses.length || addresses.some(a => blocked.check(a.address, a.family === 6 ? "ipv6" : "ipv4"))) throw reject();
  return url;
}

/** Reads at most `max` bytes of a response body as text. */
export async function readCapped(res: Response, max = 4096) {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (size < max) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  await reader.cancel().catch(() => {});
  return new TextDecoder().decode(Buffer.concat(chunks).subarray(0, max));
}

/**
 * Merchant-written names and descriptions end up in agents' context. Keep them short plain text: no control or
 * bidi characters, no line breaks, and markdown links reduced to their text.
 */
export const merchantText = (v: unknown, max: number) => typeof v !== "string" ? "" : v
  .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
  .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, " ")
  .replace(/\s+/g, " ").trim().slice(0, max);
