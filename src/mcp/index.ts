import { homedir } from 'node:os'
import { join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { createStoreAccess } from './store-access'
import { createTallyTools, toToolResult } from './tally-tools'

/**
 * Tally MCP server (stdio). Claude Code and the Claude desktop app start it with the
 * installed app's runtime: ELECTRON_RUN_AS_NODE=1 /Applications/Tally.app/Contents/MacOS/Tally <this file>.
 * TALLY_DATA_DIR points it at another data folder (e.g. "Tally Dev" while developing).
 */
const dataDir = process.env['TALLY_DATA_DIR'] ?? join(homedir(), 'Library', 'Application Support', 'Tally')

const server = new McpServer({ name: 'tally', version: '1.0.0' })
for (const tool of createTallyTools(createStoreAccess(dataDir))) {
  server.registerTool(
    tool.name,
    {
      title: tool.title,
      description: tool.description,
      inputSchema: tool.inputSchema,
      annotations: { readOnlyHint: tool.readOnly, destructiveHint: false, openWorldHint: false },
    },
    (args: Record<string, unknown>) => toToolResult(tool, args),
  )
}
await server.connect(new StdioServerTransport())
