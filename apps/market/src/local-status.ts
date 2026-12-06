import { randomUUID } from "node:crypto";

// Leave time for polling and returning the response around the connector's 60-second request.
export const LOCAL_RELAY_TIMEOUT_MS = 75_000;
export const LOCAL_PURCHASE_TIMEOUT_MS = LOCAL_RELAY_TIMEOUT_MS + 5_000;

// Jobs live in one market process. A restart invalidates old heartbeats.
export const relayInstance = randomUUID();
export function availability(row: {
  paused: boolean; expires_at: Date | null; healthy: boolean;
  relay_instance: string | null; last_online: Date | null;
}, now = Date.now()) {
  if (row.paused || !row.expires_at || row.expires_at.getTime() <= now) return "paused";
  return row.healthy && row.relay_instance === relayInstance && row.last_online &&
    row.last_online.getTime() > now - 30_000 ? "online" : "offline";
}
