<script lang="ts">
  let {
    label,
    hint,
    checked,
    disabled = false,
    onChange,
  }: {
    label: string;
    hint?: string;
    checked: boolean;
    disabled?: boolean;
    /** Answers false when it was not saved. */
    onChange: (checked: boolean) => Promise<boolean> | undefined;
  } = $props();
  const id = $props.id();
</script>

<label class="setting-toggle">
  <span>
    <span id={`${id}-label`}>{label}</span>
    {#if hint}<small id={`${id}-hint`}>{hint}</small>{/if}
  </span>
  <input
    type="checkbox"
    role="switch"
    aria-labelledby={`${id}-label`}
    aria-describedby={hint ? `${id}-hint` : undefined}
    {checked}
    {disabled}
    onchange={async (event) => {
      const input = event.currentTarget;
      if ((await onChange(input.checked)) === false) input.checked = checked;
    }}
  />
</label>

<style>
  .setting-toggle {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    min-height: 52px;
    cursor: pointer;
    font-size: 14px;
    font-weight: 600;
    line-height: 1.45;
  }
  small {
    display: block;
    margin-top: 2px;
    color: var(--muted);
    font-size: 13px;
    font-weight: 400;
  }
  input[type='checkbox'][type='checkbox'][type='checkbox'] {
    display: block;
    position: relative;
    width: 46px;
    height: 28px;
    border: 0;
    border-radius: 99px;
    background: #ffffff3d;
    transition: background 140ms var(--ease);
  }
  input[type='checkbox'][type='checkbox'][type='checkbox']:checked {
    background: var(--red);
  }
  input[type='checkbox'][type='checkbox']::before {
    position: absolute;
    top: 3px;
    left: 3px;
    width: 22px;
    height: 22px;
    border-radius: 50%;
    background: var(--text);
    clip-path: none;
    transform: none;
    transition: transform 140ms var(--ease);
  }
  input[type='checkbox'][type='checkbox']:checked::before {
    background: var(--on-red);
    transform: translateX(18px);
  }
  @media (forced-colors: active) {
    input[type='checkbox'][type='checkbox'][type='checkbox'] {
      width: 24px;
      height: 24px;
    }
    input[type='checkbox'][type='checkbox']::before {
      display: none;
    }
  }
</style>
