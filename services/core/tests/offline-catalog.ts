// Loaded before every Core test file. Radio's related-song catalog is always on
// in production, so a test that does not inject its own catalog would otherwise
// reach the live Deezer API. Answer those requests with an empty catalog.
const live = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.origin === 'https://api.deezer.com' && /^\/(?:search|artist\/)/.test(url.pathname))
    return Response.json({ data: [] });
  // The other open catalogs are away as well. A test that needs them brings its own answers.
  if (
    [
      'https://labs.api.listenbrainz.org',
      'https://api.listenbrainz.org',
      'https://musicbrainz.org',
      'https://itunes.apple.com',
      'https://api.audius.co',
    ].includes(url.origin)
  )
    return new Response(null, { status: 503 });
  // Searches then use the injected or synthetic sources below the public result page.
  if (url.origin === 'https://www.youtube.com' && url.pathname === '/results')
    return new Response(null, { status: 503 });
  return live(input, init);
};
// The same goes for yt-dlp. A test that does not inject its own source must fail at once,
// not ask YouTube and wait for an answer that depends on the machine and the day.
process.env.YTDLP_PATH = '/tests-have-no-extractor';
