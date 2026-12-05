import { CodeExample } from "./code-example";

const quote = `curl -i -X POST https://report.h402.007575.xyz/report \\
  -H 'Content-Type: application/json' \\
  -d '{"topic":"How does x402 settle on Hedera?"}'`;

const buy = `git clone https://github.com/HimanshuM685/h402 && cd h402 && pnpm install
HEDERA_ID=0.0.xxxx HEDERA_KEY=<ecdsa hex> pnpm buyer:example`;

// Outside-buyer path with no wallet app: a portal account, faucet USDC and one script.
export function QuickStart({ id = "try" }: { id?: string }) {
  return (
    <section className="quick-start" id={id} aria-labelledby={`${id}-heading`}>
      <h2 id={`${id}-heading`}>Try it in 60 seconds</h2>
      <ol>
        <li>Ask for a quote. The endpoint answers <code>402 Payment Required</code> with the price in its <code>PAYMENT-REQUIRED</code> header.
          <CodeExample name="Quote" code={quote} wrap />
        </li>
        <li>Create a free testnet account at <a href="https://portal.hedera.com">portal.hedera.com</a> and copy its account ID and ECDSA private key.</li>
        <li>Run the script below once. It associates the account with testnet USDC (<code>0.0.429274</code>) and stops, because the balance is still empty.
          <CodeExample name="Paid call" code={buy} wrap />
        </li>
        <li>Send the account testnet USDC from <a href="https://faucet.circle.com">faucet.circle.com</a>, choosing Hedera Testnet. Run the script again: it pays $0.10 for a cited report from the report agent and prints the report, its citations, the job’s books and the HashScan link of the settlement.</li>
      </ol>
    </section>
  );
}
