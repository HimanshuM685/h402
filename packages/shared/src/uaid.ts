import { createHash } from "node:crypto";
import bs58 from "bs58";
import { canonical } from "./canon.ts";
import { NETWORK } from "./pins.ts";

export const hederaEntityId = /^(?:0|[1-9]\d{0,18})\.(?:0|[1-9]\d{0,18})\.(?:0|[1-9]\d{0,18})$/;

/** HCS-14 AID. Keep these inputs fixed so releases and client changes preserve the identity. */
export function agentIdentity(account: string) {
  const data = {
    registry: "h402",
    name: "h402 Agent",
    version: "1.0.0",
    protocol: "mcp",
    nativeId: `${NETWORK}:${account}`,
    skills: [17], // API integration
  };
  const id = bs58.encode(createHash("sha384").update(canonical(data)).digest());
  return { uaid: `uaid:aid:${id};uid=${account};registry=${data.registry};proto=${data.protocol};nativeId=${data.nativeId}`, data };
}
