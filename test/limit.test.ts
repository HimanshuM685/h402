import { expect, it } from "vitest";
import { rateKey } from "../apps/market/src/limit.ts";

it("keys IPv6 by its /64 however the address is compressed", () => {
  const a = rateKey("2001:db8::1:2:3:4");
  expect(a).toBe("2001:db8:0:0::/64");
  expect(rateKey("2001:db8::9:2:3:5")).toBe(a);
  expect(rateKey("2001:db8:0:0:ffff::1")).toBe(a);
  expect(rateKey("2001:0db8:0000:0000::")).toBe(a);
  expect(rateKey("2001:db8:1::")).toBe("2001:db8:1:0::/64");
  expect(rateKey("::1")).toBe("0:0:0:0::/64");
  expect(rateKey("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
  expect(rateKey("203.0.113.9")).toBe("203.0.113.9");
  expect(rateKey("::ffff:203.0.113.9")).toBe("::ffff:203.0.113.9");
});
