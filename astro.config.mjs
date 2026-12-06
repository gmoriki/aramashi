import { defineConfig } from 'astro/config';

/**
 * ローカル dev / preview サーバーでも public/_headers と同等の UTF-8 Content-Type を返す。
 * 後段の静的配信ミドルウェア（sirv 等）が Content-Type を上書きしても charset=utf-8 を保持し、
 * /llms.txt・/llms-full.txt・/md/* がブラウザ直開き時に文字化けするのを防ぐ。
 */
function resolveUtf8ContentType(pathname) {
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

function utf8TextHeadersPlugin() {
  const applyHeaders = (req, res, next) => {
    const pathname = (req.url || '/').split('?')[0];
    const forcedType = resolveUtf8ContentType(pathname);
    if (forcedType) {
      const origSetHeader = res.setHeader.bind(res);
      const origWriteHead = res.writeHead.bind(res);
      res.setHeader = (name, value) => {
        if (String(name).toLowerCase() === 'content-type') {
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
        return msg !== undefined ? origWriteHead(statusCode, msg, hdrs) : origWriteHead(statusCode, hdrs);
      };
      origSetHeader('Content-Type', forcedType);
      if (pathname !== '/sitemap.xml') {
        origSetHeader('Access-Control-Allow-Origin', '*');
      }
    }
    next();
  };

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

export default defineConfig({
  output: 'static',
  site: process.env.SITE_URL || 'https://aramashi.app',
  base: process.env.BASE_PATH || '/',
  devToolbar: {
    enabled: false,
  },
  build: {
    format: 'directory',
  },
  server: {
    host: true,
    port: 4321,
    allowedHosts: true,
  },
  vite: {
    plugins: [utf8TextHeadersPlugin()],
    server: {
      allowedHosts: true,
    },
  },
});
