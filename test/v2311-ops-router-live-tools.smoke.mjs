// SCROLL 2.31.1 — Operation Agent router decides MCP availability by the server's LIVE tools/list.
// Cartridge `execution.mcp.knownTools` is a hint only: it is used when the live list is unknown
// and it never blocks a connected server (the server itself rejects unknown tools).
import assert from 'node:assert/strict';
import { normalizeOpsCartridge, negotiateExecutionTier } from '../index.js';

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  PASS: ${name}`);
}

console.log('SCROLL v2.31.1 Ops Router — live tools/list is the source of truth');

// A cartridge whose knownTools hint was written before the app shipped a new tool.
const staleHintCartridge = normalizeOpsCartridge({
  appId: 'sample-app',
  appName: 'Sample App',
  baseUrl: 'https://app.example.com',
  execution: {
    priorityOrder: ['mcp', 'api_bridge', 'dragon_docker', 'river_cua_vm'],
    mcp: { enabled: true, knownTools: ['list_orders', 'get_order_detail'] },
    apiBridge: { enabled: false },
    sandbox: { enabled: true, allowedEgressHosts: ['app.example.com'] },
  },
});

test('1. Connected + live list HAS the tool, stale hint lacks it -> routes to MCP', () => {
  const r = negotiateExecutionTier({
    cartridge: staleHintCartridge,
    action: 'read_current_screen',
    requiredMcpTool: 'read_screen',
    mcpStatus: { connected: true, tools: ['list_orders', 'get_order_detail', 'read_screen'] },
  });
  assert.equal(r.ok, true);
  assert.equal(r.tier, 'mcp');
  assert.equal(r.code, 'ROUTE_MCP_PRIMARY');
  assert.equal(r.toolCheck, 'live');
  assert.equal(r.fallbackChain.length, 0);
});

test('1b. Live list given as tool descriptors ({ name }) is accepted', () => {
  const r = negotiateExecutionTier({
    cartridge: staleHintCartridge,
    requiredMcpTool: 'read_screen',
    mcpStatus: { connected: true, tools: [{ name: 'list_orders' }, { name: 'read_screen', description: 'x' }] },
  });
  assert.equal(r.ok, true);
  assert.equal(r.tier, 'mcp');
  assert.equal(r.toolCheck, 'live');
});

test('1c. Runner-namespaced name (mcp__<server>__<tool>) matches the live bare name', () => {
  const r = negotiateExecutionTier({
    cartridge: staleHintCartridge,
    requiredMcpTool: 'mcp__sample_app__read_screen',
    mcpStatus: { connected: true, tools: ['list_orders', 'read_screen'] },
  });
  assert.equal(r.ok, true);
  assert.equal(r.tier, 'mcp');
});

test('2. Connected + live list LACKS the tool (even if the hint lists it) -> missing_tool, falls back', () => {
  const hintHasIt = normalizeOpsCartridge({
    ...staleHintCartridge,
    schema: undefined,
    execution: {
      ...staleHintCartridge.execution,
      mcp: { enabled: true, knownTools: ['list_orders', 'retired_tool'] },
    },
  });
  const r = negotiateExecutionTier({
    cartridge: hintHasIt,
    requiredMcpTool: 'retired_tool',
    mcpStatus: { connected: true, tools: ['list_orders', 'read_screen'] },
    sandboxStatus: { ready: true, authenticated: true },
  });
  assert.equal(r.ok, true);
  assert.equal(r.tier, 'dragon_docker');
  const mcpStep = r.fallbackChain.find((s) => s.tier === 'mcp');
  assert.equal(mcpStep.status, 'missing_tool');
  assert.equal(mcpStep.source, 'live_tools_list');

  // Nothing else online -> honest refusal, still attributed to the live list.
  const none = negotiateExecutionTier({
    cartridge: hintHasIt,
    requiredMcpTool: 'retired_tool',
    mcpStatus: { connected: true, tools: ['list_orders', 'read_screen'] },
  });
  assert.equal(none.ok, false);
  assert.equal(none.code, 'ERR_NO_EXECUTION_TIER_AVAILABLE');
  assert.equal(none.fallbackChain[0].status, 'missing_tool');
});

test('2b. Host marks an empty live list as authoritative (toolsKnown: true) -> missing_tool', () => {
  const r = negotiateExecutionTier({
    cartridge: staleHintCartridge,
    requiredMcpTool: 'read_screen',
    mcpStatus: { connected: true, tools: [], toolsKnown: true },
  });
  assert.equal(r.ok, false);
  assert.equal(r.fallbackChain[0].status, 'missing_tool');
});

test('3. Connected + live list UNKNOWN + stale hint lacks the tool -> still routes to MCP (hint never blocks)', () => {
  for (const mcpStatus of [
    { connected: true },
    { connected: true, tools: [] },
    // A host that only has an old snapshot says so explicitly.
    { connected: true, tools: ['list_orders', 'get_order_detail'], toolsKnown: false },
  ]) {
    const r = negotiateExecutionTier({
      cartridge: staleHintCartridge,
      action: 'read_current_screen',
      requiredMcpTool: 'read_screen',
      mcpStatus,
      sandboxStatus: { ready: true, authenticated: true },
    });
    assert.equal(r.ok, true, JSON.stringify(mcpStatus));
    assert.equal(r.tier, 'mcp', JSON.stringify(mcpStatus));
    assert.equal(r.toolCheck, 'unverified');
    assert.equal(r.hintListsTool, false);
  }
});

test('3b. Live list unknown + hint lists the tool -> MCP, hint reported as matching', () => {
  const r = negotiateExecutionTier({
    cartridge: staleHintCartridge,
    requiredMcpTool: 'list_orders',
    mcpStatus: { connected: true },
  });
  assert.equal(r.tier, 'mcp');
  assert.equal(r.toolCheck, 'unverified');
  assert.equal(r.hintListsTool, true);
});

test('4. Disconnected -> MCP unavailable even when the hint lists the tool', () => {
  const r = negotiateExecutionTier({
    cartridge: staleHintCartridge,
    requiredMcpTool: 'list_orders',
    mcpStatus: { connected: false, tools: ['list_orders'] },
  });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'ERR_NO_EXECUTION_TIER_AVAILABLE');
  assert.equal(r.fallbackChain[0].tier, 'mcp');
  assert.equal(r.fallbackChain[0].status, 'unavailable');
});

test('5. No tool requested -> connected MCP routes without a tool check', () => {
  const r = negotiateExecutionTier({
    cartridge: staleHintCartridge,
    mcpStatus: { connected: true, tools: ['list_orders'] },
  });
  assert.equal(r.tier, 'mcp');
  assert.equal(r.toolCheck, 'not_requested');
});

console.log(`\n✓ ${passed} ops-router live-tools checks passed`);
