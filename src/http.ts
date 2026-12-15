type Fetch = typeof fetch;

/**
 * GETs JSON with a timeout. Returns null on 404 and throws on any other failure,
 * so callers never mistake an outage for "nothing there".
 */
export async function getJson<T>(
  url: string,
  fetchFn: Fetch,
  timeoutMs: number,
  what: string,
): Promise<T | null> {
  let response: Response;
  try {
    response = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    if (err instanceof DOMException && err.name === "TimeoutError") {
      throw new Error(`${what} timed out after ${timeoutMs} ms`, {
        cause: err,
      });
    }
    throw err;
  }
  if (response.status === 404) return null;
  if (!response.ok)
    throw new Error(`${what} failed with HTTP ${response.status}`);
  return (await response.json()) as T;
}
