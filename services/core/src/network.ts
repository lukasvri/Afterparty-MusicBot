/** Whether the host can reach the music source at all. Any answer counts, even a refusal. */
export async function networkReachable(): Promise<boolean> {
  try {
    await fetch('https://www.youtube.com/generate_204', {
      method: 'HEAD',
      redirect: 'manual',
      signal: AbortSignal.timeout(4000),
    });
    return true;
  } catch {
    return false;
  }
}
