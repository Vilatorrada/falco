/**
 * FALCÓ — Gestió d'estat (documents PDF, seccions, pàgines, anonimització i projectes JSON)
 */
window.FalcoState = (function () {
  let items = [];
  let nextId = 1;

  function getItems() {
    return items;
  }

  function getPdfItems() {
    return items.filter(it => it.type === 'pdf');
  }

  function addPdfItem({ filename, title, arrayBuffer, pageCount, orientations }) {
    const selectedPages = Array.from({ length: pageCount }, (_, i) => i);
    const item = {
      id: nextId++,
      type: 'pdf',
      filename,
      title,
      arrayBuffer,
      pageCount,
      selectedPages,
      orientations,
      pageRotations: {}, // { [pageIdx0Based]: 90 | 180 | 270 } rotacions addicionals per pàgina
      redactions: {} // { [pageIdx0Based]: [{ x, y, w, h, label? }] } en coordenades normalitzades (0..1)
    };
    items.push(item);
    return item;
  }

  /**
   * Rota una caixa normalitzada (0..1) `deltaDeg` graus en sentit horari (90, 180, 270)
   * perquè les censures d'una pàgina continuïn encaixant al píxel si l'usuari la gira després.
   */
  function rotateNormalizedBox(box, deltaDeg) {
    const steps = (((deltaDeg % 360) + 360) % 360) / 90;
    let { x, y, w, h } = box;
    for (let s = 0; s < steps; s++) {
      const nx = 1 - y - h;
      const ny = x;
      const nw = h;
      const nh = w;
      x = nx; y = ny; w = nw; h = nh;
    }
    return {
      ...box,
      x: Math.max(0, Math.min(1, x)),
      y: Math.max(0, Math.min(1, y)),
      w: Math.max(0.005, Math.min(1, w)),
      h: Math.max(0.005, Math.min(1, h))
    };
  }

  function setPageEdits(index, pagesArray, pageRotationsMap) {
    const item = items[index];
    if (item && item.type === 'pdf') {
      const uniqueSorted = Array.from(new Set(pagesArray))
        .filter(p => Number.isInteger(p) && p >= 0 && p < item.pageCount)
        .sort((a, b) => a - b);
      if (uniqueSorted.length > 0) {
        item.selectedPages = uniqueSorted;
      }
      if (pageRotationsMap && typeof pageRotationsMap === 'object') {
        const oldRots = item.pageRotations || {};
        const cleaned = {};
        for (let p = 0; p < item.pageCount; p++) {
          const prevDeg = ((Number(oldRots[p]) || 0) % 360 + 360) % 360;
          const nextDeg = ((Number(pageRotationsMap[p]) || 0) % 360 + 360) % 360;
          if (nextDeg !== 0) cleaned[p] = nextDeg;

          // Si aquesta pàgina tenia censures i ha canviat de rotació, girem també les seves caixes!
          const delta = (nextDeg - prevDeg + 360) % 360;
          if (delta !== 0 && item.redactions && Array.isArray(item.redactions[p])) {
            item.redactions[p] = item.redactions[p].map(b => rotateNormalizedBox(b, delta));
          }
        }
        item.pageRotations = cleaned;
      }
      return true;
    }
    return false;
  }

  function getPageRotation(item, pageIdx0) {
    if (!item || !item.pageRotations) return 0;
    return ((Number(item.pageRotations[pageIdx0] || 0)) % 360 + 360) % 360;
  }

  function getRotatedPagesCount(item) {
    if (!item || !item.pageRotations) return 0;
    return Object.values(item.pageRotations).filter(deg => ((deg % 360) + 360) % 360 !== 0).length;
  }

  function getRedactionCount(item) {
    if (!item || !item.redactions) return 0;
    return Object.values(item.redactions).reduce(
      (acc, arr) => acc + (Array.isArray(arr) ? arr.filter(b => b.enabled !== false).length : 0),
      0
    );
  }

  function addSection(title = 'NOVA SECCIÓ') {
    const item = {
      id: nextId++,
      type: 'section',
      title
    };
    items.push(item);
    return item;
  }

  function updateTitle(index, newTitle) {
    if (items[index]) items[index].title = newTitle;
  }

  function removeItem(index) {
    items.splice(index, 1);
  }

  function moveItem(fromIdx, toIdx) {
    if (toIdx < 0 || toIdx >= items.length || fromIdx === toIdx) return false;
    const [moved] = items.splice(fromIdx, 1);
    items.splice(toIdx, 0, moved);
    return true;
  }

  function sortAlphabetically() {
    const hasSections = items.some(it => it.type === 'section');
    if (!hasSections) {
      items.sort((a, b) => (a.title || a.filename || '').localeCompare(b.title || b.filename || '', 'ca'));
      return;
    }
    const sorted = [];
    let bucket = [];
    for (const item of items) {
      if (item.type === 'section') {
        bucket.sort((a, b) => (a.title || a.filename || '').localeCompare(b.title || b.filename || '', 'ca'));
        sorted.push(...bucket, item);
        bucket = [];
      } else {
        bucket.push(item);
      }
    }
    bucket.sort((a, b) => (a.title || a.filename || '').localeCompare(b.title || b.filename || '', 'ca'));
    sorted.push(...bucket);
    items = sorted;
  }

  function anonymizeTitles() {
    let docNum = 0;
    items.forEach(item => {
      if (item.type === 'pdf') {
        docNum++;
        item.title = `Document ${String(docNum).padStart(2, '0')}`;
      }
    });
  }

  function exportProjectData(options) {
    return {
      app: 'FALCÓ',
      version: 2,
      savedAt: new Date().toISOString(),
      options,
      structure: items.map(it => {
        if (it.type === 'section') {
          return { type: 'section', title: it.title };
        }
        return {
          type: 'pdf',
          filename: it.filename,
          title: it.title,
          selectedPages: it.selectedPages,
          pageRotations: it.pageRotations,
          redactions: it.redactions
        };
      })
    };
  }

  function applyProjectStructure(structure) {
    if (!Array.isArray(structure)) return { matched: 0, missing: [] };

    const availableByFilename = new Map();
    items.forEach(it => {
      if (it.type === 'pdf') {
        const key = it.filename.toLowerCase();
        if (!availableByFilename.has(key)) availableByFilename.set(key, []);
        availableByFilename.get(key).push(it);
      }
    });

    const newItems = [];
    const usedIds = new Set();
    let matched = 0;
    const missing = [];

    for (const entry of structure) {
      if (entry.type === 'section') {
        newItems.push({ id: nextId++, type: 'section', title: entry.title || 'SECCIÓ' });
      } else if (entry.type === 'pdf' && entry.filename) {
        const list = availableByFilename.get(entry.filename.toLowerCase());
        const found = list && list.find(it => !usedIds.has(it.id));
        if (found) {
          usedIds.add(found.id);
          found.title = entry.title || found.title;
          if (Array.isArray(entry.selectedPages) && entry.selectedPages.length > 0) {
            const valid = entry.selectedPages.filter(p => Number.isInteger(p) && p >= 0 && p < found.pageCount);
            if (valid.length > 0) found.selectedPages = valid;
          }
          if (entry.pageRotations && typeof entry.pageRotations === 'object') {
            found.pageRotations = entry.pageRotations;
          } else if (typeof entry.extraRotation === 'number' && entry.extraRotation !== 0) {
            const rotMap = {};
            for (let p = 0; p < found.pageCount; p++) rotMap[p] = ((entry.extraRotation % 360) + 360) % 360;
            found.pageRotations = rotMap;
          }
          if (entry.redactions && typeof entry.redactions === 'object') {
            found.redactions = entry.redactions;
          }
          newItems.push(found);
          matched++;
        } else {
          missing.push(entry.filename);
        }
      }
    }

    // Mantenim al final qualsevol PDF ja carregat que no estigués al projecte
    items.forEach(it => {
      if (it.type === 'pdf' && !usedIds.has(it.id)) {
        newItems.push(it);
      }
    });

    items = newItems;
    return { matched, missing };
  }

  function clear() {
    items = [];
  }

  return {
    getItems,
    getPdfItems,
    addPdfItem,
    addSection,
    updateTitle,
    setPageEdits,
    getPageRotation,
    getRotatedPagesCount,
    getRedactionCount,
    removeItem,
    moveItem,
    sortAlphabetically,
    anonymizeTitles,
    exportProjectData,
    applyProjectStructure,
    clear
  };
})();
