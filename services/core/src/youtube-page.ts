const MAX_PAGE_BYTES = 4 * 1024 * 1024;

/** YouTube answered with something other than the page, such as a request to slow down. */
export class YouTubePageRefused extends Error {}

/** Reads one public page as text, within a size limit. Nothing on the page is run. */
export async function readYouTubePage(
  request: typeof fetch,
  path: string,
  signal: AbortSignal,
  redirect: RequestRedirect = 'error',
): Promise<string> {
  const response = await request('https://www.youtube.com' + path, {
    signal,
    redirect,
    headers: { 'Accept-Language': 'en' },
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new YouTubePageRefused('YouTube did not return the page.');
  }
  const reader = response.body.getReader(),
    decoder = new TextDecoder();
  let bytes = 0,
    html = '';
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > MAX_PAGE_BYTES) throw new Error('The YouTube page is too large.');
      signal.throwIfAborted();
      html += decoder.decode(chunk.value, { stream: true });
    }
    return html + decoder.decode();
  } finally {
    await reader.cancel().catch(() => {});
  }
}
