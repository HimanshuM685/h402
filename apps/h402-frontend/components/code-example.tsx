import { CopyButton } from "./copy-button";

export function CodeExample({ name, code, wrap = false }: { name: string; code: string; wrap?: boolean }) {
  return (
    <div className="docs-code">
      <div className="docs-code-head">
        <span>{name}</span>
        <CopyButton value={code} label={`Copy ${name}`} />
      </div>
      <pre className={wrap ? "docs-code-wrap" : undefined} tabIndex={0}><code>{code}</code></pre>
    </div>
  );
}
