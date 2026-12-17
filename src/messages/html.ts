// Every message is Telegram HTML (parse mode HTML). Text from anyone else (a feed, a person's
// label, an error) goes through esc(); our own fixed texts are written safe.
// Telegram knows only a few tags: <b>, <i>, <a href>, <code>, <blockquote>.

/** Makes text safe to put in a message: & < > become entities. */
export function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Bold, for a message's headline and the few words that matter most. */
export const b = (html: string) => `<b>${html}</b>`;

/** Italics, for the quiet footer (source, licence). */
export const i = (html: string) => `<i>${html}</i>`;

/** A link that reads as words, not a long address. */
export const link = (words: string, url: string) =>
  `<a href="${url.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}">${words}</a>`;

/** Lines shown as a quote: the official text, or what to do. */
export const quote = (lines: string[]) =>
  `<blockquote>${lines.join("\n")}</blockquote>`;

/** The plain text of a message, for channels without formatting and for logs. */
export function plainText(html: string): string {
  return html
    .replace(
      /<a href="([^"]*)">([^<]*)<\/a>/g,
      (_m, url: string, words: string) =>
        words === url
          ? words
          : `${words} (${url.replace(/&amp;/g, "&").replace(/&quot;/g, '"')})`,
    )
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}

/** The first line of a place: "Home · SW1A 1AA". */
export const place = (label: string, postcode: string) =>
  `${esc(label)} · ${esc(postcode)}`;
