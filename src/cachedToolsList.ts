// The server's tools/list answer: built once at startup, so that every request, also from a
// host that polls, gets the same list at no cost.

import { ErrorCode, ListToolsRequestSchema, McpError } from '@modelcontextprotocol/sdk/types.js';
import { FastMCPSession, type FastMCP } from 'fastmcp';
import { toJsonSchema } from 'xsschema';

type AddToolArg = Parameters<FastMCP['addTool']>[0];

/** Collects every tool added to the server. */
export function collectToolsWhileRegistering(server: FastMCP, out: AddToolArg[]): void {
  const add = server.addTool.bind(server);
  (server as unknown as { addTool: (tool: AddToolArg) => void }).addTool = (tool) => {
    // FastMCP would silently keep only the last tool added under a name.
    if (out.some(({ name }) => name === tool.name)) {
      throw new Error(`Two tools are named ${tool.name}.`);
    }
    out.push(tool);
    add(tool);
  };
}

export async function buildCachedToolsListPayload(tools: AddToolArg[]) {
  return {
    tools: await Promise.all(
      tools.map(async (tool) => ({
        annotations: tool.annotations,
        description: tool.description,
        inputSchema: tool.parameters
          ? await toJsonSchema(tool.parameters)
          : {
              additionalProperties: false,
              properties: {},
              type: 'object' as const,
            },
        name: tool.name,
      }))
    ),
  };
}

/**
 * Makes every session answer tools/list with the snapshot. Called before the server
 * starts, since a host asks for the list right after the handshake, while
 * FastMCP's start() is still setting the session up.
 */
export function installCachedToolsListHandler(
  listPayload: Awaited<ReturnType<typeof buildCachedToolsListPayload>>
): void {
  const connect = FastMCPSession.prototype.connect;
  FastMCPSession.prototype.connect = function (transport) {
    this.server.setRequestHandler(ListToolsRequestSchema, async ({ params }) => {
      // The list is one page and names no next one, so no cursor came from here.
      if (params?.cursor) {
        throw new McpError(ErrorCode.InvalidParams, `Unknown cursor: ${params.cursor}`);
      }
      return listPayload;
    });
    return connect.call(this, transport);
  };
}
