<script lang="ts">
  import type { Snippet } from 'svelte';
  /** One subject on the tab beside the music: a name, and rows that belong together. */
  let { title, note, children }: { title: string; note?: string | undefined; children: Snippet } =
    $props();
  const id = $props.id();
</script>

<section class="setting-group" aria-labelledby={id}>
  <h2 {id}>{title}</h2>
  <div class="rows">{@render children()}</div>
  {#if note}<p class="note">{note}</p>{/if}
</section>

<style>
  .setting-group {
    min-width: 0;
  }
  h2 {
    margin: 0 0 10px;
    font-size: 15px;
    font-weight: 650;
    letter-spacing: -0.01em;
    line-height: 1.4;
  }
  .rows {
    border: 1px solid var(--line);
    border-radius: var(--radius);
    background: var(--surface);
  }
  .rows > :global(*) {
    padding: 14px 16px;
  }
  .rows > :global(* + *) {
    border-top: 1px solid var(--line);
  }
  .rows :global(p),
  .note {
    margin: 0;
    color: var(--muted);
    font-size: 13px;
    line-height: 1.55;
  }
  .note {
    margin-top: 10px;
  }
  .rows :global(.field) {
    display: grid;
    gap: 8px;
    font-size: 14px;
    font-weight: 600;
    line-height: 1.45;
  }
  .rows :global(:is(input:not([type='checkbox']), select)) {
    width: 100%;
    min-width: 0;
    font-size: 15px;
    font-weight: 400;
  }
  .rows :global(input[type='range']) {
    min-height: 32px;
  }
  .rows :global(.buttons) {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
  }
  .rows :global(.buttons .button) {
    flex: 1 1 auto;
    min-height: 44px;
    padding: 9px 14px;
    font-size: 14px;
  }
</style>
