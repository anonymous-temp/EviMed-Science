/** A successful key lookup belongs to one HTTP request only, never to later requests.
 * @param {{resolve: (token: string | undefined) => Promise<any>} | null} apiKeys
 */
export function createRequestAgentKeyResolver(apiKeys) {
  /** @type {WeakMap<object, { token: string | undefined, identity: any }>} */
  const resolved = new WeakMap();
  /** @param {object} request @param {string | undefined} token */
  return async (request, token) => {
    const cached = resolved.get(request);
    if (cached && cached.token === token) return cached.identity;
    if (!apiKeys) throw new Error("Agent API key store unavailable");
    const identity = await apiKeys.resolve(token);
    resolved.set(request, { token, identity });
    return identity;
  };
}
