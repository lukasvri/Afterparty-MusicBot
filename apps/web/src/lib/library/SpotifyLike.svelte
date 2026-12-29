<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';
  import type { Video } from '../../../../../lib/types.ts';
  import type { SpotifySong } from './spotify-connect.ts';
  import { message, spotify } from './spotify-session.svelte.ts';
  let { video }: { video: Video } = $props();
  type Found = { song: SpotifySong; liked: boolean };
  let found = $state.raw<(Found & { video: string; visit: number }) | null>(null);
  let working = $state(false);
  let text = $state('');
  const current = $derived(
    found?.video === video.id && found.visit === spotify.visit ? found : null,
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  async function press() {
    if (working) return;
    working = true;
    const { id } = video,
      { visit } = spotify;
    // It names the song, so it also stays when the next one has started meanwhile.
    const tell = (words: string) => {
      text = words;
      clearTimeout(timer);
      timer = setTimeout(() => (text = ''), 6000);
    };
    try {
      const first = !current;
      const match = current ?? (await spotify.find(video));
      if (!match?.song.id) return tell('This one was not found on Spotify.');
      // The first press finds out how it is. One that is liked already must not be taken out.
      const already = first && match.liked;
      const liked = already || !match.liked;
      if (!already) await spotify.like(match.song.id, liked);
      found = { song: match.song, liked, video: id, visit };
      // The name on Spotify, so a wrong match is seen at once.
      tell(
        `${already ? 'Already in' : liked ? 'Added to' : 'Removed from'} Liked Songs: ` +
          `${match.song.title}, ${match.song.artist}`,
      );
    } catch (failure) {
      tell(message(failure));
    } finally {
      working = false;
    }
  }
  $effect(() => () => clearTimeout(timer));
</script>

{#if spotify.connected && !video.live}
  <button
    class={['icon-button', { liked: current?.liked }]}
    aria-label={current?.liked
      ? 'Remove from Liked Songs on Spotify'
      : 'Add to Liked Songs on Spotify'}
    title={current?.liked ? 'Remove from Liked Songs on Spotify' : 'Add to Liked Songs on Spotify'}
    aria-busy={working}
    onclick={press}
  >
    <Icon name={current?.liked ? 'check' : 'add'} />
  </button>
  <p role="status" class={{ empty: !text }}>{text}</p>
{/if}

<style>
  .liked {
    color: var(--red);
  }
  /* Under the buttons, because nothing in the room stands in front of the video. */
  p {
    position: absolute;
    z-index: 3;
    right: 0;
    top: calc(100% + 6px);
    width: max-content;
    max-width: min(320px, 80vw);
    margin: 0;
    padding: 10px 14px;
    border-radius: var(--control-radius);
    background: var(--solid);
    color: var(--text);
    font-size: 13px;
    line-height: 1.45;
    pointer-events: none;
  }
  p.empty {
    padding: 0;
  }
  /* A phone on its side has no room under the buttons, so it stands beside them, on the title. */
  @media (max-width: 960px) and (max-height: 500px) {
    p {
      top: 50%;
      right: calc(100% + 6px);
      max-width: min(270px, 34vw);
      padding: 4px 10px;
      transform: translateY(-50%);
    }
  }
</style>
