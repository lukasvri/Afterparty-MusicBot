<script lang="ts">
  import type { Snippet } from 'svelte';
  let {
    title,
    description,
    eyebrow,
    note,
    actions,
    id,
    compact = false,
  }: {
    title: string;
    description?: string;
    eyebrow?: string;
    /** A line under the title that changes while the page is open. */
    note?: Snippet;
    actions?: Snippet;
    id?: string;
    compact?: boolean;
  } = $props();
</script>

<header class={['page-toolbar', { compact, noted: note }]}>
  <div class="page-heading">
    {#if eyebrow}<p class="page-eyebrow">{eyebrow}</p>{/if}
    <h1 {id}>{title}</h1>
    {#if description && !compact}<p class="page-description">{description}</p>{/if}
    {#if note && !compact}<p class="page-note">{@render note()}</p>{/if}
  </div>
  {#if actions}<div class="page-actions" role="group" aria-label="Page actions">
      {@render actions()}
    </div>{/if}
</header>

<style>
  .page-toolbar {
    width: 100%;
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 24px;
    margin-bottom: 28px;
  }
  .page-heading {
    min-width: 0;
  }
  h1 {
    margin: 0;
    color: var(--text);
    font-size: var(--page-title);
    line-height: 1.15;
    letter-spacing: -0.045em;
    font-weight: 750;
    overflow-wrap: anywhere;
  }
  .page-eyebrow {
    margin: 0 0 8px;
    color: var(--red);
    font-size: 11px;
    letter-spacing: 1.5px;
    font-weight: 700;
  }
  .page-description {
    margin: 10px 0 0;
    max-width: 65ch;
    color: var(--muted);
    font-size: clamp(14px, 0.65vw, 18px);
    line-height: 1.65;
  }
  .page-actions {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    justify-content: flex-end;
    gap: 10px;
    flex-shrink: 0;
    max-width: 60%;
  }
  .page-actions :global(.button) {
    min-height: var(--control-height);
    border-radius: var(--control-radius);
    font-size: var(--control-font);
    line-height: 1.4;
  }
  .compact {
    margin-bottom: 0;
  }
  .compact .page-eyebrow {
    display: none;
  }
  @media (max-width: 900px) {
    .page-toolbar {
      flex-direction: column;
      align-items: stretch;
      gap: 18px;
    }
    .page-actions {
      justify-content: flex-start;
      max-width: none;
    }
  }
  @media (max-width: 650px) {
    .page-actions,
    .page-actions :global(.room-actions) {
      width: 100%;
      gap: 8px;
    }
    .page-actions :global(.button) {
      flex: 1 1 auto;
      padding-inline: 12px;
    }
    /* On a phone the view modes are icons, so the player starts higher up. */
    .page-actions :global(.phone-icon) {
      flex: 0 0 48px;
      padding-inline: 0;
    }
    .page-actions :global(.phone-hidden) {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
    }
  }
</style>
