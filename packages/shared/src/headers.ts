import type express from "express";

/** Baseline headers for the JSON APIs. HTML pages add their own CSP (browserHeaders in the market). */
export const apiHeaders: express.RequestHandler = (_req, res, next) => {
  res.set({ "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY" });
  next();
};

/** Public CORS for x402 routes and read-only catalog endpoints: browsers may read the quote and receipt headers. No cookies. */
export const publicCors: express.RequestHandler = (req, res, next) => {
  res.set({
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, PAYMENT-SIGNATURE",
    "Access-Control-Expose-Headers": "PAYMENT-REQUIRED, PAYMENT-RESPONSE, X-HCS-Topic",
    "Access-Control-Max-Age": "600",
  });
  if (req.method === "OPTIONS") return void res.status(204).end();
  next();
};
