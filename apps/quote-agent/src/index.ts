// Quote agent: paid Uniswap Trading API routes (see app.ts). Quotes, data and unsigned calldata only.
import { createApp } from "./app.ts";

const PAY_TO = process.env.QUOTE_ID!;
const port = Number(process.env.QUOTE_PORT ?? 4023);
createApp({ payTo: PAY_TO }).listen(port, () => console.log(`quote agent on :${port}, payTo ${PAY_TO}`));
