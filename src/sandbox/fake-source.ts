// A source's HTTP answer, replaced: the scenario says what EA, Met Office or a network
// operator "sent", and everything after (parsing, database, matching, quiet hours, text,
// map, sending) is the real code. Any other address goes to the real internet: flood
// area outlines, river gauges, map tiles, roads and postcodes.io stay live.

type Fetch = typeof fetch;

export interface FakeSource {
  fetch: Fetch;
  /** The replaced addresses that were asked for: a scenario checks its fake was used. */
  used: Set<string>;
}

/** answers: address (without the query string) → body, or a whole Response. */
export function fakeSource(
  answers: Record<string, string | (() => Response)>,
  real: Fetch = fetch,
): FakeSource {
  const used = new Set<string>();
  const fetchFn = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const url = new URL(
      typeof input === "string" || input instanceof URL ? input : input.url,
    );
    const key = `${url.origin}${url.pathname}`;
    const answer = answers[key];
    if (answer === undefined) return real(input, init);
    used.add(key);
    return typeof answer === "string" ? new Response(answer) : answer();
  }) as Fetch;
  return { fetch: fetchFn, used };
}
