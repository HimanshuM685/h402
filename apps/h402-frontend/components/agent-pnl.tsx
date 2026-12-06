import type { PublicAgentEarnings, PublicWalletEarnings } from "../lib/local-agents";

const amount = new Intl.NumberFormat("en-US", { maximumFractionDigits: 6 });
const dayLabel = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const date = (iso: string) => dayLabel.format(new Date(iso));
const money = (usd: number) => `${amount.format(usd)} USDC`;

export function PnlChart({ series }: { series: PublicWalletEarnings["series"] }) {
  const values = [0, ...series.map(point => point.pnlUsd)];
  const low = Math.min(...values), high = Math.max(...values);
  const top = high === low ? 1 : high;
  const y = (value: number) => 14 + (top - value) / (top - low) * 124;
  const points = values.map((value, i) => [4 + 632 * i / (values.length - 1), y(value)] as const);
  const path = points.map(([x, h], i) => i ? `H${x}V${h}` : `M${x} ${h}`).join(" ");
  return <>
    <figure className="agent-pnl-chart">
      <figcaption>Cumulative x402 P&amp;L</figcaption>
      <svg viewBox="0 0 640 152" preserveAspectRatio="none" role="img" aria-label="Seven-day cumulative x402 profit and loss, with a horizontal zero line">
        <line x1="4" x2="636" y1={y(0)} y2={y(0)} className="pnl-zero" />
        <path d={path} fill="none" className="pnl-line" vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="agent-pnl-axis"><span>{date(series[0].day)} UTC</span><span>Zero line</span><span>{date(series.at(-1)!.day)} UTC</span></div>
    </figure>
    <details className="agent-pnl-days">
      <summary>Cumulative totals by day</summary>
      <dl>{series.map(point => <div key={point.day}><dt>{date(point.day)} UTC</dt><dd>{money(point.pnlUsd)}</dd></div>)}</dl>
    </details>
  </>;
}

export function WalletEarnings({ wallet }: { wallet: PublicWalletEarnings }) {
  return <section className="agent-wallet-earnings">
    <h3>Payout wallet <a href={`https://hashscan.io/testnet/account/${wallet.account}`} rel="noreferrer"><code>{wallet.account}</code></a></h3>
    {wallet.partial ? <p className="agent-note">The facilitator returned an incomplete history. The latest receipts are shown below.</p> : <>
      <dl className="agent-pnl-summary">
        <div><dt>x402 P&amp;L</dt><dd data-positive={wallet.x402PnlUsd !== null && wallet.x402PnlUsd > 0}>{wallet.x402PnlUsd === null ? "—" : money(wallet.x402PnlUsd)}</dd></div>
        <div><dt>Sales · {wallet.sold} {wallet.sold === 1 ? "call" : "calls"}</dt><dd>{money(wallet.salesUsd)}</dd></div>
        <div><dt>x402 spend · {wallet.bought} {wallet.bought === 1 ? "call" : "calls"}</dt><dd>{money(wallet.supplierUsd)}</dd></div>
      </dl>
      {wallet.sold || wallet.bought ? <PnlChart series={wallet.series} /> : <p className="agent-note">No settled x402 activity in this period.</p>}
      {wallet.testSalesUsd > 0 && <p className="agent-note">Sales include {money(wallet.testSalesUsd)} from known project test accounts.</p>}
    </>}
    {wallet.rows.length > 0 && <details className="agent-pnl-days" open>
      <summary>Recent x402 settlements</summary>
      <ul className="catalog-list merchant-receipts">{wallet.rows.map(row => <li key={row.hashscanUrl}>
        <div>
          <strong>{row.kind === "sale" ? "+" : "−"}{money(row.amountUsd)}</strong>
          <span>{row.test ? "Test sale" : row.kind === "sale" ? "Sale" : "Supplier payment"}</span>
          <time dateTime={new Date(row.at).toISOString()}>{dayLabel.format(row.at)} UTC</time>
        </div>
        <a href={row.hashscanUrl} rel="noreferrer">View on HashScan</a>
      </li>)}</ul>
    </details>}
  </section>;
}

function ReportBooks({ books }: { books: NonNullable<PublicAgentEarnings["books"]> }) {
  return <section className="agent-wallet-earnings" aria-labelledby="agent-books-title">
    <h3 id="agent-books-title">Job books</h3>
    <p className="agent-note">What each paid report cost the agent to make: x402 data and quote calls plus model inference.</p>
    <dl className="agent-pnl-summary">
      <div><dt>Jobs</dt><dd>{books.jobs}</dd></div>
      <div><dt>Revenue</dt><dd>{money(books.revenueUsd)}</dd></div>
      <div><dt>Data</dt><dd>{money(books.costs.dataUsd)}</dd></div>
      <div><dt>Quote</dt><dd>{money(books.costs.quoteUsd)}</dd></div>
      <div><dt>Inference</dt><dd>{money(books.costs.inferenceUsd)}</dd></div>
      <div><dt>Margin</dt><dd data-positive={books.marginUsd > 0}>{money(books.marginUsd)}</dd></div>
    </dl>
    <details className="agent-pnl-days" open>
      <summary>Recent jobs</summary>
      <ul className="catalog-list merchant-receipts">{books.recent.map(job => <li key={job.jobId}>
        <div>
          <strong>{job.topic || job.jobId}</strong>
          <span>{money(job.revenueUsd)} in · {money(job.inputCostUsd)} data and quote · {money(job.inferenceUsd)} inference · {money(job.marginUsd)} margin</span>
          <time dateTime={job.createdAt}>{date(job.createdAt)} UTC</time>
        </div>
        {job.hashscanUrls.map((url, i) => <a key={url} href={url} rel="noreferrer">Input {i + 1} on HashScan</a>)}
      </li>)}</ul>
    </details>
  </section>;
}

/** Public P&L for an ENS agent's payout wallet. "unavailable" when the market or facilitator could not answer. */
export function AgentEarnings({ data }: { data: PublicAgentEarnings | "unavailable" }) {
  return <section className="merchant-profile-section" aria-labelledby="agent-earnings-title">
    <h2 id="agent-earnings-title">Agent earnings</h2>
    {data === "unavailable" ? <p className="empty-state">Earnings are temporarily unavailable.</p>
      : data.sold === 0 && data.bought === 0 && (data.books?.jobs ?? 0) === 0 ? <>
        <p className="empty-state">No paid jobs yet.</p>
        <p className="agent-note">Settled x402 sales and spend for this payout wallet will show up here. Wallet top-ups are excluded.</p>
      </> : <>
        <p className="agent-note">Settled sales minus x402 spend on the payout wallet. h402 facilitator · Hedera testnet USDC · {data.days} calendar days (UTC). Wallet top-ups are excluded.</p>
        <WalletEarnings wallet={data} />
        {data.books && data.books.jobs > 0 && <ReportBooks books={data.books} />}
      </>}
  </section>;
}
