// Side-effect import: load .env into process.env before any module that reads env at import time
// (db.ts, pins.ts). Import it first. File values win, because bootstrap may have just updated the file.
import { readEnvFile } from "./env-file.ts";

for (const [k, v] of Object.entries(readEnvFile())) if (v !== "") process.env[k] = v;
