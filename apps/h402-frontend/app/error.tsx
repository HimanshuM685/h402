"use client";
import { ArrowLink } from "../components/ui";

export default function Error({ reset }: { error: Error; reset: () => void }) {
  return (
    <main className="directory-main" id="main">
      <div className="empty-state" role="alert">
        <h1>Something went wrong loading this page</h1>
        <p>Usually a network hiccup. Try again, or come back in a minute.</p>
        <button className="button button-outline" type="button" onClick={reset}>Try again</button>{" "}
        <ArrowLink href="/">Home</ArrowLink>
      </div>
    </main>
  );
}
