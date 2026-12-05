import type { Activity } from "../lib/activity";
import { ArrowLink } from "./ui";

const time = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const usd = (n: number) => `${n.toFixed(2)} USDC`;

export function LiveActivity({ activity }: { activity: Activity | null }) {
  return (
    <section className="live-activity" aria-labelledby="activity-heading">
      <div className="live-activity-head">
        <h2 id="activity-heading">Live activity</h2>
        <ArrowLink href="https://hedera.007575.xyz/logs" external>Facilitator log</ArrowLink>
      </div>
      {!activity ? <p className="catalog-source-note">Settlement log temporarily unavailable.</p> : <>
        <dl className="activity-totals">
          <div><dt>Settlements</dt><dd>{activity.count}</dd></div>
          <div><dt>Revenue (outside)</dt><dd>{usd(activity.revenueOutsideUsd)}</dd></div>
          <div><dt>Revenue (ours)</dt><dd>{usd(activity.revenueOursUsd)}</dd></div>
        </dl>
        <p className="activity-note">Last {activity.count} settlements on Hedera testnet. “Ours” are payments from h402’s own accounts (test buyer, report agent); they are not counted as outside revenue. Times in IST.</p>
        {activity.settlements.length > 0 && <div className="activity-table" role="table" aria-label="Recent settlements">
          <div role="row" className="activity-row activity-row-head">
            <span role="columnheader">Time</span><span role="columnheader">Endpoint</span><span role="columnheader">Payer</span><span role="columnheader">Amount</span><span role="columnheader">Transaction</span>
          </div>
          {activity.settlements.map(s => (
            <div role="row" className="activity-row" key={s.txUrl}>
              <span role="cell">{time.format(new Date(s.at))}</span>
              <span role="cell"><code>{s.endpoint}</code></span>
              <span role="cell"><code>{s.payer}</code> <span className={`activity-tag activity-${s.label}`}>{s.label}</span></span>
              <span role="cell">{usd(s.amountUsd)}</span>
              <span role="cell"><a href={s.txUrl} target="_blank" rel="noreferrer">HashScan</a></span>
            </div>
          ))}
        </div>}
      </>}
    </section>
  );
}
