<script lang="ts">
  import { onMount } from 'svelte';
  import PublicPage from '#lib/ui/PublicPage.svelte';
  import releases from '../../../../../lib/releases.json';
  import { legacyUpdates } from '../../../../../lib/legacy-updates.ts';

  const RECENT = 4;
  const updates = [...releases, ...legacyUpdates];
  let older: HTMLDetailsElement;
  // Not every browser opens a closed section for a link that points into it.
  onMount(() => {
    const linked = document.getElementById(location.hash.slice(1));
    if (!linked || !older.contains(linked) || older.open) return;
    older.open = true;
    linked.scrollIntoView();
  });
</script>

<PublicPage title="Patch notes" eyebrow="AFTERPARTY / CHANGELOG">
  <p>
    New features, fixes and the little things that make your next evening better.
    <a href="https://github.com/lukasvri/Afterparty-MusicBot/releases">Release archive ↗</a>
  </p>
  <div class="timeline">
    {#snippet entries(list: typeof updates)}
      {#each list as update (update.version)}
        <article id={`v${update.version}`}>
          <div class="stamp">
            <span>v{update.version}</span>
            <time
              datetime={update.version.includes('.')
                ? update.date
                : update.date.startsWith('14')
                  ? '2026-10-14'
                  : '2026-10-13'}
            >
              {update.date}
            </time>
            {#if update === updates[0]}<small>LATEST RECORDED BUILD</small>{/if}
          </div>
          <div>
            <h2>{update.title}</h2>
            <ul>
              {#each update.items as item}<li>{item}</li>{/each}
            </ul>
          </div>
        </article>
      {/each}
    {/snippet}
    {@render entries(updates.slice(0, RECENT))}
    <details class="older" bind:this={older}>
      <summary>Show {updates.length - RECENT} older updates</summary>
      {@render entries(updates.slice(RECENT))}
    </details>
  </div>
</PublicPage>

<style>
  .timeline {
    margin-top: 44px;
  }
  .older {
    border-top: 1px solid var(--line);
  }
  .older summary {
    cursor: pointer;
    padding: 20px 0;
    color: var(--text);
    font-weight: 650;
  }
  article {
    display: grid;
    grid-template-columns: 150px minmax(0, 1fr);
    gap: 24px;
    border-top: 1px solid var(--line);
    padding: 32px 0;
  }
  .stamp {
    min-width: 0;
    overflow-wrap: anywhere;
    display: flex;
    align-items: flex-start;
    flex-direction: column;
    gap: 8px;
  }
  .stamp > span {
    color: #ff6072;
    font-weight: 700;
    font-size: 14px;
  }
  time {
    font-size: 14px;
    color: var(--muted);
  }
  small {
    color: var(--muted);
    font-size: 11px;
    letter-spacing: 1px;
  }
  h2 {
    margin: 0 0 16px !important;
  }
  ul {
    padding-left: 18px;
    margin: 0;
  }
  li {
    padding-left: 4px;
  }
  li::marker {
    color: #ff263e;
  }
  @media (max-width: 600px) {
    article {
      grid-template-columns: minmax(0, 1fr);
      gap: 16px;
    }
    .stamp {
      flex-direction: row;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px 14px;
    }
  }
</style>
