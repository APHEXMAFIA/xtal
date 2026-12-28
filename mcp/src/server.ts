#!/usr/bin/env node
// XTAL MCP server (stdio). Lets an MCP client such as Claude read the market and trade as one player.
// stdout carries the protocol, so anything for humans goes to stderr.
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { TOOLS, describeError } from './tools.ts';
import { fromEnv, type Xtal } from './xtal.ts';

let client: Xtal | undefined;
const xtal = () => (client ??= fromEnv());

function createServer() {
  const server = new McpServer({ name: 'xtal', version: '0.1.0' });
  for (const tool of TOOLS) {
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: tool.schema,
        annotations: tool.trades
          ? { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
          : { readOnlyHint: true, openWorldHint: true },
      },
      async (input: unknown) => {
        try {
          return { content: [{ type: 'text' as const, text: JSON.stringify(await tool.run(xtal(), input), null, 2) }] };
        } catch (error) {
          return { content: [{ type: 'text' as const, text: describeError(error) }], isError: true };
        }
      },
    );
  }
  return server;
}

serveStdio(createServer);
console.error('XTAL MCP server ready');
