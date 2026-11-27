/**
 * FALCÓ v1.0 — Servidor HTTP lleuger en Node.js (0 dependències externes)
 * - Serveix l'aplicació estàtica (HTML/CSS/JS/lib/models) amb protecció contra path traversal
 * - `/healthz`: healthcheck per a Docker / orquestradors
 * - `/api/capabilities`: informa de Ghostscript i de si el model IA local és pre-descarregat
 * - `POST /api/optimize-pdf`: optimització vectorial segura amb Ghostscript (conserva text seleccionable)
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '0.0.0.0';
const ROOT_DIR = path.resolve(__dirname);
const ROOT_PREFIX = ROOT_DIR.endsWith(path.sep) ? ROOT_DIR : ROOT_DIR + path.sep;
const MAX_UPLOAD_BYTES = 250 * 1024 * 1024; // 250 MB
const GS_TIMEOUT_MS = 120 * 1000; // 2 minuts màxim per expedient

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.gz': 'application/gzip',
  '.txt': 'text/plain; charset=utf-8'
};

const ALLOWED_TOP_ENTRIES = new Set([
  'index.html',
  'falco_icon.png',
  'falco_icon.ico',
  'ajuntament_logo.png',
  'css',
  'js',
  'lib',
  'models'
]);

const GS_PROFILES = {
  screen: '/screen',    // ~72-100 DPI · Màxima compressió (seu electrònica)
  ebook: '/ebook',      // ~150 DPI · Equilibrat (correu / pantalla)
  printer: '/printer'   // ~300 DPI · Alta qualitat optimitzada
};

function detectGhostscriptBinary() {
  const candidates = [];
  if (process.env.GS_PATH) candidates.push(process.env.GS_PATH);

  if (process.platform === 'win32') {
    candidates.push('gswin64c', 'gswin32c', 'gs');
    // A Windows, Ghostscript s'instal·la normalment a C:\Program Files\gs\gsXX.XX\bin\ sense afegir-se al PATH
    const programDirs = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
    for (const base of programDirs) {
      const gsRoot = path.join(base, 'gs');
      try {
        if (fs.existsSync(gsRoot)) {
          const versions = fs.readdirSync(gsRoot).sort().reverse();
          for (const verDir of versions) {
            const binDir = path.join(gsRoot, verDir, 'bin');
            candidates.push(path.join(binDir, 'gswin64c.exe'), path.join(binDir, 'gswin32c.exe'));
          }
        }
      } catch (_e) {}
    }
  } else {
    candidates.push('gs');
  }

  for (const bin of candidates) {
    try {
      const probe = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 3000 });
      if (probe.status === 0 && probe.stdout) {
        return { bin, version: probe.stdout.trim() };
      }
    } catch (_e) {
      // Provem el següent candidat
    }
  }
  return null;
}

const GS_INFO = detectGhostscriptBinary();

function hasLocalAiModel() {
  const cfgPath = path.join(ROOT_DIR, 'models', 'Xenova', 'bert-base-multilingual-cased-ner-hrl', 'config.json');
  return fs.existsSync(cfgPath);
}

function hasLocalTransformers() {
  return fs.existsSync(path.join(ROOT_DIR, 'lib', 'transformers', 'transformers.min.js'));
}

function hasLocalTesseract() {
  return fs.existsSync(path.join(ROOT_DIR, 'lib', 'tesseract', 'tesseract.min.js'));
}

function sendJson(res, statusCode, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function readRequestBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    };

    req.on('data', (chunk) => {
      if (settled) return;
      total += chunk.length;
      if (total > maxBytes) {
        fail(new Error('El PDF supera el límit màxim de 250 MB per optimitzar.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', fail);
  });
}

function optimizeWithGhostscript(inputBuffer, profileKey = 'ebook', grayscale = false) {
  return new Promise((resolve, reject) => {
    if (!GS_INFO) {
      reject(new Error('Ghostscript no està instal·lat en aquest servidor.'));
      return;
    }

    // Validació bàsica de signatura màgica PDF (%PDF-)
    if (inputBuffer.length < 5 || inputBuffer.subarray(0, 5).toString('ascii') !== '%PDF-') {
      reject(new Error('El fitxer enviat no té una capçalera PDF vàlida.'));
      return;
    }

    const pdfSettings = GS_PROFILES[profileKey] || GS_PROFILES.ebook;
    const token = crypto.randomBytes(12).toString('hex');
    const tmpIn = path.join(os.tmpdir(), `falco_in_${token}.pdf`);
    const tmpOut = path.join(os.tmpdir(), `falco_out_${token}.pdf`);
    let settled = false;

    const cleanup = () => {
      try { if (fs.existsSync(tmpIn)) fs.unlinkSync(tmpIn); } catch (_e) {}
      try { if (fs.existsSync(tmpOut)) fs.unlinkSync(tmpOut); } catch (_e) {}
    };

    const done = (err, buf) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cleanup();
      if (err) reject(err);
      else resolve(buf);
    };

    try {
      fs.writeFileSync(tmpIn, inputBuffer);
    } catch (err) {
      cleanup();
      reject(err);
      return;
    }

    const args = [
      '-sDEVICE=pdfwrite',
      '-dCompatibilityLevel=1.5',
      `-dPDFSETTINGS=${pdfSettings}`,
      '-dNOPAUSE',
      '-dQUIET',
      '-dBATCH',
      '-dSAFER',
      '-dDetectDuplicateImages=true',
      '-dCompressFonts=true',
      '-dSubsetFonts=true',
      '-dAutoRotatePages=/None'
    ];

    if (grayscale) {
      args.push(
        '-sColorConversionStrategy=Gray',
        '-dProcessColorModel=/DeviceGray'
      );
    }

    args.push(`-sOutputFile=${tmpOut}`, tmpIn);

    const proc = spawn(GS_INFO.bin, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderrText = '';
    proc.stderr.on('data', (d) => {
      if (stderrText.length < 4000) stderrText += d.toString();
    });

    const timer = setTimeout(() => {
      try { proc.kill('SIGKILL'); } catch (_e) {}
      done(new Error("Ghostscript ha excedit el temps màxim d'espera (120 s)."));
    }, GS_TIMEOUT_MS);

    proc.on('error', (err) => done(err));

    proc.on('close', (code) => {
      if (code !== 0 || !fs.existsSync(tmpOut)) {
        done(new Error(`Ghostscript ha fallat (codi ${code}): ${stderrText.trim() || 'error desconegut'}`));
        return;
      }
      try {
        const outBuf = fs.readFileSync(tmpOut);
        done(null, outBuf);
      } catch (err) {
        done(err);
      }
    });
  });
}

const server = http.createServer(async (req, res) => {
  let parsedUrl;
  let pathname;
  try {
    parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    pathname = decodeURIComponent(parsedUrl.pathname);
  } catch (_e) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  // Healthcheck per a Docker / Kubernetes
  if (req.method === 'GET' && pathname === '/healthz') {
    sendJson(res, 200, { status: 'ok', version: '1.0.0' });
    return;
  }

  // Capacitats del servidor
  if (req.method === 'GET' && pathname === '/api/capabilities') {
    sendJson(res, 200, {
      version: '1.0.0',
      ghostscript: Boolean(GS_INFO),
      ghostscriptVersion: GS_INFO ? GS_INFO.version : null,
      localAiModel: hasLocalAiModel(),
      localTransformers: hasLocalTransformers(),
      localTesseract: hasLocalTesseract()
    });
    return;
  }

  // Optimització vectorial de PDF amb Ghostscript
  if (req.method === 'POST' && pathname === '/api/optimize-pdf') {
    if (!GS_INFO) {
      sendJson(res, 503, { error: 'Ghostscript no disponible en aquest entorn. Arrenca amb Docker o instal·la Ghostscript.' });
      return;
    }

    try {
      const profile = parsedUrl.searchParams.get('profile') || 'ebook';
      const grayscale = parsedUrl.searchParams.get('grayscale') === '1';
      const inputBuffer = await readRequestBody(req, MAX_UPLOAD_BYTES);

      if (!inputBuffer.length) {
        sendJson(res, 400, { error: 'Cos del PDF buit.' });
        return;
      }

      const optimizedBuffer = await optimizeWithGhostscript(inputBuffer, profile, grayscale);
      const finalBuffer = optimizedBuffer.length < inputBuffer.length ? optimizedBuffer : inputBuffer;

      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Content-Length': finalBuffer.length,
        'X-Original-Size': String(inputBuffer.length),
        'X-Optimized-Size': String(finalBuffer.length),
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store'
      });
      res.end(finalBuffer);
    } catch (err) {
      console.error('Error optimitzant PDF amb Ghostscript:', err);
      sendJson(res, 500, { error: err.message || 'Error intern optimitzant el PDF.' });
    }
    return;
  }

  // Fitxers estàtics
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  const cleanRel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const topSegment = cleanRel.split('/')[0];

  if (!ALLOWED_TOP_ENTRIES.has(topSegment)) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
    return;
  }

  const filePath = path.resolve(ROOT_DIR, cleanRel);
  if (filePath !== ROOT_DIR && !filePath.startsWith(ROOT_PREFIX)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';

    const isHeavyStatic = topSegment === 'lib' || topSegment === 'models' || ext === '.png' || ext === '.ico';
    res.writeHead(200, {
      'Content-Type': contentType,
      'Content-Length': stats.size,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Cache-Control': isHeavyStatic ? 'public, max-age=604800' : 'no-cache'
    });

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
  });
});

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    const gsLabel = GS_INFO ? `Ghostscript ${GS_INFO.version} ACTIU` : 'Ghostscript NO detectat (mode navegador)';
    const aiLabel = (hasLocalAiModel() && hasLocalTransformers())
      ? 'IA NER + WASM 100% locals (0 consultes externes)'
      : (hasLocalAiModel() ? 'Model IA local ACTIU' : 'Model IA sota demanda');
    const ocrLabel = hasLocalTesseract() ? 'OCR local ACTIU' : 'OCR sota demanda';
    console.log(`FALCÓ v1.0 disponible a http://localhost:${PORT} · ${gsLabel} · ${aiLabel} · ${ocrLabel}`);
  });

  // Tancament net en Docker / Dokploy quan arriba SIGTERM o SIGINT
  const shutdown = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = { server, detectGhostscriptBinary };
