import type { JobBook } from "../lib/books";

const usd = (n: number) => `${Number(n).toFixed(3)} USDC`;
const time = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

export function JobBooks({ books }: { books: JobBook[] | null }) {
  return (
    <section className="job-books" aria-labelledby="books-heading">
      <div className="live-activity-head">
        <h2 id="books-heading">Package agent books</h2>
      </div>
      {!books ? (
        <p className="catalog-source-note">Job ledger temporarily unavailable.</p>
      ) : books.length === 0 ? (
        <p className="catalog-source-note">No package jobs recorded yet.</p>
      ) : (
        <>
          <p className="activity-note">
            Per-job P&amp;L for the report package agent: buyer revenue minus tinyx402 input costs and inference. Times in IST.
          </p>
          <div className="activity-table books-table" role="table" aria-label="Package agent job books">
            <div role="row" className="activity-row activity-row-head books-row">
              <span role="columnheader">Time</span>
              <span role="columnheader">Job / topic</span>
              <span role="columnheader">Revenue</span>
              <span role="columnheader">Inputs</span>
              <span role="columnheader">Inference</span>
              <span role="columnheader">Margin</span>
              <span role="columnheader">Tx</span>
            </div>
            {books.map(b => (
              <div role="row" className="activity-row books-row" key={b.jobId}>
                <span role="cell">{b.createdAt ? time.format(new Date(b.createdAt)) : "—"}</span>
                <span role="cell">
                  <code title={b.jobId}>{b.topic?.slice(0, 48) || b.jobId.slice(0, 8)}</code>
                </span>
                <span role="cell">{usd(b.revenueUsd)}</span>
                <span role="cell">{usd(b.inputCostUsd)}</span>
                <span role="cell">{usd(b.inferenceUsd)}</span>
                <span role="cell">{usd(b.marginUsd)}</span>
                <span role="cell" className="books-tx">
                  {(b.inputs ?? []).filter(i => i.hashscanUrl).map(i => (
                    <a key={`${b.jobId}-${i.txId ?? i.endpoint}`} href={i.hashscanUrl!} target="_blank" rel="noreferrer">{i.step}</a>
                  ))}
                </span>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
