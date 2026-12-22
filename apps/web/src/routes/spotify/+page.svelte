<script lang="ts">
  import { onMount } from 'svelte';
  import { SPOTIFY_CHANNEL } from '#lib/library/spotify-connect.ts';
  let message = $state('Finishing the Spotify sign-in…');
  onMount(() => {
    const answer = new URLSearchParams(location.search);
    // The code works once and only together with a secret that the other tab holds.
    history.replaceState(null, '', location.pathname);
    const state = answer.get('state'),
      code = answer.get('code');
    if (!state) {
      message = 'Open this from "Connect Spotify" in Afterparty.';
      return;
    }
    const channel = new BroadcastChannel(SPOTIFY_CHANNEL);
    channel.postMessage({ state, code });
    channel.close();
    message = 'You can close this window and go back to Afterparty.';
    window.close();
  });
</script>

<svelte:head>
  <title>Spotify · Afterparty</title>
  <meta name="robots" content="noindex" />
</svelte:head>
<main><p role="status">{message}</p></main>

<style>
  main {
    display: grid;
    min-height: 60vh;
    place-items: center;
    padding: 24px;
    text-align: center;
  }
</style>
