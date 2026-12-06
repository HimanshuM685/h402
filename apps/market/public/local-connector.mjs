// Standalone h402 connector. Node 22+, standard library only.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { request } from "node:http";
import { setTimeout as sleep } from "node:timers/promises";

const digest = value => createHash("sha256").update(value).digest("hex");
const uuid = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const route = /^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/;
const localExecutionMs = 60_000;

export function settings(args) {
  const [origin, id, port, path, health_path] = args;
  const url = new URL(origin);
  if (args.length !== 5 || url.origin !== origin || (url.protocol !== "https:" &&
      !(url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname))) ||
      !uuid.test(id) || !/^\d+$/.test(port) || +port < 1024 || +port > 65535 ||
      ![path, health_path].every(p => p.length <= 96 && route.test(p)) || path === health_path) {
    throw new Error("Check the relay origin, share ID, port and two distinct paths.");
  }
  return { origin, id, port: +port, path, health_path };
}

function deviceKey(config) {
  const dir = join(homedir(), ".h402");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const privateFile = stat => process.platform === "win32" || (stat.uid === process.getuid() && !(stat.mode & 0o077));
  if (!lstatSync(dir).isDirectory() || !privateFile(lstatSync(dir))) throw new Error("Use a private ~/.h402 directory.");
  const file = join(dir, digest(JSON.stringify(config)) + ".key");
  // Keys from before the h4o2 -> h402 rename: keep the paired fingerprint.
  try { writeFileSync(file, readFileSync(join(homedir(), ".h4o2", basename(file)), "utf8"), { flag: "wx", mode: 0o600 }); } catch { /* none, or already moved */ }
  try { writeFileSync(file, randomBytes(32).toString("hex"), { flag: "wx", mode: 0o600 }); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  if (!lstatSync(file).isFile() || !privateFile(lstatSync(file))) throw new Error("Unsafe device key permissions.");
  const key = readFileSync(file, "utf8");
  if (!/^[a-f0-9]{64}$/.test(key)) throw new Error("Invalid device key.");
  console.log("Device key file (keep private): ~/.h402/" + digest(JSON.stringify(config)) + ".key");
  return key;
}

// Fixed loopback target. node:http does not follow redirects. Only the buyer's PAYMENT-SIGNATURE and Idempotency-Key are copied in,
// and only the JSON body plus the x402 PAYMENT-REQUIRED and PAYMENT-RESPONSE headers go back to the relay.
const x402Header = /^[A-Za-z0-9+/=_-]{1,16384}$/;
export async function localCall(config, job, stopSignal) {
  const data = job ? JSON.stringify(job.body) : undefined;
  const payment = job?.headers?.["payment-signature"];
  const idempotency = job?.headers?.["idempotency-key"];
  if (job && (!data || Buffer.byteLength(data) > 16384 || !Number.isFinite(job.deadline) || job.deadline <= Date.now() ||
      (payment !== undefined && !x402Header.test(payment)) ||
      (idempotency !== undefined && !/^[\x21-\x7e]{16,200}$/.test(idempotency)))) throw new Error("Invalid or stale job.");
  const timeout = AbortSignal.timeout(job ? Math.max(1, Math.min(localExecutionMs, job.deadline - Date.now())) : 2000);
  const res = await new Promise((resolve, reject) => {
    const req = request({
      hostname: "127.0.0.1", port: config.port, agent: false, method: job ? "POST" : "GET",
      path: job ? config.path : config.health_path,
      headers: job ? { "Content-Type": "application/json", "Accept": "application/json", "Content-Length": Buffer.byteLength(data),
        ...(payment ? { "PAYMENT-SIGNATURE": payment } : {}), ...(idempotency ? { "Idempotency-Key": idempotency } : {}) } : {},
      signal: stopSignal ? AbortSignal.any([timeout, stopSignal]) : timeout,
    }, resolve);
    req.on("error", reject);
    req.end(data);
  });
  if (!job) {
    res.destroy();
    if (res.statusCode < 200 || res.statusCode >= 300) throw new Error("Local API unavailable.");
    return;
  }
  if (res.statusCode < 200 || (res.statusCode >= 300 && res.statusCode < 400) || res.statusCode > 599) {
    res.destroy();
    throw new Error("Redirects are not relayed.");
  }
  const headers = {};
  for (const name of ["payment-required", "payment-response"]) {
    const value = res.headers[name];
    if (value === undefined) continue;
    if (typeof value !== "string" || !x402Header.test(value)) { res.destroy(); throw new Error("Invalid x402 header."); }
    headers[name] = value;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res) {
    size += chunk.length;
    if (size > 65536) throw new Error("Local response too large.");
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks).toString();
  if (body) {
    if (!/^application\/json(?:;|$)/i.test(res.headers["content-type"] ?? "")) throw new Error("Expected JSON.");
    JSON.parse(body);
  }
  return { status: res.statusCode, headers, body };
}

async function start(config) {
  const { origin, id, ...target } = config;
  const secret = deviceKey(config);
  console.log(`Share ${origin}/share/${id} → x402 POST 127.0.0.1:${target.port}${target.path} (health GET ${target.health_path}).`);
  console.log(`Pair this device in Agent settings at ${origin}/agent#local-${id}\nDevice fingerprint: ${digest(secret)}\nCtrl-C to disconnect.`);

  let generation, lastState, checked = 0, healthy = false;
  function state(value) {
    if (value !== lastState) console.log(value);
    lastState = value;
  }
  async function relay(message) {
    const res = await fetch(`${origin}/local-device/${id}`, {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(6000),
      headers: { "content-type": "application/json", authorization: "Bearer " + secret },
      body: JSON.stringify({ ...target, generation, ...message }),
    });
    if (res.status === 401) throw new Error("Waiting for owner pairing.");
    if (!res.ok) throw new Error("Relay unavailable or approval changed.");
    const reply = await res.json();
    if (reply.state === "paused") throw new Error("Paused. Resume in owner settings.");
    return reply;
  }
  const stop = new AbortController();
  const wait = ms => sleep(ms, undefined, { signal: stop.signal }).catch(() => {});
  process.once("SIGINT", () => stop.abort());
  process.once("SIGTERM", () => stop.abort());
  while (!stop.signal.aborted) {
    try {
      if (!generation) {
        generation = (await relay({ type: "hello" })).generation;
        if (!generation) throw new Error("Missing approval.");
        checked = 0;
      }
      if (Date.now() - checked >= 10000) {
        healthy = await localCall(target).then(() => true, () => false);
        checked = Date.now();
      }
      const reply = await relay({ type: "poll", healthy });
      state(healthy ? "Connected. Ready for verification or purchases." : "Local health check failed.");
      if (stop.signal.aborted) break;
      if (healthy && reply.job) {
        // Keep the active share online while the laptop is working on this job.
        let pendingHeartbeat;
        const heartbeat = setInterval(() => {
          pendingHeartbeat = relay({ type: "heartbeat", job: reply.job }).catch(() => {});
        }, 10_000);
        const result = await localCall(target, reply, stop.signal).catch(() => undefined);
        clearInterval(heartbeat);
        await pendingHeartbeat;
        await relay({ type: "result", job: reply.job, ok: !!result, result });
        checked = 0;
      } else await wait(2000);
    } catch (error) {
      generation = undefined;
      state(error.message);
      await wait(4000);
    }
  }
  if (generation) await relay({ type: "poll", healthy: false }).catch(() => {});
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start(settings(process.argv.slice(2))).catch(error => { console.error(error.message); process.exitCode = 1; });
}
