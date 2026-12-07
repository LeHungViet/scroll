import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { compileAppAtlas, ATLAS_SCHEMA } from '../lib/app-atlas-compiler.js';
import { runScrollAppAtlasSync } from '../bin/scroll-app-atlas.js';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'scroll-app-atlas-test-'));

try {
  // 1. Create a tiny synthetic React + Supabase repo
  fs.mkdirSync(path.join(tmpRoot, 'src', 'pages'), { recursive: true });
  fs.mkdirSync(path.join(tmpRoot, 'src', 'i18n'), { recursive: true });
  fs.mkdirSync(path.join(tmpRoot, 'supabase', 'migrations'), { recursive: true });

  fs.writeFileSync(
    path.join(tmpRoot, 'src', 'App.tsx'),
    `import Dashboard from './pages/Dashboard';
export default function App() {
  return <Routes><Route path="/dashboard" element={<Dashboard />} /></Routes>;
}\n`,
  );
  fs.writeFileSync(
    path.join(tmpRoot, 'src', 'pages', 'Dashboard.tsx'),
    `export default function Dashboard() { return <div>{t('nav.dashboard')}</div>; }\n`,
  );
  fs.writeFileSync(
    path.join(tmpRoot, 'src', 'i18n', 'en.json'),
    JSON.stringify({ nav: { dashboard: 'Overview' } }),
  );
  fs.writeFileSync(
    path.join(tmpRoot, 'supabase', 'migrations', '20261207_init.sql'),
    `CREATE OR REPLACE FUNCTION public.get_overview() RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'UNAUTHORIZED'; END IF;
  RETURN '{}'::jsonb;
END;
$$;\n`,
  );

  execFileSync('git', ['init', '-b', 'main'], { cwd: tmpRoot, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'ci@example.com'], { cwd: tmpRoot, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'CI'], { cwd: tmpRoot, stdio: 'ignore' });
  execFileSync('git', ['add', '.'], { cwd: tmpRoot, stdio: 'ignore' });
  execFileSync('git', ['commit', '-m', 'feat: initial dashboard'], { cwd: tmpRoot, stdio: 'ignore' });

  // 2. Compile deterministic atlas
  const atlas = compileAppAtlas({
    apps: [{ app: 'demo-app', name: 'Demo App', publicUrl: 'https://demo.example.com', repoDir: tmpRoot }],
  });
  assert.equal(atlas.schema, ATLAS_SCHEMA);
  assert.ok(atlas.atlasHash && atlas.atlasHash.length === 16);
  assert.equal(atlas.apps['demo-app'].screens.length, 1);
  assert.equal(atlas.apps['demo-app'].screens[0].path, '/dashboard');
  assert.equal(atlas.apps['demo-app'].rpcs.length, 1);
  assert.equal(atlas.apps['demo-app'].rpcs[0].name, 'get_overview');

  // 3. Push via runScrollAppAtlasSync with mode: 'merge' and verify payload + auth header
  let captured = null;
  const mockFetch = async (url, init) => {
    captured = { url, headers: init.headers, body: JSON.parse(init.body) };
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true, mode: 'merge', appsCount: 3, atlasHash: 'deadbeef12345678' }),
    };
  };
  const res = await runScrollAppAtlasSync(
    {
      repoDir: tmpRoot,
      appId: 'demo-app',
      appName: 'Demo App',
      publicUrl: 'https://demo.example.com',
      botroomUrl: 'https://hub.example.com/',
      agentId: 'ag_test_1',
      nodeToken: 'tok_secret_123',
      mode: 'merge',
    },
    { fetchImpl: mockFetch },
  );
  assert.equal(res.pushed, true);
  assert.equal(captured.url, 'https://hub.example.com/agent-node/v1/companion/app-atlas');
  assert.equal(captured.headers.authorization, 'Bearer tok_secret_123');
  assert.equal(captured.body.agentId, 'ag_test_1');
  assert.equal(captured.body.mode, 'merge');
  assert.equal(captured.body.atlas.schema, 'scroll-app-atlas/v1');
  assert.ok(captured.body.atlas.apps['demo-app']);

  // 4. Reject invalid mode
  await assert.rejects(
    () => runScrollAppAtlasSync({ repoDir: tmpRoot, appId: 'demo-app', publicUrl: 'https://demo.example.com', mode: 'nuke' }),
    /ERR_INVALID_MODE/,
  );

  // 5. GSSN public-repo hygiene check: zero hardcoded internal/personal strings in compiler & CLI
  for (const rel of ['lib/app-atlas-compiler.js', 'bin/scroll-app-atlas.js', '.github/actions/sync-app-atlas/action.yml']) {
    const src = fs.readFileSync(path.resolve(rel), 'utf8');
    const forbiddenRe = new RegExp([['viet', 'le'].join(''), 'hubsupply', 'hubhrm', 'hubapp', 'techbrand', 'orderplus', '\\/mai\\/'].join('|'), 'i');
    assert.equal(forbiddenRe.test(src), false, `Hardcode leaked in ${rel}`);
  }

  console.log('PASS v2312-app-atlas-compiler.smoke.mjs');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
