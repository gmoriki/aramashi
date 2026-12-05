#!/usr/bin/env node
/**
 * あらまし（daigaku-watch）読み取り専用 MCP サーバー（外部npm依存ゼロ・Node.js標準モジュールのみ）
 *
 * 接続モード:
 *   - 既定（ローカル）: 同梱の public/api/v1/（未生成なら src/data/dataset.json）を読み込む
 *   - リモート: 環境変数 ARAMASHI_API_BASE="https://aramashi.app/api/v1" を指定すると公開JSONを取得・キャッシュする
 *
 * 通信仕様:
 *   - stdio 上の MCP JSON-RPC 2.0（改行区切りJSON / Content-Length ヘッダ形式の双方に対応）
 */

import { AramashiStore, RESOURCE_TEMPLATE_DEFINITIONS, TOOL_DEFINITIONS } from './core.mjs';

const SERVER_INFO = {
  name: 'aramashi-mcp',
  version: '1.0.0',
};

const SUPPORTED_PROTOCOLS = new Set(['2024-11-05', '2025-03-26', '2025-06-18']);
const store = new AramashiStore();

let useContentLengthFraming = false;

function sendMessage(msg) {
  const json = JSON.stringify(msg);
  if (useContentLengthFraming) {
    const len = Buffer.byteLength(json, 'utf-8');
    process.stdout.write(`Content-Length: ${len}\r\n\r\n${json}`);
  } else {
    process.stdout.write(`${json}\n`);
  }
}

function sendResult(id, result) {
  sendMessage({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  sendMessage({ jsonrpc: '2.0', id, error: err });
}

async function handleToolCall(name, args = {}) {
  switch (name) {
    case 'get_overview':
      return store.getOverview(args);
    case 'search_meetings':
      return store.searchMeetings(args);
    case 'get_meeting_detail':
      return store.getMeetingDetail(args);
    case 'get_theme_timeline':
      return store.getThemeTimeline(args);
    case 'list_action_items':
      return store.listActionItems(args);
    case 'compare_sessions':
      return store.compareSessions(args);
    case 'get_regulatory_updates':
      return store.getRegulatoryUpdates(args);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

async function handleRequest(msg) {
  const { id, method, params } = msg;

  // Notifications have no id and require no response
  if (id === undefined || id === null) {
    return;
  }

  try {
    if (method === 'initialize') {
      const requested = params?.protocolVersion;
      const protocolVersion = SUPPORTED_PROTOCOLS.has(requested) ? requested : '2024-11-05';
      sendResult(id, {
        protocolVersion,
        capabilities: {
          tools: {},
          resources: {},
        },
        serverInfo: SERVER_INFO,
        instructions:
          '「あらまし」は文部科学省・内閣府（CSTI）・内閣官房・財務省の審議会、国立国会図書館 WARP、および国会会議録の公開情報を構造化した非公式データです。回答時は公式URL（officialUrl / materialsUrl / minutesUrl / documents[].url）と必要に応じ sourceArchive を併記し、isAiSummary=true の項目は二次整理であることを踏まえて一次資料の確認を促してください。',
      });
      return;
    }

    if (method === 'ping') {
      sendResult(id, {});
      return;
    }

    if (method === 'tools/list') {
      sendResult(id, { tools: TOOL_DEFINITIONS });
      return;
    }

    if (method === 'tools/call') {
      const toolName = params?.name;
      const toolArgs = params?.arguments || {};
      try {
        const data = await handleToolCall(toolName, toolArgs);
        sendResult(id, {
          content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
          isError: false,
        });
      } catch (err) {
        sendResult(id, {
          content: [{ type: 'text', text: `Error: ${err?.message || String(err)}` }],
          isError: true,
        });
      }
      return;
    }

    if (method === 'resources/list') {
      const resources = await store.listResources();
      sendResult(id, { resources });
      return;
    }

    if (method === 'resources/templates/list') {
      sendResult(id, { resourceTemplates: RESOURCE_TEMPLATE_DEFINITIONS });
      return;
    }

    if (method === 'resources/read') {
      const uri = params?.uri || '';
      if (uri === 'aramashi://overview' || uri === 'aramashi://overview.json') {
        const data = await store.getOverview({ recentLimit: 12 });
        sendResult(id, {
          contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
        });
        return;
      }
      if (uri === 'aramashi://actions' || uri === 'aramashi://actions.json') {
        const data = await store.listActionItems({ limit: 60 });
        sendResult(id, {
          contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
        });
        return;
      }
      if (uri === 'aramashi://regulatory' || uri === 'aramashi://regulatory.json') {
        const data = await store.getRegulatoryUpdates();
        sendResult(id, {
          contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
        });
        return;
      }
      if (uri === 'aramashi://regulatory.md') {
        const md = await store.readMarkdownResource('regulatory.md');
        if (md === null) {
          sendError(id, -32602, `Resource not available: ${uri}`);
          return;
        }
        sendResult(id, { contents: [{ uri, mimeType: 'text/markdown', text: md }] });
        return;
      }
      const themeMatch = uri.match(/^aramashi:\/\/themes\/([a-z0-9-]+)\.md$/);
      if (themeMatch) {
        const md = await store.readMarkdownResource(`themes/${themeMatch[1]}.md`);
        if (md === null) {
          sendError(id, -32602, `Theme resource not found: ${uri}`);
          return;
        }
        sendResult(id, { contents: [{ uri, mimeType: 'text/markdown', text: md }] });
        return;
      }
      const meetingMdMatch = uri.match(/^aramashi:\/\/meetings\/([a-zA-Z0-9_-]+)\.md$/);
      if (meetingMdMatch) {
        const md = await store.readMarkdownResource(`meetings/${meetingMdMatch[1]}.md`);
        if (md === null) {
          sendError(id, -32602, `Meeting resource not found: ${uri}`);
          return;
        }
        sendResult(id, { contents: [{ uri, mimeType: 'text/markdown', text: md }] });
        return;
      }
      const meetingJsonMatch = uri.match(/^aramashi:\/\/meetings\/([a-zA-Z0-9_-]+)\.json$/);
      if (meetingJsonMatch) {
        const data = await store.getMeetingDetail({ meetingId: meetingJsonMatch[1] });
        if (!data.found) {
          sendError(id, -32602, `Meeting resource not found: ${uri}`);
          return;
        }
        sendResult(id, {
          contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(data, null, 2) }],
        });
        return;
      }
      sendError(id, -32602, `Unknown resource URI: ${uri}`);
      return;
    }

    sendError(id, -32601, `Method not found: ${method}`);
  } catch (err) {
    sendError(id, -32603, err?.message || 'Internal error');
  }
}

// Dual framing parser: supports newline-delimited JSON-RPC (standard MCP stdio) and Content-Length framing
let buffer = Buffer.alloc(0);

function processBuffer() {
  while (buffer.length > 0) {
    // Skip leading whitespace / blank lines
    let start = 0;
    while (start < buffer.length && (buffer[start] === 0x20 || buffer[start] === 0x09 || buffer[start] === 0x0d || buffer[start] === 0x0a)) {
      start += 1;
    }
    if (start > 0) {
      buffer = buffer.subarray(start);
    }
    if (buffer.length === 0) return;

    const headAscii = buffer.subarray(0, Math.min(32, buffer.length)).toString('ascii');
    if (/^Content-Length:/i.test(headAscii)) {
      useContentLengthFraming = true;
      const sepIdx = buffer.indexOf('\r\n\r\n');
      if (sepIdx === -1) return;
      const headerStr = buffer.subarray(0, sepIdx).toString('ascii');
      const m = headerStr.match(/Content-Length:\s*(\d+)/i);
      if (!m) {
        buffer = buffer.subarray(sepIdx + 4);
        continue;
      }
      const len = Number(m[1]);
      const bodyStart = sepIdx + 4;
      if (buffer.length < bodyStart + len) return;
      const bodyStr = buffer.subarray(bodyStart, bodyStart + len).toString('utf-8');
      buffer = buffer.subarray(bodyStart + len);
      dispatchRaw(bodyStr);
    } else {
      const nlIdx = buffer.indexOf(0x0a);
      if (nlIdx === -1) return;
      const lineStr = buffer.subarray(0, nlIdx).toString('utf-8').trim();
      buffer = buffer.subarray(nlIdx + 1);
      if (lineStr) dispatchRaw(lineStr);
    }
  }
}

function dispatchRaw(rawText) {
  let msg;
  try {
    msg = JSON.parse(rawText);
  } catch (err) {
    sendError(null, -32700, `Parse error: ${err?.message || 'invalid JSON'}`);
    return;
  }
  handleRequest(msg).catch((err) => {
    process.stderr.write(`[aramashi-mcp] unhandled error: ${err?.stack || err}\n`);
  });
}

process.stdin.on('data', (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  processBuffer();
});

process.stdin.on('error', (err) => {
  process.stderr.write(`[aramashi-mcp] stdin error: ${err?.message || err}\n`);
});
