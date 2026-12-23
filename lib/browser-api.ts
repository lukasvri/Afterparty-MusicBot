import { timeoutSignal } from "./abort-signals.ts";
import { browserStorage as storage } from "./browser-storage";
export const headers = (code?: string) => ({
  "Content-Type": "application/json",
  "X-Afterparty-Visitor": storage.get("afterparty-visitor") ?? "",
  ...(code && storage.get(`afterparty-host:${code}`)
    ? { Authorization: `Bearer ${storage.get(`afterparty-host:${code}`)}` }
    : {}),
});
export async function request<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const response = await fetch(path, {
    ...options,
    signal: options.signal ?? timeoutSignal(12000),
  });
  let data: T & { error?: string; code?: unknown };
  try {
    data = await response.json();
  } catch {
    throw Object.assign(new Error("Tjenesten svarer ikke. Prøv igjen."),
      response.ok ? {} : { status: response.status });
  }
  if (!response.ok)
    throw Object.assign(new Error(data.error ?? "Tjenesten svarer ikke. Prøv igjen."), { status: response.status, ...(typeof data.code === "string" ? { code: data.code } : {}) });
  return data;
}
