// Preloaded into the server under test: every MCP request fails inside the transport.
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';

StreamableHTTPServerTransport.prototype.handleRequest = async () => {
  throw new Error('detail-for-the-log-only');
};
