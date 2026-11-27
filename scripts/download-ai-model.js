/**
 * FALCÓ — Script per pre-descarregar el model IA NER en local dins de `models/`
 * Executa: `npm run download-model` (o durant el build de Docker amb --build-arg PRELOAD_AI_MODEL=true)
 * Un cop descarregat, FALCÓ serveix el model des del propi servidor Node/Docker (100% intranet offline).
 */
const fs = require('fs');
const path = require('path');

const MODEL_ID = 'Xenova/bert-base-multilingual-cased-ner-hrl';
const BASE_URL = `https://huggingface.co/${MODEL_ID}/resolve/main`;
const TARGET_DIR = path.join(__dirname, '..', 'models', MODEL_ID);

const FILES = [
  'config.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'special_tokens_map.json',
  'onnx/model_quantized.onnx'
];

async function downloadFile(relPath) {
  const url = `${BASE_URL}/${relPath}`;
  const dest = path.join(TARGET_DIR, relPath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });

  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) {
    console.log(`  [OK ja existeix] ${relPath}`);
    return;
  }

  console.log(`  [Descarregant] ${relPath} ...`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`Error HTTP ${res.status} descarregant ${url}`);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(dest, buf);
  console.log(`  [Desat] ${relPath} (${(buf.length / (1024 * 1024)).toFixed(2)} MB)`);
}

(async () => {
  console.log(`Preparant model IA local ${MODEL_ID} a ${TARGET_DIR}`);
  for (const f of FILES) {
    await downloadFile(f);
  }
  console.log('Model IA local llest per a ús 100% offline/intranet!');
})().catch((err) => {
  console.error('Error descarregant el model IA:', err);
  process.exit(1);
});
