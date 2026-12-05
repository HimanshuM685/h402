import type express from "express";

/** Baseline headers for the JSON APIs. HTML pages add their own CSP (browserHeaders in the market). */
export const apiHeaders: express.RequestHandler = (_req, res, next) => {
  res.set({ "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY" });
  next();
};
