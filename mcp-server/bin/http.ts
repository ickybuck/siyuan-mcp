#!/usr/bin/env node
/**
 * SiYuan MCP Server - HTTP/SSE Transport
 *
 * Usage:
 *   node http.js --token <API_TOKEN> [--baseUrl <BASE_URL>] [--port <PORT>]
 *
 * Example:
 *   node http.js --token YOUR_API_TOKEN --port 3000
 */

import { createServer, IncomingMessage, ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { SiyuanMCPServer } from '../core/server.js';
import type { ServerConfig } from '../core/types.js';
import { SiyuanTools } from '../../src/index.js';
import { TasksService, handleTasksRequest } from '../web/tasks.js';
import { createAuth, type AuthGate } from '../web/auth.js';
import { BodyBuffer } from '../web/body.js';

/**
 * 解析命令行参数
 */
function parseArgs(): Partial<ServerConfig> & { port?: number } {
  const args = process.argv.slice(2);
  const config: Partial<ServerConfig> & { port?: number } = {};

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--token':
        if (i + 1 < args.length) {
          config.token = args[++i];
        }
        break;
      case '--baseUrl':
        if (i + 1 < args.length) {
          config.baseUrl = args[++i];
        }
        break;
      case '--port':
      case '-p':
        if (i + 1 < args.length) {
          config.port = parseInt(args[++i]);
        }
        break;
      case '--tool-prefix':
        if (i + 1 < args.length) {
          config.toolPrefix = args[++i];
        }
        break;
      case '--name':
        if (i + 1 < args.length) {
          config.name = args[++i];
        }
        break;
      case '--help':
      case '-h':
        printHelp();
        process.exit(0);
    }
  }

  return config;
}

/**
 * 打印帮助信息
 */
function printHelp(): void {
  console.log(`
SiYuan MCP Server (HTTP/SSE Transport)

Usage:
  node http.js --token <API_TOKEN> [OPTIONS]

Required:
  --token <string>      SiYuan API token (or set SIYUAN_TOKEN)

Options:
  --baseUrl <string>    SiYuan base URL (or SIYUAN_BASE_URL; default: http://127.0.0.1:6806)
  --port, -p <number>   HTTP server port (or PORT; default: 3000)
  --tool-prefix <string>  Prefix every advertised tool name (or MCP_TOOL_PREFIX)
  --name <string>       Server name reported to clients (or MCP_SERVER_NAME)
  --help, -h            Show this help message

Environment variables:
  SIYUAN_TOKEN          SiYuan API token. Preferred for container deployments,
                        since it keeps the token out of the process arguments.
  SIYUAN_BASE_URL       SiYuan base URL
  PORT                  HTTP server port
  MCP_TOOL_PREFIX       Tool-name prefix
  MCP_SERVER_NAME       Server name reported to clients
  TASKS_AV_ID           Optional. Serve a task-list web page for this database at /tasks
  TASKS_VIEW_ID         Required with TASKS_AV_ID: an unfiltered view of that database
  MCP_AUTH_MODE         off (default) | log | enforce. Authentication for /mcp and the task API
  MCP_TOKENS_FILE       Lines of "label scope sha256hex"; scope mcp, tasks, mcp,tasks or browser
  MCP_ALLOWED_ORIGINS   Browser origins allowed to call /mcp when authentication is not off
  MCP_ASSERTION_HEADER, MCP_ASSERTION_ISSUER, MCP_ASSERTION_AUDIENCE, MCP_ASSERTION_JWKS_URL
                        Optional. Accept a signed assertion from an identity-aware proxy

Command-line flags take precedence over environment variables.

About --tool-prefix:
  Run two instances against two workspaces and both advertise identical tool
  names by default, so a client with both connectors enabled is choosing
  between same-named tools that write to different places — and choosing wrong
  is silent. A prefix makes the names distinct: 'tvhsop' advertises
  tvhsop_update_block. Once set, calls MUST use the prefixed name; an
  unprefixed call is rejected rather than quietly accepted.

Example:
  node http.js --token YOUR_API_TOKEN
  node http.js --token YOUR_API_TOKEN --port 3000
  node http.js --token YOUR_API_TOKEN --baseUrl http://192.168.1.100:6806 --port 8080

Endpoints:
  GET  /mcp    - Establish SSE connection
  POST /mcp    - Send JSON-RPC message
  DELETE /mcp  - Close session
  GET  /tasks  - Task-list page (only when TASKS_AV_ID is set; authentication is
                 off unless MCP_AUTH_MODE says otherwise: see the README)
  `);
}

/** MCP 请求体上限：远大于正常的批量写入 */
const MAX_BODY_BYTES = 32 * 1024 * 1024;

class BodyTooLarge extends Error {}

/** 请求体不是有效的 UTF-8 JSON */
class BadBody extends Error {
  constructor(readonly reason: Error) {
    super('Parse error');
  }
}

// ignoreBOM：保留 BOM，与之前一样交给 JSON.parse 处理
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

/**
 * 解析请求体
 */
async function parseRequestBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    // 超限后继续读但不保存，这样调用方能收到 413 而不是连接被重置
    const received = new BodyBuffer(MAX_BODY_BYTES);
    req.on('data', (chunk: Buffer) => received.add(chunk));
    req.on('end', () => {
      if (received.tooLarge) {
        reject(new BodyTooLarge());
        return;
      }
      try {
        // 全部收完再解码一次：多字节字符可能跨两个分块
        const body = utf8.decode(received.bytes());
        resolve(body ? JSON.parse(body) : undefined);
      } catch (error) {
        reject(new BadBody(error as Error));
      }
    });
    req.on('error', reject);
  });
}

/**
 * 主函数
 */
async function main() {
  const config = parseArgs();

  // 命令行参数优先，其次环境变量。容器部署时使用环境变量可避免令牌出现在进程参数中
  const token = config.token || process.env.SIYUAN_TOKEN;
  const baseUrl = config.baseUrl || process.env.SIYUAN_BASE_URL || 'http://127.0.0.1:6806';
  const envPort = process.env.PORT ? parseInt(process.env.PORT, 10) : undefined;
  const toolPrefix = config.toolPrefix || process.env.MCP_TOOL_PREFIX;
  const name = config.name || process.env.MCP_SERVER_NAME || 'siyuan-mcp-server-http';

  // 验证必需参数
  if (!token) {
    console.error('Error: a token is required (pass --token or set SIYUAN_TOKEN)\n');
    printHelp();
    process.exit(1);
  }

  const serverConfig: ServerConfig = {
    token,
    baseUrl,
    name,
    version: '0.1.0',
    toolPrefix,
  };

  const port = config.port || envPort || 3000;

  // 每个会话一个 transport + Server 实例。
  //
  // 之前的实现共用单个 transport 并只 connect 一次，结果是服务器只接受第一个
  // 客户端：第二次 initialize 会返回 "Server already initialized"，必须重启进程
  // 才能换一个客户端连接。对于多客户端共享的 MCP 端点来说这是不可用的。
  const sessions = new Map<string, StreamableHTTPServerTransport>();
  // 认证开启时：每个会话归属于打开它的调用方
  const owners = new Map<string, string>();

  // 仅用于启动期日志和工具计数
  const bootstrapLogger = new SiyuanMCPServer(serverConfig).getLogger();

  // MCP_AUTH_MODE=off（默认）时为 undefined，请求处理与没有认证代码时完全一致
  let auth: AuthGate | undefined;
  try {
    auth = createAuth(process.env, (m) => bootstrapLogger.info(m));
  } catch (error) {
    console.error(`Error: ${error instanceof Error ? error.message : error}`);
    process.exit(1);
  }

  async function createSession(owner?: string): Promise<StreamableHTTPServerTransport> {
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: async (id: string) => {
        sessions.set(id, transport);
        if (owner !== undefined) owners.set(id, owner);
        // 会话 ID 会作为请求头出现，认证开启时不写进日志
        bootstrapLogger.info(`Session initialized: ${auth ? '' : `${id} `}(active: ${sessions.size})`);
      },
      onsessionclosed: async (id: string) => {
        sessions.delete(id);
        owners.delete(id);
        bootstrapLogger.info(`Session closed: ${auth ? '' : `${id} `}(active: ${sessions.size})`);
      },
    });

    transport.onclose = () => {
      if (transport.sessionId) {
        sessions.delete(transport.sessionId);
        owners.delete(transport.sessionId);
      }
    };

    // 每个会话都需要自己的 Server 实例：一个 Server 只能绑定一个 transport
    const sessionServer = new SiyuanMCPServer(serverConfig);
    await sessionServer.getMCPServer().connect(transport);
    return transport;
  }

  const logger = bootstrapLogger;

  // 可选的任务网页：只有设置了 TASKS_AV_ID 才启用，同一镜像的其它实例默认没有 /tasks
  const tasksAv = process.env.TASKS_AV_ID?.trim();
  const tasksView = process.env.TASKS_VIEW_ID?.trim();
  if (tasksAv && !tasksView) {
    console.error('Error: TASKS_AV_ID is set but TASKS_VIEW_ID is not. Set it to an unfiltered view of the task database.');
    process.exit(1);
  }
  const tasks = tasksAv
    ? new TasksService(new SiyuanTools({ token, baseUrl }), { avID: tasksAv, viewID: tasksView! })
    : undefined;

  // 创建 HTTP 服务器
  const httpServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    // /tasks 先于 CORS 处理：任务页不发送 CORS 头，跨源写入的预检因此必然失败
    if (tasks && (await handleTasksRequest(tasks, req, res, (m) => logger.error(m), auth))) {
      return;
    }

    // 设置 CORS 头
    if (auth) {
      auth.cors(req, res);
    } else {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Mcp-Session-Id');
    }

    // 处理 OPTIONS 预检请求
    if (req.method === 'OPTIONS') {
      if (auth && !auth.preflight(req, res)) return;
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      // 认证在读请求体和查会话之前
      let identity: string | undefined;
      if (auth && (req.url ?? '').split('?')[0] === '/mcp') {
        const named = req.headers['mcp-session-id'] as string | undefined;
        const decision = await auth.check(
          req,
          res,
          { name: '/mcp', scope: 'mcp' },
          named ? owners.get(named) : undefined
        );
        if (!decision.allowed) return;
        identity = decision.identity;
      }

      // 只处理 /mcp 路径
      if (req.url !== '/mcp') {
        res.writeHead(404);
        res.end('Not Found');
        return;
      }

      // 解析请求体（对于 POST 请求）
      const parsedBody = req.method === 'POST' ? await parseRequestBody(req) : undefined;

      const sessionId = req.headers['mcp-session-id'] as string | undefined;

      let transport: StreamableHTTPServerTransport | undefined;
      if (sessionId) {
        transport = sessions.get(sessionId);
        if (!transport) {
          res.writeHead(404, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              error: { code: -32001, message: 'Session not found or expired' },
              id: null,
            })
          );
          return;
        }
      } else if (isInitializeRequest(parsedBody)) {
        // 新客户端：为其建立独立会话
        transport = await createSession(identity);
      } else {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            error: {
              code: -32000,
              message: 'Bad Request: Mcp-Session-Id header is required for non-initialize requests',
            },
            id: null,
          })
        );
        return;
      }

      await transport.handleRequest(req, res, parsedBody);
    } catch (error) {
      if (error instanceof BodyTooLarge) {
        res.writeHead(413, { 'Content-Type': 'application/json', Connection: 'close' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            error: { code: -32000, message: 'Request body too large.' },
            id: null,
          })
        );
        return;
      }
      // 解析错误会引用请求体内容，认证开启时只记录错误类型
      const cause = error instanceof BadBody ? error.reason : error;
      logger.error(`Request error: ${auth ? (cause as Error)?.name : cause}`);
      // 回应内容固定：细节只进日志
      if (!res.headersSent) {
        if (error instanceof BadBody) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'Parse error' }, id: null })
          );
        } else {
          res.writeHead(500);
          res.end('Internal Server Error');
        }
      }
    }
  });

  // 启动服务器
  httpServer.listen(port, () => {
    console.log(`
✅ SiYuan MCP Server (HTTP/SSE) is running!

Server Info:
  - Name: ${serverConfig.name}
  - Port: ${port}
  - Endpoint: http://localhost:${port}/mcp
  - SiYuan Base URL: ${serverConfig.baseUrl}
  - Tool prefix: ${serverConfig.toolPrefix ? `${serverConfig.toolPrefix} (unprefixed calls are rejected)` : '(none)'}
  - Task page: ${tasks ? `http://localhost:${port}/tasks` : '(off; set TASKS_AV_ID and TASKS_VIEW_ID)'}

Available Methods:
  - GET  http://localhost:${port}/mcp - Establish SSE connection
  - POST http://localhost:${port}/mcp - Send JSON-RPC message
  - DELETE http://localhost:${port}/mcp - Close session

Example:
  curl -X POST http://localhost:${port}/mcp \\
    -H "Content-Type: application/json" \\
    -d '{"jsonrpc":"2.0","method":"initialize","id":1,"params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"test","version":"1.0"}}}'

Press Ctrl+C to stop the server.
    `);
  });

  // 优雅关闭
  process.on('SIGINT', async () => {
    console.log('\nShutting down server...');
    httpServer.close();
    await Promise.allSettled([...sessions.values()].map((t) => t.close()));
    sessions.clear();
    process.exit(0);
  });
}

// 错误处理
process.on('unhandledRejection', (error) => {
  console.error('Unhandled rejection:', error);
  process.exit(1);
});

// 启动服务器
main().catch((error) => {
  console.error('Fatal error:', error);
  process.exit(1);
});
