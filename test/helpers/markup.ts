// Checks a message the way Telegram's HTML parse mode reads it, plus our own rules for texts.
// Returns the problems found; an empty list means the message is fine.

/** The tags Telegram accepts that we use. */
const TAGS = new Set(["b", "i", "a", "code", "blockquote"]);

export function markupProblems(
  html: string,
  {
    limit = 4096,
    bareUrls = false,
  }: { limit?: number; bareUrls?: boolean } = {},
): string[] {
  const problems: string[] = [];
  const open: string[] = [];
  for (const m of html.matchAll(/<(\/?)([a-zA-Z]+)([^>]*)>/g)) {
    const [, close, tag, attrs] = m as unknown as [
      string,
      string,
      string,
      string,
    ];
    if (!TAGS.has(tag)) problems.push(`tag <${tag}> Telegram does not know`);
    if (close) {
      if (open.pop() !== tag) problems.push(`</${tag}> closes the wrong tag`);
    } else {
      open.push(tag);
      if (tag === "a" && !/^ href="https?:\/\/[^"<>]+"$/.test(attrs))
        problems.push(`link without a web address: <a${attrs}>`);
      if (tag !== "a" && attrs.trim())
        problems.push(`<${tag}> with attributes`);
    }
  }
  if (open.length > 0) problems.push(`not closed: ${open.join(", ")}`);
  if (/&(?!(amp|lt|gt|quot);)/.test(html))
    problems.push("& not written as &amp;");
  if (/<(?![a-zA-Z/])/.test(html)) problems.push("< not written as &lt;");

  const visible = html
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
  if (visible.length > limit)
    problems.push(`${visible.length} characters, over ${limit}`);
  if (!bareUrls && /https?:\/\//.test(visible))
    problems.push("a bare web address: links should be words");
  for (const word of ["undefined", "null", "NaN", "[object"])
    if (visible.includes(word)) problems.push(`shows "${word}"`);
  if (/\n\n\n/.test(visible)) problems.push("two empty lines in a row");
  if (visible !== visible.trim()) problems.push("starts or ends with a space");
  if (/&(amp|lt|gt|quot);/.test(visible))
    problems.push("escaped twice: an entity shows as text");
  return problems;
}
