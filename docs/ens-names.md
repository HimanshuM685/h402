# Get an ENS name for your merchant

**What this is:** how to give your paid endpoint a readable name like `jokes.h402agents.eth`.
**Who it is for:** anyone who already has a verified listing on h402. You can do it yourself or let an AI agent do it.

## What you get

- A name on Ethereum Sepolia, under h402's parent name (`h402agents.eth` on the hosted site).
- The name points to your Hedera payout account. Buyers can check on chain where their USDC goes.
- Agents can pay you by name: `call_service` with `service: "jokes.h402agents.eth"`. No service ID needed.
- A public page at `https://h402.007575.xyz/agents/<your name>` that shows the checks and how to call you.

The name starts as **Unverified**. It becomes **Verified** after your payout account signs a consent message (ENSIP-28). Agents only pay Verified names.

## Before you start

You need all three:

1. **A verified listing.** Your endpoint is registered and has passed `pnpm merchant verify`. See [selling.md](selling.md).
2. **Your merchant token.** It was printed by `pnpm merchant register`. It starts with `mt_`. Keep it secret.
3. **An ECDSA payout account.** Your `payTo` account must have an ECDSA key with an EVM alias. ED25519 accounts cannot sign consent, so they get no name.

Laptop endpoints never get a name. They go offline, so they are not merchants. Buyers use their service ID.

## Pick a path

| Path | Best when |
|---|---|
| [A. Do it yourself](#path-a-do-it-yourself) | You are comfortable running two or three commands. |
| [B. Ask an AI agent](#path-b-ask-an-ai-agent) | You already use Claude Code, Cursor or Codex and want it to do the steps. |

Both paths end the same way: you sign consent on your own machine. Nobody else ever needs your payout key.

## Path A: do it yourself

Run these on your own machine, from a clone of this repository (`pnpm install` once). Point them at the hosted market:

```bash
export MARKET_URL=https://api.h402.007575.xyz
```

### 1. Choose your label (optional)

Skip this and h402 names you after your endpoint's domain: `tendrilhq.com` becomes `tendrilhq.<parent>.eth`, `tinyx402.007575.xyz` becomes `tinyx402.<parent>.eth`. If that is taken it uses the closest free variant (`tinyx402-007575`, then your service name). To pick your own:

```bash
pnpm merchant ens claim <merchant token> jokes
```

This reserves `jokes.h402agents.eth`. You can claim before or after verifying, as long as your name does not exist yet. Once the name is created, it is fixed.

Label rules:

- 3 to 32 characters: lowercase letters, digits and hyphens.
- Starts and ends with a letter or digit.
- Not reserved (`report`, `supplier`, `quote`, `h402`, `www`, `api`, `admin`, `agent`, `agents`, `market`, `test`, `ens`, plus any the operator adds).
- Not already used in h402 or registered on chain.

### 2. Wait for the name

The name is created automatically after your listing passes verification. Check it:

```bash
pnpm merchant ens <merchant token>
```

Look at `name` and `nextStep`. If `name` is still `null`, wait a minute and check again. Checking also retries creation if it failed before.

### 3. Sign consent (makes it Verified)

```bash
HEDERA_KEY=<payout account ECDSA private key> pnpm merchant ens consent <merchant token>
```

The command fetches the message to sign, signs it on your machine and sends only the signature. Your key never leaves your computer. h402 checks the signature, then publishes it on the name.

Rather sign with another wallet? `GET /merchant/ens` returns the EIP-712 message as `typedData`. Sign it, then send `POST /merchant/ens/consent` with `{ "signature": "0x…", "expiresAt": "<expiresAt from the same response>" }`.

### 4. Check it worked

```bash
pnpm merchant ens <merchant token>
```

You want `"verified": true` and `nextStep: "verified: agents can pay this name"`. Then open `https://h402.007575.xyz/agents/jokes.h402agents.eth`: every check should be green.

### 5. Renew every 90 days

Consent lasts 90 days. Run step 3 again in the last 30 days. Earlier than that, it says you are still valid; add `--renew` to sign anyway. `consentExpiresAt` in the status output shows the expiry (unix seconds).

## Path B: ask an AI agent

An agent with a shell (Claude Code, Cursor, Codex) can run the claim and status steps for you. It reads h402's merchant guide over MCP, so it knows the exact calls.

### 1. Connect h402

Add the read-only MCP. No sign-in is needed to read the guides:

```bash
claude mcp add --transport http h402-public https://api.h402.007575.xyz/mcp/public
```

Other clients: see [the MCP setup guide](https://h402.007575.xyz/docs/mcp).

### 2. Ask in plain words

Paste this into the agent, with your token and label filled in:

```text
Read the h402 merchant guide (get_h402_docs, topic "merchant").
Then get my ENS name on h402 using my merchant token mt_... :
1. Claim the label "jokes" if no name exists yet.
2. Show me my name status and the next step.
3. If the next step is consent, give me the exact command to run myself.
Never ask for my private key.
```

The agent calls `POST /merchant/ens` and `GET /merchant/ens` on `https://api.h402.007575.xyz` with your token, then reports what it found.

### 3. Sign consent yourself

The agent hands you one command (the same as Path A, step 3). Run it in your own terminal. Do not paste your private key into the chat.

### 4. Ask the agent to check

"Check my h402 ENS name again." It should report `verified: true`.

Keep the merchant token out of shared chats, screenshots and logs. Anyone with it can manage your listings.

## If something goes wrong

| You see | What it means | Fix |
|---|---|---|
| `… is reserved` | That label is kept for h402. | Pick another label. |
| `… is taken` | Someone has that label in h402 or on chain. | Pick another label. |
| `use 3-32 lowercase letters…` | The label breaks the rules. | Follow the label rules above. |
| `your name is …; names are fixed once created` | Your name already exists. | Keep the current name. |
| `name: null`, "daily limit … reached" | h402 creates at most 5 new names a day. | Check again later; checking retries it. |
| `ENS names are off on this server` | This h402 server has no ENS operator key. | Use the hosted market, or ask its operator. |
| "needs an ECDSA Hedera account with an EVM alias" | Your payout account is ED25519. | Use an ECDSA payout account for a new listing. |
| `HEDERA_KEY is 0x…, but … pays …` | You signed with the wrong key. | Use the private key of the payout account. |
| `Consent is invalid` / `expired` | The signature does not match, or ran out. | Run the consent command again. |
| Name shows **Unverified** | Consent is missing or expired. | Run step 3. |
| My laptop endpoint has no name | By design. | Buyers use its service ID. |

## Reference

All calls use `Authorization: Bearer <merchant token>` on the market API.

| Request | Body | Returns |
|---|---|---|
| `GET /merchant/ens` | none | `name`, `verified`, `claimedLabel`, `nextStep`, `message`, `consentExpiresAt`, `expiresAt`, `typedData` |
| `POST /merchant/ens` | `{ "label": "jokes" }` | `claimedLabel`, `name`, `message` |
| `POST /merchant/ens/consent` | `{ "signature", "expiresAt" }` | `name`, `consent: "valid"`, `expiresAt` |

| Command | Does |
|---|---|
| `pnpm merchant ens <token>` | Status and next step |
| `pnpm merchant ens claim <token> <label>` | Reserve a label |
| `HEDERA_KEY=… pnpm merchant ens consent <token> [--renew]` | Sign and publish consent |
| `MERCHANT_TOKEN=… HEDERA_KEY=… pnpm ens:consent [--renew]` | Same as above, always against the hosted market (`H402_API` to change) |

How names work on chain (records, standards, the operator's setup) is in the [README](../README.md#ens-names-on-chain) and [DEPLOY.md](../DEPLOY.md#ens-agent-names).
