/**
 * FALCÓ — Web Worker per a IA NER local (Transformers.js / ONNX WebAssembly)
 * Executa tota la inferència neuronal en un fil de CPU separat perquè
 * la interfície web NO es bloquegi MAI (0 ms de congelació).
 */
const MODEL_ID = 'Xenova/bert-base-multilingual-cased-ner-hrl';
const TRANSFORMERS_CDN = 'https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2';

let nerPipeline = null;
const resultCache = new Map(); // Caché per text idèntic (molt útil en còpies empresa/perceptor)

function normalizeAllCapsForNer(text) {
  return String(text || '').replace(/\b[A-ZÀÁÈÉÍÏÒÓÚÜÇÑ]{2,}(?:\s+[A-ZÀÁÈÉÍÏÒÓÚÜÇÑ]{2,})+\b/g, (seq) => {
    return seq
      .split(/\s+/)
      .map(w => (w.length <= 2 ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
      .join(' ');
  });
}

async function ensurePipeline(origin) {
  if (nerPipeline) return nerPipeline;

  self.postMessage({
    type: 'progress',
    phase: 'wasm',
    pct: 10,
    busy: true,
    message: 'Pas 1/3 · Carregant motor IA WebAssembly...'
  });

  // Comprovem si el servidor FALCÓ serveix Transformers.js + ONNX WASM en local (0 consultes externes)
  const localTransformersUrl = `${origin}/lib/transformers/transformers.min.js`;
  let hasLocalTransformers = false;
  try {
    const probeTf = await fetch(localTransformersUrl, { method: 'HEAD' });
    hasLocalTransformers = probeTf.ok;
  } catch (_e) {
    hasLocalTransformers = false;
  }

  const { pipeline, env } = await import(hasLocalTransformers ? localTransformersUrl : TRANSFORMERS_CDN);

  if (hasLocalTransformers && env.backends && env.backends.onnx && env.backends.onnx.wasm) {
    env.backends.onnx.wasm.wasmPaths = `${origin}/lib/transformers/`;
  }

  let hasLocalModel = false;
  try {
    const probe = await fetch(`${origin}/models/${MODEL_ID}/config.json`, { method: 'HEAD' });
    hasLocalModel = probe.ok;
  } catch (_e) {
    hasLocalModel = false;
  }

  // L'API Cache Storage del navegador només està disponible en contextos segurs (HTTPS o localhost).
  // Si s'accedeix via http://IP:port (p. ex. Dokploy sense domini), la desactivem per evitar errors.
  let canUseBrowserCache = false;
  if (typeof self.caches !== 'undefined') {
    try {
      await self.caches.open('transformers-cache');
      canUseBrowserCache = true;
    } catch (_e) {
      canUseBrowserCache = false;
    }
  }

  if (hasLocalModel) {
    env.localModelPath = `${origin}/models/`;
    env.allowLocalModels = true;
    env.allowRemoteModels = false;
    env.useBrowserCache = canUseBrowserCache;
    self.postMessage({
      type: 'progress',
      phase: 'model',
      pct: 15,
      busy: true,
      message: 'Pas 2/3 · Carregant model IA des del servidor...'
    });
  } else {
    env.allowLocalModels = false;
    env.allowRemoteModels = true;
    env.useBrowserCache = canUseBrowserCache;
    self.postMessage({
      type: 'progress',
      phase: 'model',
      pct: 15,
      busy: true,
      message: 'Pas 2/3 · Descarregant model IA local...'
    });
  }

  const actionVerb = hasLocalModel ? 'Carregant model IA' : 'Descarregant model IA';
  nerPipeline = await pipeline('token-classification', MODEL_ID, {
    quantized: true,
    progress_callback: (info) => {
      if (!info) return;
      const isOnnx = Boolean(info.file && info.file.endsWith('.onnx'));
      if (info.status === 'progress' && typeof info.progress === 'number') {
        const rawPct = Math.round(info.progress);
        if (!isOnnx) {
          self.postMessage({
            type: 'progress',
            phase: 'model',
            pct: 18,
            busy: true,
            message: 'Pas 2/3 · Carregant diccionari i configuració IA...'
          });
        } else if (rawPct >= 99) {
          self.postMessage({
            type: 'progress',
            phase: 'init',
            pct: 100,
            busy: true,
            message: 'Pas 2/3 · Inicialitzant xarxa neuronal IA en memòria...'
          });
        } else {
          const scaledPct = Math.round(20 + rawPct * 0.78);
          self.postMessage({
            type: 'progress',
            phase: 'model',
            pct: scaledPct,
            busy: false,
            message: `Pas 2/3 · ${actionVerb} (${rawPct}%)...`
          });
        }
      } else if (info.status === 'done' && isOnnx) {
        // Just quan acaba de baixar el fitxer .onnx, ONNX Runtime compila el model en RAM (2-6 s)
        self.postMessage({
          type: 'progress',
          phase: 'init',
          pct: 100,
          busy: true,
          message: 'Pas 2/3 · Inicialitzant xarxa neuronal IA en memòria...'
        });
      }
    }
  });

  self.postMessage({
    type: 'progress',
    phase: 'ready',
    pct: 100,
    busy: true,
    message: 'Pas 3/3 · Model IA llest! Processant pàgines...'
  });
  return nerPipeline;
}

self.addEventListener('message', async (e) => {
  const { id, type, fullText, allowedTypes, origin } = e.data || {};
  if (type !== 'detect') return;

  try {
    const pipe = await ensurePipeline(origin || self.location.origin);
    const cleanText = normalizeAllCapsForNer(String(fullText || '').replace(/\s+/g, ' ').trim());
    if (!cleanText || !Array.isArray(allowedTypes) || allowedTypes.length === 0) {
      self.postMessage({ type: 'result', id, entities: [] });
      return;
    }

    const cacheKey = `${allowedTypes.slice().sort().join(',')}|${cleanText}`;
    if (resultCache.has(cacheKey)) {
      self.postMessage({ type: 'result', id, entities: resultCache.get(cacheKey) });
      return;
    }

    const chunks = [];
    const maxChunk = 900;
    let cursor = 0;
    while (cursor < cleanText.length) {
      let end = Math.min(cleanText.length, cursor + maxChunk);
      if (end < cleanText.length) {
        const lastSpace = cleanText.lastIndexOf(' ', end);
        if (lastSpace > cursor + 200) end = lastSpace;
      }
      chunks.push(cleanText.slice(cursor, end));
      cursor = end;
    }

    const entities = [];
    const allowedSet = new Set(allowedTypes);

    for (let c = 0; c < chunks.length; c++) {
      self.postMessage({
        type: 'progress',
        phase: 'infer',
        chunk: c + 1,
        totalChunks: chunks.length,
        pct: Math.round(((c + 1) / chunks.length) * 100),
        message: `Analitzant bloc ${c + 1}/${chunks.length} amb IA...`
      });
      const rawTokens = await pipe(chunks[c], { ignore_labels: ['O'] });
      let current = null;

      for (const tok of rawTokens) {
        const rawTag = tok.entity || '';
        const [prefix, entType] = rawTag.includes('-') ? rawTag.split('-') : ['B', rawTag];
        const word = tok.word || '';
        const isSubword = word.startsWith('##');
        const cleanPiece = isSubword ? word.slice(2) : word;

        if (!allowedSet.has(entType)) {
          if (current) {
            entities.push(current);
            current = null;
          }
          continue;
        }

        if (current && current.entity === entType && (prefix === 'I' || isSubword)) {
          current.text += isSubword ? cleanPiece : ` ${cleanPiece}`;
          current.score = Math.min(current.score, tok.score || 1);
        } else {
          if (current) entities.push(current);
          current = { entity: entType, text: cleanPiece, score: tok.score || 1 };
        }
      }
      if (current) entities.push(current);
    }

    const uniqueMap = new Map();
    for (const ent of entities) {
      const normalized = ent.text
        .replace(/\s+([.,;:!?'-])/g, '$1')
        .replace(/(['-])\s+/g, '$1')
        .trim();

      if (normalized.length < 3 || ent.score < 0.62) continue;

      const key = `${ent.entity}:${normalized.toLowerCase()}`;
      if (!uniqueMap.has(key)) {
        uniqueMap.set(key, { entity: ent.entity, text: normalized, score: ent.score });
      }
    }

    const finalEntities = Array.from(uniqueMap.values());
    if (resultCache.size > 60) resultCache.clear();
    resultCache.set(cacheKey, finalEntities);

    self.postMessage({ type: 'result', id, entities: finalEntities });
  } catch (err) {
    self.postMessage({ type: 'error', id, error: err && err.message ? err.message : String(err) });
  }
});
