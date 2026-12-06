# Uniswap API feedback

Notes from building h402's quote agent (`apps/quote-agent`, client in `packages/shared/src/uniswap.ts`) on the Uniswap Trading API. h402 sells `POST /quote` for $0.01 over x402 on Hedera testnet; the agent calls `POST https://trade-api.gateway.uniswap.org/v1/quote` and maps the CLASSIC response. No API keys or secrets are in this file or the repository.

## What worked well

- One endpoint gives everything a buyer needs to judge a swap: input/output amounts, `priceImpact`, `gasUseEstimate`, `gasFeeUSD` and a readable `routeString`. We pass those through almost unchanged.
- The required body is small (`type`, `amount`, `tokenInChainId`, `tokenOutChainId`, `tokenIn`, `tokenOut`, `swapper`), so a paid agent can validate input before it spends an upstream call.
- Native ETH as the zero address and atomic-unit string amounts avoid float and wrapping surprises.
- App custom links (`app.uniswap.org/swap?chain=…&inputCurrency=…&outputCurrency=…&value=…&field=…`) let us hand the buyer a "do it yourself" link without ever touching their wallet or our key.

## Friction

- A `swapper` address is required even for a price-only quote. We send a fixed placeholder (`0x…dEaD`); a documented quote-only mode would make that explicit.
- The response shape depends on `routing` (CLASSIC, DUTCH_V2, PRIORITY, bridges…). For a paid quote we want only CLASSIC so the fields we sell are always present. Without `protocols`, ETH to USDC on Base often came back as UniswapX; we now send `protocols: ["V2", "V3", "V4"]`. The sunset of `routingPreference: "CLASSIC"` made this easy to miss.
- `x-universal-router-version` changes which fields come back; we pin `2.1.2`. It would help to see in the docs which fields depend on that header.
- Testnet coverage (Sepolia, Base Sepolia, Unichain Sepolia) is useful for agents that pay on testnets, but which testnets and tokens have liquidity is not obvious from the docs. We return Uniswap's own error text to the buyer and do not charge them.
- Error bodies use `errorCode` and `detail`; documenting the full list (and which are retryable) would let agents decide between "fix your input" and "try later" without guessing from status codes.

## check_approval, permit and swap

Notes from building `/swap-plan` and `/swap-tx`, which return unsigned approval, permit and swap data for the agent's own wallet.

- `check_approval` returns two separate nullable transactions: `approval` and `cancel`. That `cancel` means "reset the allowance before approving again" is only explained in the endpoint description, not next to the field. We send both, reset first.
- A native-ETH input needs no approval. We skip `check_approval` for it, but the docs don't say whether calling it with the zero address is valid or an error.
- `permitData` is at the top level of the `/quote` response, next to `quote`, not inside it. It can be null even on a CLASSIC quote. We only found out from the response schema that its presence decides whether `/swap` needs a signature.
- `/swap` takes `signature` and `permitData` together, or neither. The docs list both as optional and never say they come as a pair, or what happens if only one is sent.
- `/swap` must use the same `x-universal-router-version` as the `/quote` it builds on ("MUST be consistent"). We pin `2.1.2` on every call. A version mismatch should get a clear error.
- `/swap` takes the whole quote object back, so the agent has to keep it between the permit signature and `/swap-tx`. That body is several KB. We now keep it on our server and hand the agent a short-lived `quoteId`; an upstream handle would make that unnecessary.
- How long a quote and its calldata stay valid is not stated. The permit's `sigDeadline` is about 30 minutes, but the route and minimum output go stale in seconds, so our plans expire after 2 minutes.
- `GET /swappable_tokens` sounds like "tokens you can swap", but it lists *bridge* destinations for one token and needs `tokenIn`. For a per-chain token list we use `GET /tokens`, where `chainId` is ignored with the default sort.

## How we keep the key safe

- `UNISWAP_API_KEY` is read only by the quote-agent container (an explicit `environment:` list in `docker-compose.yml`). The market, the MCP server, the report agent and the frontend never see it.
- Missing key: every route answers 503 and the x402 payment does not settle, so nobody is charged for a quote we cannot fetch.
- The key is never logged; failure logs carry the error message only.
