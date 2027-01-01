// Account mode is opt-in. A tab sends its expected session ID to detect a
// cookie replacement. Only the HttpOnly cookie authenticates the request.
type Access = {
  sessionId: string;
  name: string;
  expired: () => void;
  check: () => Promise<void>;
};
export let account: Access | undefined;

export function useAccount(access: Access) {
  account = access;
}

export async function gameRequest(url: string, options: RequestInit = {}) {
  if (!account) return fetch(url, options);
  const headers = new Headers(options.headers);
  headers.set("X-Crownfront-Session", account.sessionId);
  const response = await fetch(url, { ...options, headers });
  if (response.status === 401) account.expired();
  return response;
}
