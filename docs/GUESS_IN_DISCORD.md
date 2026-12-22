# Guess the Song in Discord

[Documentation](README.md) · [Architecture](ARCHITECTURE.md) · [Guess the Year in the browser](GUESS_THE_YEAR.md) · [Browser game sources](GUESS_CATALOG_SOURCES.md)

`/guess start` starts a game in your voice channel. `/guess stop` or the **End game** button ends it.

| Option | Choices |
| --- | --- |
| `songs` | Dance and EDM (default), Pop and rock hits, Norwegian favourites, a mix of everything, or songs this server has played |
| `rounds` | 3 to 20, normally 10 |

## A round

1. The bot plays a song from somewhere after its intro. A card in the text channel shows four titles.
2. Everybody in the voice channel has 20 seconds and one answer. A right answer gives 1000 points at once and falls to 100 at the end. The round ends early when everybody has answered.
3. The card shows the right song, who had it and the scores for seven seconds. The next song is already loaded.

A song that cannot be found or gives no sound is replaced without counting as a round. A game nobody answers ends after three rounds.

## On the website

The **Games** page shows the same game. Sign in with Discord and join a voice channel on a server with the bot: Core sees which channel the signed-in person is in, so there is no server to choose and no code to share. The page can start and end a game, and its answers count exactly like the buttons. Only people in the bot's voice channel see the game, and the page gets the right answer when the round is over.

In this game the sound comes from the voice channel. For songs that play on the page itself, see [Guess the Year](GUESS_THE_YEAR.md). Guessing the title there is not possible, because the licences for song previews do not allow it: [Deezer](https://developers.deezer.com/termsofuse) forbids games with its recordings, [Apple](https://developer.apple.com/library/archive/documentation/AudioVideo/Conceptual/iTuneSearchAPI/index.html) allows previews only to promote its store, and a visible YouTube player shows the title.

The page keeps one request to `/api/quiz` waiting for the next change, up to ten seconds at a time, and Core notices within half a second when somebody joins a channel. Answers from others are sent together at most once a second. Waiting writes nothing to the website's database, a hidden page asks for nothing, and a page where nothing has happened for ten minutes asks about every 40 seconds. Core keeps the game and the clock. The final scores stay for ten minutes, only for people in that voice channel. A game started on the website puts its card in the music channel, or in the chat of the voice channel.

## What happens to the music

The music plays on until the first song is ready, and continues at the same place after the game. If it was paused, it stays paused, and a queue nobody had started stays idle. Songs added meanwhile wait in the queue. Pause, skip and seek are refused during a game, and `/stop` ends the game first and the music the next time. While the first song is still being found, the music is what people hear, so `/stop` ends both. Leaving the voice channel or the sleep timer ends both.

The song of a round is never put in the queue, the player message, the history or radio, and the website gets it only with the answer.

## Where the songs come from

`services/core/src/voice-quiz-songs.json` holds titles, artists and lengths, no audio and no video links. Core matches a song to a YouTube upload the way it matches a Spotify link and plays it the way `/play` does. Matches are remembered for a week. **Songs this server has played** uses the uploads from the history and needs no search, but at least eight different songs.

The game therefore stands exactly where the rest of the bot's YouTube playback stands. It grants no rights to the recordings, and the operator is responsible for how the bot is used. Guessing a title in a browser room would have to deliver separate audio files, so that still needs [approved recordings](GUESS_CATALOG_SOURCES.md).

## Checks

`services/core/tests/voice-quiz.test.ts` plays whole games through the real command and button handlers, with FFmpeg decoding a local file. It covers secrecy, scoring, replacement of broken songs, the return of the music, lost connections and the website's requests over HTTP. `apps/web/tests/voice-game.browser.ts` plays a game in two browsers against the same Core code. A real Discord channel is a separate check.
