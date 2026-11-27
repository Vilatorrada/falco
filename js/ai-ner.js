/**
 * FALCÓ — Client de l'IA Local al Navegador (executat dins d'un Web Worker separat)
 * La inferència corre a `js/ai-ner-worker.js` en segon pla: zero congelacions de UI!
 */
window.FalcoAiNer = (function () {
  let worker = null;
  let reqCounter = 1;
  const pending = new Map();
  let activeProgressCb = () => {};

  function ensureWorker() {
    if (window.location.protocol === 'file:') {
      throw new Error(
        "El motor d'IA WebAssembly requereix obrir FALCÓ via servidor local (Node / Docker, ex: http://localhost:3000) per polítiques de seguretat del navegador."
      );
    }
    if (worker) return worker;

    worker = new Worker('js/ai-ner-worker.js', { type: 'module' });
    worker.addEventListener('message', (e) => {
      const msg = e.data || {};
      if (msg.type === 'progress') {
        activeProgressCb(msg.pct, msg.message, msg);
      } else if (msg.type === 'result') {
        const entry = pending.get(msg.id);
        if (entry) {
          pending.delete(msg.id);
          entry.resolve(msg.entities || []);
        }
      } else if (msg.type === 'error') {
        const entry = pending.get(msg.id);
        if (entry) {
          pending.delete(msg.id);
          entry.reject(new Error(msg.error || 'Error al Web Worker d\'IA'));
        }
      }
    });

    worker.addEventListener('error', (err) => {
      const message = err && err.message ? err.message : 'Error inesperat al Web Worker d\'IA';
      for (const [, entry] of pending) entry.reject(new Error(message));
      pending.clear();
      worker = null;
    });

    return worker;
  }

  function detectEntities(fullText, allowedTypes = ['PER', 'LOC', 'ORG'], onProgress = () => {}) {
    const w = ensureWorker();
    activeProgressCb = onProgress;
    const id = reqCounter++;

    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      w.postMessage({
        type: 'detect',
        id,
        fullText,
        allowedTypes,
        origin: window.location.origin
      });
    });
  }

  return { detectEntities };
})();
