# Guess the Year in the browser

[Documentation](README.md) · [Architecture](ARCHITECTURE.md) · [Guess the Song in Discord](GUESS_IN_DISCORD.md)

The songs play on the **Games** page, without Discord. One person presses **Host a game** and shares the link or the room code. Nobody needs an account.

## A round

1. The same song starts on everybody's page, past its intro. The page shows the title, because the YouTube player does.
2. Everybody locks in the year the song first came out. The right year gives 1000 points, and each year away costs 100. How fast somebody answers does not matter, because an advertisement can delay the song for some.
3. The round ends when everybody who is still there has answered, when the time is up, or when most people vote to skip. Until then the server gives no page the right year, anybody's answer or any points.

A group in one room can choose **We listen on another screen** on the phones and keep the sound on one device. A screen that only plays the songs counts as a player who does not answer: after two rounds nobody waits for it, and the host can press **Reveal answer** before that.

## The video

The page uses YouTube's official player and follows its [required minimum functionality](https://developers.google.com/youtube/terms/required-minimum-functionality): the player is always visible, at least 200 pixels high, never covered, and starts by itself only while at least half of it is in sight. Afterparty downloads, separates and hides nothing. That is also why the question is the year and not the title. A video whose title names a year is left out.

## Where the songs come from

The songs are those of the game in Discord, in `services/core/src/voice-quiz-songs.json`. The last number is the year. A song has one only when two of three sources agreed: a first draft of the list, Wikidata and the release date in Apple's catalog. Songs without a year are only used in Discord. To add a year, check it against two sources, and use the year this recording first came out, not the year of a reissue.

`services/core/src/guess-year.ts` finds the YouTube uploads with the same matching as Spotify links. It starts while the host is in the lobby, with enough songs for the game and five more, three at a time. All rooms share what is found for six hours, also that a song has no video, so many games cannot make it search more. When YouTube does not answer it waits a minute. The host sees how many songs are found, and can start when there are enough. A found match is remembered for a week.

## Checks

`services/core/tests/guess-year.test.ts` covers scoring, secrecy, closed pages and the search. `apps/web/tests/year-game.browser.ts` plays rounds in two browsers against the same Core code, with a synthetic player in place of YouTube's.
