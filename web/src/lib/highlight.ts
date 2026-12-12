// Find what to highlight in a cited source: the numbers, names and key words
// of the answer sentence(s) that carry that citation, e.g.
//   "Operating profit in Q3 2026 was NOK 142 million [2]."
//   → source 2 highlights: "operating", "profit", "Q3", "2026", "NOK", "142", "million"
// Word matching, not meaning: paraphrases match less, but numbers and names
// (what people actually check) nearly always match.

const STOP = new Set(
  ("about above after again against also among another because been before being below between both " +
    "cannot could does doing down during each either else even every from further have having here " +
    "into itself just less many more most much must neither only other over same should since some " +
    "such than that their them then there these they this those through under until upon very want " +
    "were what when where which while whom whose will with within without would your yours " +
    "according document documents source sources page pages states stated mentioned mentions listed " +
    "shows shown provided based following information").split(" "),
);

/** 【1】, 【1†L4-L6】 and [1, 2] → [1] / [1][2]. Same rule as the API (chat.ts), applied while streaming. */
export function normalizeCitations(text: string): string {
  return text
    .replace(/【\s*(\d+)\s*(?:†[^】]*)?】/g, "[$1]")
    .replace(/\[(\d+(?:\s*,\s*\d+)+)\]/g, (_m, list: string) => list.split(",").map((n) => `[${n.trim()}]`).join(""));
}

/** The answer sentences that cite source n, with markdown and citation markers removed. */
export function claimFor(answer: string, n: number): string {
  const text = normalizeCitations(answer);
  const marker = new RegExp(`\\[${n}\\]`);
  return text
    .split(/\n+|(?<=[.!?])\s+/)
    .filter((s) => marker.test(s))
    .join(" ")
    .replace(/\[\d+\]/g, " ")
    .replace(/[*_`#|>]/g, " ");
}

/** Numbers, codes like "Q3" / "HF-1037", acronyms and meaningful words from the claim. */
export function termsFrom(claim: string): string[] {
  // models often write "HF‑1037" with a Unicode hyphen; the document has a plain "-"
  claim = claim.replace(/[‐-―−]/g, "-");
  const tokens = claim.match(/[\p{L}\p{N}](?:[\p{L}\p{N}.,'’/-]*[\p{L}\p{N}])?/gu) ?? [];
  const terms = new Set<string>();
  for (const t of tokens) {
    const digits = (t.match(/\d/g) ?? []).length;
    const hasLetter = /\p{L}/u.test(t);
    if (digits > 0) {
      if (digits >= 2 || hasLetter) terms.add(t); // skip lone digits like "6": they'd match everywhere
    } else if (/^\p{Lu}{2,}$/u.test(t)) {
      terms.add(t); // acronyms: NOK, CEO, LTI
    } else if (t.length >= 4 && !STOP.has(t.toLowerCase())) {
      terms.add(t.toLowerCase().replace(/(?:'s|’s)$/, ""));
    }
  }
  return [...terms];
}

// escape for RegExp; any dash in a term matches any dash in the source
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/-/g, "[-\\u2010-\\u2015\\u2212]");

/** One case-insensitive pattern for all terms (longest first), or null when there is nothing to mark. */
export function highlightPattern(terms: string[]): RegExp | null {
  const parts = [...terms]
    .sort((a, b) => b.length - a.length)
    .map((t) => {
      if (/\d/.test(t)) {
        // numbers: "4,820" also matches "4820" and "4 820"
        const bare = t.replace(/,/g, "");
        return [...bare].map((ch, i) => esc(ch) + (/\d/.test(ch) && /\d/.test(bare[i + 1] ?? "") ? "[,\\s]?" : "")).join("");
      }
      // words: also match simple plurals ("profit" ↔ "profits")
      const stem = t.length > 4 ? t.replace(/(?:es|s)$/i, "") : t;
      return `${esc(stem)}(?:s|es)?`;
    });
  if (!parts.length) return null;
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${parts.join("|")})(?![\\p{L}\\p{N}])`, "giu");
}

/** Split text into plain and highlighted pieces. */
export function splitByPattern(text: string, re: RegExp | null): { text: string; hit: boolean }[] {
  if (!re) return [{ text, hit: false }];
  const out: { text: string; hit: boolean }[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), hit: false });
    out.push({ text: m[0], hit: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), hit: false });
  return out;
}

const escHtml = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Same as splitByPattern, as safe HTML (for the PDF text layer). */
export function highlightHtml(text: string, re: RegExp | null): string {
  return splitByPattern(text, re)
    .map((p) => (p.hit ? `<mark>${escHtml(p.text)}</mark>` : escHtml(p.text)))
    .join("");
}
