export const motionKey = 'afterparty-motion';
export const motionEnabled = (saved: string | null) => saved !== 'off';
/** Whether this page stands still now: by the choice above, or by the settings of the device. */
export const motionStopped = () =>
  document.documentElement.dataset.motion === 'off' ||
  matchMedia('(prefers-reduced-motion: reduce)').matches;
