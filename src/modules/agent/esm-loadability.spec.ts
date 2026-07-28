/**
 * Guards the Jest ESM transform.
 *
 * Backend audit §4.4: several dependencies ship ESM-only builds, and the
 * CommonJS Jest transform could not parse them — so any class importing one,
 * directly or through a Nest module, could not be loaded in a test at all.
 * That is why `mcp.service.ts` and its neighbours had their logic extracted
 * into import-free `*.core.ts` modules before anything could be asserted about
 * them, and why `app.controller.spec.ts` was red.
 *
 * These are the three worst offenders. If this file goes red, the transform
 * config in `package.json` + `test/esm-transformer.cjs` has regressed and the
 * import-free-core workaround is load-bearing again.
 */
describe('ESM-only dependencies load under Jest', () => {
  it('loads the chat service, which imports the ESM-only `ai` package', async () => {
    const mod = await import('./agent-chat.service');
    expect(typeof mod.AgentChatService).toBe('function');
  });

  it('loads the tools service, which imports `ai` and the MCP SDK', async () => {
    const mod = await import('./agent-tools.service');
    expect(typeof mod.AgentToolsService).toBe('function');
  });

  it('loads McpService, which fans out to all 37 feature services', async () => {
    const mod = await import('src/modules/mcp/mcp.service');
    expect(typeof mod.McpService).toBe('function');
  });
});
