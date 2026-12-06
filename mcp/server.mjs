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

import { AramashiStore } from './core.mjs';
import { handleMcpJsonRpc } from './engine.mjs';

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

function sendError(id, code, message, data) {
  const err = { code, message };
  if (data !== undefined) err.data = data;
  sendMessage({ jsonrpc: '2.0', id, error: err });
}

async function handleRequest(msg) {
  const response = await handleMcpJsonRpc(msg, store);
  if (response !== null) {
    sendMessage(response);
  }
}

// Dual framing parser: supports newline-delimited JSON-RPC (standard MCP stdio) and Content-Length framing
let buffer = Buffer.alloc(0);

function processBuffer() {
  while (buffer.length > 0) {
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
