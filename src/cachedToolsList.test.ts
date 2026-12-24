import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { FastMCP } from 'fastmcp';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildCachedToolsListPayload,
  collectToolsWhileRegistering,
  installCachedToolsListHandler,
} from './cachedToolsList.js';
import { wrapServerForRemote } from './remoteWrapper.js';
import { registerAllTools } from './tools/index.js';

type ToolConfig = Parameters<FastMCP['addTool']>[0];

let server: FastMCP | undefined;
let client: Client | undefined;

afterEach(async () => {
  await client?.close();
  await server?.stop();
  client = server = undefined;
});

describe('the cached tools list', () => {
  it('is what a client in httpStream mode gets', async () => {
    const tools: ToolConfig[] = [];
    server = new FastMCP<any>({
      name: 'test',
      version: '1.0.0',
      authenticate: async () => ({ accessToken: 'test' }),
    }) as FastMCP;
    collectToolsWhileRegistering(server, tools);
    wrapServerForRemote(server);
    registerAllTools(server);
    const cached = await buildCachedToolsListPayload(tools);
    installCachedToolsListHandler(cached);

    const probe = createServer().listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const { port } = probe.address() as AddressInfo;
    probe.close();
    await once(probe, 'close');
    await server.start({
      transportType: 'httpStream',
      httpStream: { port, host: '127.0.0.1', stateless: true },
    });

    client = new Client({ name: 'test', version: '1.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`))
    );
    const answered = (await client.listTools()).tools;

    expect(answered.length).toBeGreaterThan(100);
    expect(answered).toEqual(JSON.parse(JSON.stringify(cached.tools)));
  });

  it('refuses a second tool under the same name', () => {
    const registering = new FastMCP({ name: 'test', version: '1.0.0' });
    collectToolsWhileRegistering(registering, []);
    const tool = { name: 'twice', execute: async () => '' };
    registering.addTool(tool);
    expect(() => registering.addTool(tool)).toThrow('Two tools are named twice');
  });
});
