// Loaded before every Core test file. Radio's related-song catalog is always on
// in production, so a test that does not inject its own catalog would otherwise
// reach the live Deezer API. Answer those requests with an empty catalog.
const live = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin === 'https://api.deezer.com' && /^\/(?:search|artist\/)/.test(url.pathname))
    return Response.json({ data: [] });
  return live(input, init);
};
