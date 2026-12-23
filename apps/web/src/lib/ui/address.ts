import { goto } from '$app/navigation';
import { page } from '$app/state';

// A view that opens over another gets an entry in the browser history of its own, so
// the Back button closes it. Closing it by hand takes the entry away again, but only
// one that was added here: the page before it may belong to another website.

const current = () => location.pathname + location.search;
/** One change at a time, because the browser answers a step back later. */
let queue = Promise.resolve();
let returning = false;

function enqueue(change: () => Promise<void> | void) {
  queue = queue.then(change).catch(() => undefined);
  return queue;
}
async function write(address: string, replace: boolean) {
  // An invitation's private key is gone from the address, but the router remembers the
  // address it started with and would copy it into every entry it writes.
  if (page.url.hash && !location.hash)
    await goto(location.href, { replace: true, reset: false, state: { ...page.state } });
  const state = replace ? { ...page.state } : { under: current() };
  await goto(address, { shallow: true, replace, state });
}
const stepBack = () =>
  new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      removeEventListener('popstate', done);
      // The router reads the same event first, and finishes before the next change.
      setTimeout(() => {
        returning = false;
        resolve();
      });
    };
    const timer = setTimeout(done, 1000);
    returning = true;
    addEventListener('popstate', done);
    history.back();
  });

type Change = (url: URL) => void;
function changed(change: Change) {
  const url = new URL(location.href);
  change(url);
  return url.pathname + url.search;
}
/** Opens a view with an entry of its own. */
export function openAddress(change: Change) {
  return enqueue(() => {
    const address = changed(change);
    if (address !== current()) return write(address, false);
  });
}
/** Keeps the address of the present view up to date, such as with what is typed there. */
export function replaceAddress(change: Change) {
  return enqueue(() => {
    const address = changed(change);
    if (address !== current()) return write(address, true);
  });
}
/** Closes a view: back to the entry beneath when that is the address, otherwise in place. */
export function closeAddress(change: Change) {
  return enqueue(() => {
    const address = changed(change);
    if (address === current()) return;
    return page.state.under === address ? stepBack() : write(address, true);
  });
}
/** Reports the address after Back or Forward, but not after a step taken here. */
export function followAddress(follow: (url: URL) => void) {
  const { pathname } = location;
  const listener = () => {
    if (!returning && location.pathname === pathname) follow(new URL(location.href));
  };
  addEventListener('popstate', listener);
  return () => removeEventListener('popstate', listener);
}
