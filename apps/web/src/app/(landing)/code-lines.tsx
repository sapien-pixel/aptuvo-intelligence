const TOKEN = /("[^"]*")|\b(import|from|const|await)\b/g;

/** A line's keywords and strings wrapped for colour; comment lines are one muted span. */
function tokens(line: string) {
  return line.split(TOKEN).map((part, i) => {
    if (!part) return null;
    // split() with two groups cycles: plain text, string, keyword.
    if (i % 3 === 1) return <span key={i} className="s">{part}</span>;
    if (i % 3 === 2) return <span key={i} className="k">{part}</span>;
    return part;
  });
}

export function CodeLines({ code }: { code: string }) {
  return code.split("\n").map((line, i) => (
    <span key={i} className={line.startsWith("//") ? "ln c" : "ln"} style={{ transitionDelay: `${(i * 0.12).toFixed(2)}s` }}>
      {line === "" ? "\u00a0" : line.startsWith("//") ? line : tokens(line)}
    </span>
  ));
}
