<script lang="ts">
  import Icon from '#lib/ui/Icon.svelte';

  /** One year, chosen with a slider or the buttons, and locked once. */
  let {
    locked,
    disabled,
    busy,
    onlock,
  }: {
    locked: number | undefined;
    disabled: boolean;
    busy: boolean;
    onlock: (year: number) => void;
  } = $props();
  const FIRST = 1960,
    LAST = new Date().getFullYear();
  let year = $state(1995);
  let box = $state<HTMLDivElement>(),
    sent = false;
  $effect(() => {
    // The button that had the focus is gone.
    if (locked !== undefined && sent) box?.focus({ preventScroll: true });
  });
  const move = (by: number) => (year = Math.min(LAST, Math.max(FIRST, year + by)));
</script>

{#if locked !== undefined}
  <div class="locked" role="status" tabindex="-1" bind:this={box}>
    <strong>{locked}</strong>
    <p>Locked in. The answer comes when everybody is ready.</p>
  </div>
{:else}
  <form
    onsubmit={(event) => {
      event.preventDefault();
      if (disabled) return;
      sent = true;
      onlock(year);
    }}
  >
    <output for="year">{year}</output>
    <div class="dial">
      <button
        type="button"
        aria-label="One year earlier"
        disabled={disabled || year <= FIRST}
        onclick={() => move(-1)}
      >
        −
      </button><input
        id="year"
        type="range"
        aria-label="Year"
        min={FIRST}
        max={LAST}
        step="1"
        bind:value={year}
        {disabled}
      /><button
        type="button"
        aria-label="One year later"
        disabled={disabled || year >= LAST}
        onclick={() => move(1)}
      >
        +
      </button>
    </div>
    <div class="ends" aria-hidden="true"><span>{FIRST}</span><span>{LAST}</span></div>
    <button class="lock" {disabled}>
      {busy ? 'Locking in…' : `Lock in ${year}`}<Icon name="arrow" size={18} />
    </button>
  </form>
{/if}

<style>
  form {
    margin: 24px 0 10px;
  }
  output,
  .locked strong {
    display: block;
    font-size: clamp(56px, 5vw, 104px);
    font-weight: 700;
    line-height: 1;
    letter-spacing: -0.05em;
    font-variant-numeric: tabular-nums;
  }
  .dial {
    display: flex;
    align-items: center;
    gap: 12px;
    margin-top: 16px;
  }
  .dial button {
    width: 52px;
    height: 52px;
    flex-shrink: 0;
    border: 1px solid var(--line-strong);
    border-radius: var(--radius-small);
    background: var(--surface-raised);
    color: var(--text);
    font: inherit;
    font-size: var(--panel-title);
    cursor: pointer;
  }
  input {
    flex: 1;
    min-width: 0;
    min-height: 44px;
    margin: 0;
    accent-color: var(--red-slider);
  }
  .ends {
    display: flex;
    justify-content: space-between;
    padding: 0 64px;
    color: var(--muted);
    font-size: var(--small-size);
  }
  .lock {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 12px;
    width: 100%;
    min-height: 56px;
    margin-top: 20px;
    border: 0;
    border-radius: var(--radius-small);
    background: var(--red);
    color: var(--on-red);
    font: inherit;
    font-weight: 700;
    cursor: pointer;
  }
  button:disabled {
    opacity: 0.45;
    cursor: default;
  }
  button:focus-visible,
  input:focus-visible {
    outline: 2px solid #fff;
    outline-offset: 3px;
  }
  .locked {
    margin: 24px 0 10px;
  }
  .locked:focus {
    outline: none;
  }
  .locked strong {
    color: var(--red-bright);
  }
  .locked p {
    margin: 12px 0 0;
    color: var(--muted);
    line-height: 1.6;
  }
</style>
