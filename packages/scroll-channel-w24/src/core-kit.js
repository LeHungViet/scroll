// Resolves the SCROLL core channel helpers this integration package builds on.
// Installed normally, `@agentpro/scroll` is a peer dependency and is imported by name. Inside the
// SCROLL monorepo, or embedded in the core package during the 2.32 deprecation window, the peer is
// not resolvable by name, so the helpers are loaded from the sibling core sources instead.
async function loadCore() {
  try {
    const [engine, placement] = await Promise.all([
      import('@agentpro/scroll/lib/channels/engine.js'),
      import('@agentpro/scroll/lib/channels/reply-placement.js'),
    ]);
    return { engine, placement, source: 'peer' };
  } catch (err) {
    if (err?.code !== 'ERR_MODULE_NOT_FOUND' && err?.code !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw err;
    const [engine, placement] = await Promise.all([
      import(new URL('../../../lib/channels/engine.js', import.meta.url).href),
      import(new URL('../../../lib/channels/reply-placement.js', import.meta.url).href),
    ]);
    return { engine, placement, source: 'monorepo' };
  }
}

const core = await loadCore();

export const CORE_KIT_SOURCE = core.source;
export const { deliverBubbles, startTypingKeepalive } = core.engine;
export const { sanitizeQuoteExcerpt } = core.placement;
