import { expect, test } from 'bun:test';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createKataCore } from '../../core/kata-core';
import { nodePlatform } from '../../core/node-host';
import { eventually, memoryDelegateStore, until } from '../support/kata-fixture';
import { assertIsolated } from '../support/isolation';
assertIsolated();
function setup(isMain: (ctx: any) => boolean = () => true, home?: string) {
 const cwd = mkdtempSync(path.join(process.env.KATA_TEST_ROOT!, 'learn-'));
 writeFileSync(path.join(cwd, '.kata.toml'), 'version = 1\n[project]\nname = "demo"\n');
 const kataCalls: { args: string[]; cwd: string }[] = [];
 const core = createKataCore({ platform: home ? { ...nodePlatform, home } : nodePlatform, isMain, appendEntry() {}, delegateStore: memoryDelegateStore(), exec: async (_file, args, opts) => { kataCalls.push({ args, cwd: opts.cwd }); return { code: 1, stdout: '', stderr: 'offline' }; } }, { namespace: 'test', executable: 'kata', executableVars: [] });
 const ctx = { cwd };
 const call = (command: string) => core.tools.refGuard(ctx, { tool: 'bash', input: { command } });
 const result = (command: string, content: string) => core.tools.result(ctx, { toolName: 'bash', input: { command }, content } as any);
 return { cwd, core, ctx, kataCalls, call, result, commit: (text: string) => call(`git commit -m "${text}"`) };
}

test('delegate calls do not teach the lead', async () => {
 const h = setup(ctx => ctx.agent?.kind !== 'sub');
 await h.core.tools.refGuard({ cwd: h.cwd, agent: { kind: 'sub' } }, { tool: 'bash', input: { command: 'kata comment e7x2' } });
 expect(await h.commit('e7x2')).toBeUndefined();
});

test('symlinked plan workspace supplies project to a canonical invocation', async () => {
 const root = mkdtempSync(path.join(process.env.KATA_TEST_ROOT!, 'symlink-plan-'));
 const actual = path.join(root, 'actual'), link = path.join(root, 'link'); mkdirSync(actual); symlinkSync(actual, link);
 const core = createKataCore({ platform: nodePlatform, appendEntry() {}, delegateStore: memoryDelegateStore(), exec: async (_file, args) => {
  if (args.includes('version')) return { code: 0, stdout: JSON.stringify({ kata_api_version: 1, version: '1.0.0' }), stderr: '' };
  if (args.includes('projects')) return { code: 0, stdout: JSON.stringify({ projects: [{ id: 1, name: 'demo' }] }), stderr: '' };
  return { code: 0, stdout: JSON.stringify({ issue: { short_id: 'q7x2', project_id: 1, status: 'open', metadata: {} }, children: [] }), stderr: '' };
 } }, { namespace: 'test', executable: 'kata', executableVars: [] });
 const ctx = { cwd: link, sessionManager: { getSessionId: () => 'symlink', getBranch: () => [{ type: 'custom', customType: 'io.kata.test.parent', data: { parent: 'demo#q7x2', workspace: link, sessionId: 'symlink', auto: false } }] } };
 const started = await core.session.start(ctx, { wait: 10000 });
 expect(started?.parent).toBe('demo#q7x2');
 await core.tools.result({ ...ctx, cwd: actual }, { toolName: 'bash', input: { command: 'kata next --agent' }, content: 'OK next z7x2' });
 expect(core.tools.refs(ctx).refs).toContain('demo#z7x2');
});

test('a claim and a commit in one command learn the ref before the commit is checked', async () => {
 const h = setup(); expect(await h.call('kata comment q7x2 -m ok && git commit -m "fix q7x2"')).toContain('q7x2');
});

test('a looked-up qualified ref and a qualified message learn their refs', async () => {
 const h = setup(); await h.call('kata search foreign#r7x2'); await h.call('kata comment q7x2 -m foreign#t7x2');
 expect(await h.commit('r7x2')).toContain('r7x2'); expect(await h.commit('t7x2')).toContain('t7x2');
});

test('a ref looked at after cd is filed under the folder it ran in', async () => {
 const h = setup(), sub = path.join(h.cwd, 'sub'); mkdirSync(sub); writeFileSync(path.join(sub, '.kata.toml'), 'version = 1\n[project]\nname = "inner"\n');
 await h.call('cd sub && kata comment q7x2 -m done'); expect(await h.commit('inner#r7x2')).toContain('inner#r7x2');
});

test('a home-relative cd files a looked-at ref under the folder it names', async () => {
 const home = mkdtempSync(path.join(process.env.KATA_TEST_ROOT!, 'home-'));
 mkdirSync(path.join(home, 'other')); writeFileSync(path.join(home, 'other', '.kata.toml'), 'version = 1\n[project]\nname = "elsewhere"\n');
 const h = setup(() => true, home);
 await h.call('cd ~/other && kata comment q7x2 -m done');
 expect(await h.commit('elsewhere#q7x2')).toContain('elsewhere#q7x2');
 await h.result('cd ~/other && kata show r7x2 --json', '{"issue":{"short_id":"r7x2"}}');
 expect(await h.commit('elsewhere#r7x2')).toContain('elsewhere#r7x2');

 await h.call('kata comment w7x2 --workspace ~/other -m done');
 expect(await h.commit('elsewhere#w7x2')).toContain('elsewhere#w7x2');
});

test('a claim after cd resolves the ticket where the command ran', async () => {
 const h = setup(), repo = path.join(h.cwd, 'repo');
 mkdirSync(repo);
 await h.core.tools.result(h.ctx, { toolName: 'bash', input: { command: 'cd repo && kata claim q7x2' }, isError: false } as any);
 expect(await until(() => h.kataCalls.some(call => call.cwd === repo))).toBe(true);
 expect(h.kataCalls.some(call => call.cwd === h.cwd && call.args.includes('q7x2'))).toBe(false);
});

test('a call whose folder a cd made unknown teaches no project and adopts no bare claim', async () => {
 const h = setup();
 await h.core.tools.result(h.ctx, { toolName: 'bash', input: { command: 'cd - && kata claim demo#c7x2' }, isError: false } as any);
 await h.core.tools.result(h.ctx, { toolName: 'bash', input: { command: 'cd - && kata claim q7x2' }, isError: false } as any);
 await eventually(async () => (await h.core.session.view(h.ctx)).refs, ['demo#c7x2']);
 const sub = path.join(h.cwd, 'sub'); mkdirSync(sub); writeFileSync(path.join(sub, '.kata.toml'), 'version = 1\n[project]\nname = "inner"\n');
 await h.call('cd sub && cd - && kata comment q7x2 -m done');
 expect(await h.commit('inner#r7x2')).toBeUndefined();
 await h.call('cd sub && kata comment q7x2 -m done');
 expect(await h.commit('inner#r7x2')).toContain('inner#r7x2');
 await h.core.tools.result(h.ctx, { toolName: 'bash', input: { command: 'cd sub; kata claim demo#d7x2' }, isError: false } as any);
 expect((await h.core.session.view(h.ctx)).refs).toEqual(['demo#c7x2', 'demo#d7x2']);
 expect(h.kataCalls.some(call => call.args.includes('q7x2'))).toBe(false);
});

test('refs the session only looked at stay out of its status, and a claim stays in', async () => {
 const h = setup();
 await h.call('kata show q7x2');
 await h.result('kata next --json', '{"issue":{"short_id":"z7x2"}}');
 expect(h.core.tools.refs(h.ctx).refs).toEqual(expect.arrayContaining(['demo#q7x2', 'demo#z7x2']));
 expect((await h.core.session.view(h.ctx)).refs).toEqual([]);
 await h.core.tools.result(h.ctx, { toolName: 'bash', input: { command: 'kata claim demo#c7x2' }, isError: false } as any);
 expect((await h.core.session.view(h.ctx)).refs).toEqual(['demo#c7x2']);
 expect(h.core.tools.refs(h.ctx).refs).toContain('demo#c7x2');
});

test('a lone next result teaches its ref', async () => {
 const h = setup(); await h.result('kata next --json', '{"issue":{"short_id":"q7x2"}}');
 expect(await h.commit('q7x2')).toContain('q7x2');
});

test('a list line teaches only its qualified id', async () => {
 const h = setup(); await h.result('kata list --all --agent', '- issue=other#data status=open title=test');
 expect(await h.commit('other#data')).toContain('other#data');
 expect(await h.commit('data')).toBeUndefined();
});

test('agent output learns bare ids under the project of its command', async () => {
 const h = setup();
 await h.result('kata create title --agent', 'OK create a7x2');
 await h.result('kata next --agent --project other', 'OK next issue=b7x2');
 for (const id of ['a7x2', 'b7x2']) expect(await h.commit(id)).toContain(id);
 expect(h.core.tools.refs(h.ctx).refs).toContain('other#b7x2');
 expect(h.core.tools.refs(h.ctx).refs).not.toContain('demo#b7x2');
});

test('a search result teaches only its qualified id', async () => {
 const h = setup();
 await h.result('kata search data', '{"issues":[{"qualified_id":"other#data","short_id":"data"}]}');
 expect(await h.commit('other#data')).toContain('other#data');
 expect(await h.commit('data')).toBeUndefined();
});

test('a show result in agent form teaches the shown ticket and qualified links only', async () => {
 const h = setup();
 await h.result('kata show q7x2 --agent', 'OK show q7x2\nLinks:\n  type=related issue=other#r7x2\n  type=related issue=third#t7x2');
 expect(await h.commit('q7x2')).toContain('q7x2');
 expect(await h.commit('other#r7x2')).toContain('other#r7x2');
 expect(await h.commit('r7x2')).toBeUndefined();
 expect(await h.commit('t7x2')).toBeUndefined();
});

test('a show result in JSON teaches the shown ticket and a qualified id in its body, not links or look-alikes', async () => {
 const h = setup();
 await h.result('kata show q7x2 --json', JSON.stringify({ issue: { short_id: 'q7x2' }, links: [{ issue: 'other#r7x2' }], children: [{ short_id: 't7x2' }], body: 'see README.md#tasks and third#w7x2' }));
 expect(await h.commit('q7x2')).toContain('q7x2');
 for (const word of ['r7x2', 't7x2', 'tasks', 'w7x2']) expect(await h.commit(word)).toBeUndefined();
 expect(await h.commit('third#w7x2')).toContain('third#w7x2');
});

test('a failed command teaches nothing', async () => {
 const h = setup();
 await h.core.tools.result(h.ctx, { toolName: 'bash', input: { command: 'kata show q7x2 --agent' }, content: 'OK show q7x2', isError: true } as any);
 await h.core.tools.result(h.ctx, { toolName: 'bash', input: { command: 'kata next --agent' }, content: 'OK next issue=z7x2', details: { exitCode: 1 } } as any);
 expect(await h.commit('q7x2')).toBeUndefined();
 expect(await h.commit('z7x2')).toBeUndefined();
});

test('an indented workspace file names the project', async () => {
 const h = setup();
 writeFileSync(path.join(h.cwd, '.kata.toml'), '  version = 1\n  [project] # workspace\n  name = "indented"\n');
 expect(await h.commit('indented#z7x2')).toContain('indented#z7x2');
});

test('a name under another table is not the project', async () => {
 const h = setup();
 writeFileSync(path.join(h.cwd, '.kata.toml'), 'version = 1\n[project]\n  [other]\n  name = "other"\n');
 expect(await h.commit('other#z7x2')).toBeUndefined();
});

test('a nested git root stops the workspace file search', async () => {
 const h = setup();
 const nested = path.join(h.cwd, 'nested'); mkdirSync(nested); mkdirSync(path.join(nested, '.git'));
 const nestedGuard = (command: string) => h.core.tools.refGuard({ cwd: nested }, { tool: 'bash', input: { command } });
 await nestedGuard('kata comment b7x2');
 expect(await nestedGuard('git commit -m "demo#r7x2"')).toBeUndefined();
});

test('a workspace file of a future version is not read', async () => {
 const h = setup();
 writeFileSync(path.join(h.cwd, '.kata.toml'), 'version = 2\n[project]\nversion = 1\nname = "future"\n');
 expect(await h.commit('future#z7x2')).toBeUndefined();
});

test('a qualified claim from a folder the text does not show stays in the status', async () => {
 const h = setup();
 await h.core.tools.result(h.ctx, { toolName: 'bash', input: { command: 'cd "$REPO" && kata claim demo#c7x2' }, isError: false } as any);
 expect((await h.core.session.view(h.ctx)).refs).toEqual(['demo#c7x2']);
});

test('a write inside a .git directory is not repository content', async () => {
 const h = setup(); mkdirSync(path.join(h.cwd, '.git')); mkdirSync(path.join(h.cwd, 'src')); mkdirSync(path.join(h.cwd, 'sub/.git'), { recursive: true });
 await h.call('kata comment q7x2');
 const write = (file: string) => h.core.tools.refGuard(h.ctx, { tool: 'write', input: { path: path.join(h.cwd, file), content: 'see q7x2' } });
 expect(await write('.git/x.md')).toBeUndefined();
 expect(await write('sub/.git/x.md')).toBeUndefined();
 expect(await write('src/x.md')).toContain('q7x2');
 expect(await h.core.tools.refGuard(h.ctx, { tool: 'edit', input: { path: path.join(h.cwd, '.git/x.md'), oldText: 'a', newText: 'see q7x2' } })).toBeUndefined();
});

test('a git message is refused when its command runs inside a .git directory', async () => {
 const h = setup(); mkdirSync(path.join(h.cwd, '.git'));
 await h.call('kata comment q7x2');
 expect(await h.call('git -C .git tag -a v1 -m "fixes q7x2"')).toContain('q7x2');
 expect(await h.call('cd .git && git commit -m "q7x2"')).toContain('q7x2');
});

test('a git message written as an ANSI-C string is checked by its decoded text', async () => {
 const h = setup(); await h.call('kata comment q7x2');
 expect(await h.call(String.raw`git commit -m $'Subject\n\nq7x2'`)).toContain('q7x2');
});

test('a .git directory is measured from the deepest workspace root holding the file', async () => {
 const h = setup(), deep = path.join(h.cwd, '.git', 'work'); mkdirSync(path.join(deep, 'src'), { recursive: true });
 const core = createKataCore({ platform: { ...nodePlatform, cwd: () => deep }, isMain: () => true, appendEntry() {}, delegateStore: memoryDelegateStore(), exec: async () => ({ code: 1, stdout: '', stderr: 'offline' }) }, { namespace: 'test', executable: 'kata', executableVars: [] });
 await core.tools.refGuard(h.ctx, { tool: 'bash', input: { command: 'kata comment q7x2' } });
 expect(await core.tools.refGuard(h.ctx, { tool: 'write', input: { path: path.join(deep, 'src/x.md'), content: 'see q7x2' } })).toContain('q7x2');
});

test('a commit message is checked past a redirection and a dollar-dollar word', async () => {
 const h = setup(); await h.call('kata comment q7x2');
 expect(await h.call(String.raw`echo $$'\' && git commit -m 'fix q7x2'`)).toContain('q7x2');
 expect(await h.call("git commit >log -m 'fix q7x2'")).toContain('q7x2');
 expect(await h.call("git commit >`echo l` -m 'fix q7x2'")).toContain('q7x2');
});

test('a commit message is checked after a lone backslash-c word and a dollar-quoted message', async () => {
 const h = setup(); await h.call('kata comment q7x2');
 expect(await h.call(String.raw`echo $'\c' && git commit -m 'fix q7x2'`)).toContain('q7x2');
 expect(await h.call(String.raw`echo $'\c\\' && git commit -m 'fix q7x2'`)).toContain('q7x2');
 expect(await h.call('git commit -m $"fix q7x2"')).toContain('q7x2');
});

test('a commit message is checked after a backslash-c with a backslash or a non-ASCII character', async () => {
 const h = setup(); await h.call('kata comment q7x2');
 expect(await h.call(String.raw`git commit -m $'\c\0fix q7x2'`)).toContain('q7x2');
 expect(await h.call("git commit -m $'\\cà fix q7x2'")).toContain('q7x2');
});

const mcpIssue = (ref: string, project = 'demo') => ({ qualified_ref: `${project}#${ref}`, ref, status: 'open' });
const mcpResult = (h: ReturnType<typeof setup>, toolName: string, structuredContent: unknown, extra: object = {}) => h.core.tools.result(h.ctx, { toolName, input: {}, structuredContent, ...extra });

test('Kata MCP results teach the ref guard: a show, a create and a claim teach their issue, a list or a search only their projects', async () => {
 const h = setup();
 await mcpResult(h, 'mcp__kata__kata_show', { issue: mcpIssue('q7x2'), project: { name: 'demo' } });
 await mcpResult(h, 'tracker_kata_create', { changed: true, issue: mcpIssue('r7x2'), project: { name: 'demo' } });
 await mcpResult(h, 'mcp__kata_claim', { changed: true, issue: mcpIssue('t7x2'), project: { name: 'demo' } });
 await mcpResult(h, 'mcp__kata__kata_list', { issues: [mcpIssue('v7x2', 'listed')], project: { name: 'demo' } });
 await mcpResult(h, 'mcp__kata__kata_search', { results: [{ issue: mcpIssue('w7x2', 'found') }], project: { name: 'demo' } });
 for (const ref of ['q7x2', 'r7x2', 't7x2']) expect(await h.commit(ref), ref).toContain(ref);
 expect(await h.commit('v7x2')).toBeUndefined();
 expect(await h.commit('listed#v7x2')).toContain('listed#v7x2');
 expect(await h.commit('found#w7x2')).toContain('found#w7x2');
});

test('a failed, a look-alike and a delegate MCP result teach nothing', async () => {
 const lead = setup(), shown = { issue: mcpIssue('q7x2'), project: { name: 'demo' } };
 await mcpResult(lead, 'mcp__kata__kata_show', shown, { isError: true });
 await mcpResult(lead, 'mcp__kata__kata_show', { ...shown, issue: { qualified_ref: 'README.md#tasks' } });
 await mcpResult(lead, 'mcp__kata__kata_show', { ok: true });
 expect(await lead.commit('q7x2')).toBeUndefined();
 const h = setup(ctx => ctx.agent?.kind !== 'sub');
 await h.core.tools.result({ cwd: h.cwd, agent: { kind: 'sub' } }, { toolName: 'mcp__kata__kata_show', input: {}, structuredContent: shown });
 expect(await h.commit('q7x2')).toBeUndefined();
});

test('omp bash form: the printed block teaches, a failed exit code does not', async () => {
 const h = setup(), block = '```json\n' + JSON.stringify({ issue: mcpIssue('q7x2'), project: { name: 'demo' } }) + '\n```';
 await h.core.tools.result(h.ctx, { toolName: 'bash', input: { command: 'mcp__kata_show q7x2' }, content: block, details: { exitCode: 1 } } as any);
 expect(await h.commit('q7x2')).toBeUndefined();
 await h.core.tools.result(h.ctx, { toolName: 'bash', input: { command: 'mcp__kata_show q7x2' }, content: block, details: { exitCode: 0 } } as any);
 expect(await h.commit('q7x2')).toContain('q7x2');
});
