// Televisions keep the browser they were sold with. AbortSignal.any is missing before Chromium 116
// and Safari 17.4, AbortSignal.timeout before Chromium 103 and Safari 16, and throwIfAborted before
// Chromium 100. Browser code uses these instead, and a lint rule keeps it so.

function abort(controller: AbortController, reason: unknown) {
  // Chromium 94 does not keep the reason, and the callers read it to tell a timeout from a cancel.
  // Some of them read it while the abort runs, so it is there first.
  if (!("reason" in controller.signal)) Object.defineProperty(controller.signal, "reason", { value: reason });
  controller.abort(reason);
}

export function timeoutSignal(milliseconds: number): AbortSignal {
  if (typeof AbortSignal.timeout === "function") return AbortSignal.timeout(milliseconds);
  const controller = new AbortController();
  setTimeout(() => abort(controller, new DOMException("The operation timed out.", "TimeoutError")), milliseconds);
  return controller.signal;
}

/** Aborts with the first of the signals, and then lets go of the others. */
export function anySignal(signals: readonly AbortSignal[]): AbortSignal {
  if (typeof AbortSignal.any === "function") return AbortSignal.any([...signals]);
  const controller = new AbortController();
  const follow = () => {
    const first = signals.find((signal) => signal.aborted);
    if (!first) return;
    for (const signal of signals) signal.removeEventListener("abort", follow);
    abort(controller, first.reason ?? new DOMException("The operation was aborted.", "AbortError"));
  };
  for (const signal of signals) signal.addEventListener("abort", follow);
  follow();
  return controller.signal;
}

export function throwIfAborted(signal: AbortSignal) {
  if (signal.aborted) throw signal.reason ?? new DOMException("The operation was aborted.", "AbortError");
}
