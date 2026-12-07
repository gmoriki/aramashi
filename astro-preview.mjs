import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { preview as vitePreview } from 'vite';

/**
 * ローカル dev / preview サーバーでも public/_headers と同等の UTF-8 Content-Type を返す。
 * 後段の静的配信ミドルウェア（sirv 等）が Content-Type を上書きしても charset=utf-8 を保持し、
 * /llms.txt・/llms-full.txt・/md/* がブラウザ直開き時に文字化けするのを防ぐ。
 */
export function resolveUtf8ContentType(pathname) {
  if (
    pathname === '/llms.txt' ||
    pathname === '/llms-full.txt' ||
    (pathname.startsWith('/md/') && pathname.endsWith('.md'))
  ) {
    return 'text/plain; charset=utf-8';
  }
  if (pathname.startsWith('/api/v1/') && pathname.endsWith('.json')) {
    return 'application/json; charset=utf-8';
  }
  if (pathname === '/feed.xml') {
    return 'application/atom+xml; charset=utf-8';
  }
  if (pathname === '/manifest.webmanifest') {
    return 'application/manifest+json; charset=utf-8';
  }
  if (pathname === '/sitemap.xml') {
    return 'application/xml; charset=utf-8';
  }
  return null;
}

export function createUtf8HeadersMiddleware() {
  return (req, res, next) => {
    const pathname = (req.url || '/').split('?')[0];
    const forcedType = resolveUtf8ContentType(pathname);
    if (forcedType) {
      const origSetHeader = res.setHeader.bind(res);
      const origWriteHead = res.writeHead.bind(res);
      res.setHeader = (name, value) => {
        if (String(name).toLowerCase() === 'content-type' && res.statusCode < 400) {
          return origSetHeader(name, forcedType);
        }
        return origSetHeader(name, value);
      };
      res.writeHead = (statusCode, statusMessage, headers) => {
        let msg = statusMessage;
        let hdrs = headers;
        if (typeof statusMessage === 'object' && statusMessage !== null) {
          hdrs = statusMessage;
          msg = undefined;
        }
        if (statusCode < 400) {
          if (hdrs) {
            const nextHdrs = { ...hdrs };
            for (const k of Object.keys(nextHdrs)) {
              if (k.toLowerCase() === 'content-type') delete nextHdrs[k];
            }
            nextHdrs['Content-Type'] = forcedType;
            hdrs = nextHdrs;
          } else {
            origSetHeader('Content-Type', forcedType);
          }
        }
        return msg !== undefined ? origWriteHead(statusCode, msg, hdrs) : origWriteHead(statusCode, hdrs);
      };
      origSetHeader('Content-Type', forcedType);
      if (pathname !== '/sitemap.xml') {
        origSetHeader('Access-Control-Allow-Origin', '*');
      }
    }
    next();
  };
}

export function utf8TextHeadersPlugin() {
  const applyHeaders = createUtf8HeadersMiddleware();
  return {
    name: 'aramashi-utf8-text-headers',
    configureServer(server) {
      server.middlewares.use(applyHeaders);
    },
    configurePreviewServer(server) {
      server.middlewares.use(applyHeaders);
    },
  };
}

function toSafeFilePath(url) {
  try {
    return fileURLToPath(url);
  } catch (err) {
    if (err && err.code === 'ERR_INVALID_FILE_URL_PATH') return undefined;
    throw err;
  }
}

function createStaticFallbackPlugin(outDir) {
  const outDirHref = outDir.href.endsWith('/') ? outDir.href : `${outDir.href}/`;
  const errorPagePath = fileURLToPath(new URL('404.html', outDirHref));

  function handle404(_req, res) {
    res.statusCode = 404;
    if (fs.existsSync(errorPagePath)) {
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.end(fs.readFileSync(errorPagePath));
    } else {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end('Not Found');
    }
  }

  return {
    name: 'aramashi-static-preview-fallback',
    configurePreviewServer(server) {
      server.middlewares.use((_req, _res, next) => {
        for (const middleware of server.middlewares.stack) {
          if (middleware.handle && middleware.handle.name === 'vite404Middleware') {
            middleware.handle = handle404;
          }
        }
        next();
      });

      return () => {
        server.middlewares.use((req, res, next) => {
          const pathname = (req.url || '/').split('?')[0];
          try {
            decodeURI(pathname);
          } catch {
            res.statusCode = 400;
            res.end('Bad Request');
            return;
          }
          if (pathname.endsWith('/')) {
            const withoutSlash = pathname.slice(0, -1);
            const htmlPath = toSafeFilePath(new URL(`${withoutSlash.replace(/^\//, '')}.html`, outDirHref));
            if (htmlPath && fs.existsSync(htmlPath)) {
              req.url = `${withoutSlash}.html`;
              return next();
            }
          } else {
            const htmlPath = toSafeFilePath(new URL(`${pathname.replace(/^\//, '')}/index.html`, outDirHref));
            if (htmlPath && fs.existsSync(htmlPath)) {
              req.url = `${pathname}/index.html`;
              return next();
            }
          }
          next();
        });
      };
    },
  };
}

/**
 * Astro preview entrypoint:
 * Astro 7 の標準 static-preview-server は vite.plugins を除外するため、
 * preview 起動時のみこの entrypoint 経由で UTF-8 ヘッダーミドルウェアを適用する。
 */
export default async function startPreviewServer({
  outDir,
  host,
  port,
  base = '/',
  headers,
  allowedHosts,
  open,
  root,
}) {
  const outDirUrl = outDir instanceof URL ? outDir : new URL(String(outDir));
  const rootUrl = root instanceof URL ? root : new URL(String(root));
  const outDirPath = fileURLToPath(outDirUrl);
  if (!fs.existsSync(outDirPath)) {
    throw new Error(`[preview] The output directory ${outDirPath} does not exist. Did you run \`astro build\`?`);
  }

  // Astro の getResolvedHostForHttpServer は --host (true) を undefined へ変換するため、Vite 向けに true へ戻す
  const resolvedViteHost = host === undefined ? true : host;

  const previewServer = await vitePreview({
    configFile: false,
    base,
    appType: 'mpa',
    root: fileURLToPath(rootUrl),
    build: { outDir: outDirPath },
    preview: {
      host: resolvedViteHost,
      port,
      headers,
      allowedHosts,
      open,
    },
    plugins: [utf8TextHeadersPlugin(), createStaticFallbackPlugin(outDirUrl)],
  });

  const closed = () =>
    new Promise((resolve, reject) => {
      previewServer.httpServer.addListener('close', resolve);
      previewServer.httpServer.addListener('error', reject);
    });

  const address = previewServer.httpServer.address();
  const actualPort = address && typeof address === 'object' ? address.port : port;

  return {
    host,
    port: actualPort,
    urls: previewServer.resolvedUrls ?? { local: [], network: [] },
    closed,
    server: previewServer.httpServer,
    stop: previewServer.close.bind(previewServer),
  };
}
