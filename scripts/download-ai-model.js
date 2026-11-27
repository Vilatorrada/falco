/**
 * FALCÓ — Script per pre-descarregar TOTS els motors IA i OCR en local (0 consultes externes)
 * Executa: `npm run download-model` (o automàticament durant el `docker build` / Dokploy)
 *
 * Descarrega:
 *  1. Model IA NER multilingüe (català/castellà) -> `models/Xenova/bert-base-multilingual-cased-ner-hrl/`
 *  2. Motor `@xenova/transformers@2.17.2` + binaris ONNX WASM -> `lib/transformers/`
 *  3. Motor `tesseract.js@5.1.1` + core WASM + diccionaris `spa` i `cat` -> `lib/tesseract/`
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const MODEL_ID = 'Xenova/bert-base-multilingual-cased-ner-hrl';

const DOWNLOADS = [
  // 1. Model IA NER (~180 MB)
  ...([
    'config.json',
    'tokenizer.json',
    'tokenizer_config.json',
    'special_tokens_map.json',
    'onnx/model_quantized.onnx'
  ].map(rel => ({
    url: `https://huggingface.co/${MODEL_ID}/resolve/main/${rel}`,
    dest: path.join(ROOT, 'models', MODEL_ID, rel),
    label: `models/${rel}`
  }))),

  // 2. Transformers.js + binaris ONNX Runtime WASM (~39 MB)
  ...([
    'transformers.min.js',
    'ort-wasm.wasm',
    'ort-wasm-simd.wasm',
    'ort-wasm-threaded.wasm',
    'ort-wasm-simd-threaded.wasm'
  ].map(file => ({
    url: `https://cdn.jsdelivr.net/npm/@xenova/transformers@2.17.2/dist/${file}`,
    dest: path.join(ROOT, 'lib', 'transformers', file),
    label: `lib/transformers/${file}`
  }))),

  // 3. Tesseract.js v5 + Worker + Core WASM + idiomes català/castellà (~32 MB)
  {
    url: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
    dest: path.join(ROOT, 'lib', 'tesseract', 'tesseract.min.js'),
    label: 'lib/tesseract/tesseract.min.js'
  },
  {
    url: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',
    dest: path.join(ROOT, 'lib', 'tesseract', 'worker.min.js'),
    label: 'lib/tesseract/worker.min.js'
  },
  ...([
    'tesseract-core.wasm.js',
    'tesseract-core.wasm',
    'tesseract-core-simd.wasm.js',
    'tesseract-core-simd.wasm',
    'tesseract-core-lstm.wasm.js',
    'tesseract-core-lstm.wasm',
    'tesseract-core-simd-lstm.wasm.js',
    'tesseract-core-simd-lstm.wasm'
  ].map(file => ({
    url: `https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.0/${file}`,
    dest: path.join(ROOT, 'lib', 'tesseract', 'core', file),
    label: `lib/tesseract/core/${file}`
  }))),
  {
    url: 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/spa@1.0.0/4.0.0_best_int/spa.traineddata.gz',
    dest: path.join(ROOT, 'lib', 'tesseract', 'lang', 'spa.traineddata.gz'),
    label: 'lib/tesseract/lang/spa.traineddata.gz'
  },
  {
    url: 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/cat@1.0.0/4.0.0_best_int/cat.traineddata.gz',
    dest: path.join(ROOT, 'lib', 'tesseract', 'lang', 'cat.traineddata.gz'),
    label: 'lib/tesseract/lang/cat.traineddata.gz'
  }
];

async function downloadFile({ url, dest, label }) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });

  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
    console.log(`  [OK ja existeix] ${label}`);
    return;
  }

  console.log(`  [Descarregant] ${label} ...`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`Error HTTP ${res.status} descarregant ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, buf);
  console.log(`  [Desat] ${label} (${(buf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

(async () => {
  console.log(`Preparant paquet 100% offline de FALCÓ (IA NER + Transformers WASM + Tesseract OCR)...`);
  for (const item of DOWNLOADS) {
    await downloadFile(item);
  }
  console.log('Paquet offline complet! FALCÓ funcionarà amb ZERO consultes externes.');
})().catch((err) => {
  console.error('Error descarregant dependències offline:', err);
  process.exit(1);
});
