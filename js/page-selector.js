/**
 * FALCÓ — Gestor visual de pàgines (seleccionar/excloure i girar pàgines veient-les)
 * Utilitza PDF.js per dibuixar miniatures reals de cada pàgina i permet:
 * - Incloure/excloure pàgines amb un clic o per rangs ("1-3, 5, 8-10")
 * - Girar pàgines individuals 90° o girar tot el document veient el resultat a l'instant
 */
window.FalcoPageSelector = (function () {
  let activeItemIndex = null;
  let totalPages = 0;
  let workingSelection = new Set(); // índexs 0-based inclosos
  let workingRotations = {}; // { [pageIdx]: 90 | 180 | 270 }
  let pdfDocJs = null;
  let canvases = [];
  let renderToken = 0;
  let onSaveCallback = null;

  const dom = {};

  function cacheDom() {
    const ids = [
      'pageSelectorModal', 'pageSelectorTitle', 'pageSelectorSubtitle',
      'pageRangeInput', 'applyRangeBtn', 'rotateAllPagesBtn',
      'thumbSizeSmBtn', 'thumbSizeMdBtn', 'thumbSizeLgBtn',
      'thumbZoomOverlay', 'thumbZoomTitle', 'thumbZoomCanvas', 'thumbZoomCloseBtn',
      'selectAllPagesBtn', 'invertPagesBtn',
      'pageThumbGrid', 'pageSelectorError', 'cancelPagesBtn', 'savePagesBtn'
    ];
    ids.forEach(id => { dom[id] = document.getElementById(id); });
  }

  function formatRanges(selectedSet) {
    const sorted = Array.from(selectedSet).sort((a, b) => a - b);
    if (sorted.length === 0) return '';
    const ranges = [];
    let start = sorted[0];
    let prev = sorted[0];

    for (let i = 1; i < sorted.length; i++) {
      if (sorted[i] === prev + 1) {
        prev = sorted[i];
      } else {
        ranges.push(start === prev ? `${start + 1}` : `${start + 1}-${prev + 1}`);
        start = sorted[i];
        prev = sorted[i];
      }
    }
    ranges.push(start === prev ? `${start + 1}` : `${start + 1}-${prev + 1}`);
    return ranges.join(', ');
  }

  function parseRanges(inputStr, total) {
    const clean = String(inputStr || '').trim();
    if (!clean) return new Set();

    const result = new Set();
    const parts = clean.split(/[,;]+/);
    for (const rawPart of parts) {
      const part = rawPart.trim();
      if (!part) continue;

      const rangeMatch = part.match(/^(\d+)\s*-\s*(\d+)$/);
      if (rangeMatch) {
        let a = parseInt(rangeMatch[1], 10);
        let b = parseInt(rangeMatch[2], 10);
        if (a > b) [a, b] = [b, a];
        for (let n = a; n <= b; n++) {
          if (n >= 1 && n <= total) result.add(n - 1);
        }
      } else if (/^\d+$/.test(part)) {
        const n = parseInt(part, 10);
        if (n >= 1 && n <= total) result.add(n - 1);
      } else {
        throw new Error(`Format de rang no vàlid: "${part}". Exemple: 1-3, 5, 8-10`);
      }
    }
    return result;
  }

  function getRot(pageIdx) {
    return ((workingRotations[pageIdx] || 0) % 360 + 360) % 360;
  }

  function updateSummaryAndCards() {
    const included = workingSelection.size;
    const excluded = totalPages - included;
    const rotatedCount = Object.values(workingRotations).filter(d => ((d % 360) + 360) % 360 !== 0).length;

    const parts = [];
    parts.push(
      excluded > 0
        ? `${included} de ${totalPages} pàgines incloses (${excluded} ${excluded === 1 ? 'exclosa' : 'excloses'})`
        : `Totes les ${totalPages} ${totalPages === 1 ? 'pàgina inclosa' : 'pàgines incloses'}`
    );
    if (rotatedCount > 0) {
      parts.push(`${rotatedCount} ${rotatedCount === 1 ? 'pàgina girada' : 'pàgines girades'}`);
    }
    dom.pageSelectorSubtitle.textContent = parts.join(' · ');

    dom.pageRangeInput.value = formatRanges(workingSelection);
    dom.savePagesBtn.disabled = included === 0;
    dom.pageSelectorError.textContent = included === 0
      ? 'Cal deixar com a mínim 1 pàgina seleccionada (o elimina el PDF sencer de la llista).'
      : '';

    const cards = dom.pageThumbGrid.querySelectorAll('.page-thumb-card');
    cards.forEach(card => {
      const pageIdx = parseInt(card.dataset.pageIndex, 10);
      const isIncluded = workingSelection.has(pageIdx);
      const rot = getRot(pageIdx);
      card.classList.toggle('excluded', !isIncluded);
      const badge = card.querySelector('.thumb-status');
      if (badge) badge.textContent = isIncluded ? 'Inclosa' : 'Exclosa';
      const rotTag = card.querySelector('.thumb-rot-tag');
      if (rotTag) {
        rotTag.textContent = rot ? `${rot}°` : '';
        rotTag.style.display = rot ? 'inline-block' : 'none';
      }
    });
  }

  async function renderSingleThumbnail(pageIdx, token) {
    if (!pdfDocJs || token !== renderToken) return;
    const canvas = canvases[pageIdx];
    if (!canvas) return;

    const page = await pdfDocJs.getPage(pageIdx + 1);
    const totalRot = (page.rotate + getRot(pageIdx)) % 360;
    const baseViewport = page.getViewport({ scale: 1, rotation: totalRot });
    // Renderitzem a resolució HiDPI (420px) perquè es llegeixi nítid fins i tot en mida L
    const targetMaxDim = 420;
    const scale = targetMaxDim / Math.max(baseViewport.width, baseViewport.height);
    const viewport = page.getViewport({ scale, rotation: totalRot });

    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const renderParams = { canvasContext: ctx, viewport };
    if (window.pdfjsLib && window.pdfjsLib.AnnotationMode) {
      // ENABLE (1) pinta els camps de formulari emplenats i signatures al canvas
      renderParams.annotationMode = window.pdfjsLib.AnnotationMode.ENABLE;
    }
    await page.render(renderParams).promise;
  }

  async function openQuickZoom(pageIdx) {
    if (!pdfDocJs || !dom.thumbZoomOverlay) return;
    dom.thumbZoomTitle.textContent = `Vista ràpida — Pàgina ${pageIdx + 1} de ${totalPages}`;
    dom.thumbZoomOverlay.classList.add('open');

    const page = await pdfDocJs.getPage(pageIdx + 1);
    const totalRot = (page.rotate + getRot(pageIdx)) % 360;
    const baseVp = page.getViewport({ scale: 1, rotation: totalRot });
    const targetW = Math.min(820, window.innerWidth - 90);
    const scale = Math.max(1.0, Math.min(2.0, targetW / baseVp.width));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const dispVp = page.getViewport({ scale, rotation: totalRot });
    const rendVp = page.getViewport({ scale: scale * dpr, rotation: totalRot });

    const c = dom.thumbZoomCanvas;
    c.width = Math.round(rendVp.width);
    c.height = Math.round(rendVp.height);
    c.style.width = `${Math.round(dispVp.width)}px`;
    c.style.height = `${Math.round(dispVp.height)}px`;

    const ctx = c.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    const renderParams = { canvasContext: ctx, viewport: rendVp };
    if (window.pdfjsLib && window.pdfjsLib.AnnotationMode) {
      renderParams.annotationMode = window.pdfjsLib.AnnotationMode.ENABLE;
    }
    await page.render(renderParams).promise;
  }

  function closeQuickZoom() {
    if (dom.thumbZoomOverlay) dom.thumbZoomOverlay.classList.remove('open');
  }

  async function renderAllThumbnails(arrayBuffer, token) {
    dom.pageThumbGrid.innerHTML = '';
    canvases = [];

    for (let i = 0; i < totalPages; i++) {
      const card = document.createElement('div');
      card.className = 'page-thumb-card';
      card.dataset.pageIndex = i;
      card.innerHTML = `
        <div class="thumb-canvas-wrap" title="Fes clic per incloure o excloure aquesta pàgina">
          <canvas></canvas>
          <div class="thumb-excluded-overlay">
            <span>✕</span>
          </div>
          <span class="thumb-rot-tag" style="display:none;"></span>
        </div>
        <div class="thumb-footer">
          <span class="thumb-page-num">Pàg. ${i + 1}</span>
          <div class="thumb-footer-right">
            <button type="button" class="thumb-zoom-btn" title="Veure aquesta pàgina en gran">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="11" cy="11" r="7"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line><line x1="11" y1="8" x2="11" y2="14"></line><line x1="8" y1="11" x2="14" y2="11"></line></svg>
            </button>
            <button type="button" class="thumb-rotate-btn" title="Girar aquesta pàgina 90°">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"></path><path d="M21 3v5h-5"></path></svg>
            </button>
            <span class="thumb-status">Inclosa</span>
          </div>
        </div>
      `;

      // Clic a la miniatura o etiqueta per incloure/excloure (si té més d'1 pàgina)
      const togglePage = () => {
        if (totalPages === 1) return;
        if (workingSelection.has(i)) workingSelection.delete(i);
        else workingSelection.add(i);
        updateSummaryAndCards();
      };
      card.querySelector('.thumb-canvas-wrap').addEventListener('click', togglePage);
      card.querySelector('.thumb-status').addEventListener('click', togglePage);

      // Lupa de vista ràpida
      card.querySelector('.thumb-zoom-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        openQuickZoom(i);
      });

      // Clic al botó de girar 90° només aquella pàgina
      card.querySelector('.thumb-rotate-btn').addEventListener('click', async (e) => {
        e.stopPropagation();
        const nextRot = (getRot(i) + 90) % 360;
        if (nextRot === 0) delete workingRotations[i];
        else workingRotations[i] = nextRot;
        updateSummaryAndCards();
        await renderSingleThumbnail(i, token);
      });

      dom.pageThumbGrid.appendChild(card);
      canvases.push(card.querySelector('canvas'));
    }

    updateSummaryAndCards();

    if (typeof window.pdfjsLib === 'undefined') return;
    try {
      pdfDocJs = await FalcoPdfEngine.loadPdfJsDocument(arrayBuffer);
      for (let i = 0; i < pdfDocJs.numPages; i++) {
        if (token !== renderToken) return;
        await renderSingleThumbnail(i, token);
      }
    } catch (err) {
      console.warn('No s\'han pogut dibuixar les miniatures amb PDF.js:', err);
    }
  }

  function open(itemIndex, item, onSave) {
    activeItemIndex = itemIndex;
    totalPages = item.pageCount;
    onSaveCallback = onSave;
    workingSelection = new Set(item.selectedPages || Array.from({ length: totalPages }, (_, i) => i));
    workingRotations = { ...(item.pageRotations || {}) };
    renderToken++;

    dom.pageSelectorTitle.textContent = `Pàgines i orientació — ${item.title || item.filename}`;
    dom.pageSelectorError.textContent = '';
    dom.pageSelectorModal.classList.add('open');

    // Si només té 1 pàgina, atenuem els controls de rang/selecció i deixem visible el gir
    const multiOnly = totalPages > 1;
    dom.pageRangeInput.disabled = !multiOnly;
    dom.applyRangeBtn.disabled = !multiOnly;
    dom.selectAllPagesBtn.disabled = !multiOnly;
    dom.invertPagesBtn.disabled = !multiOnly;

    renderAllThumbnails(item.arrayBuffer, renderToken);
  }

  function close() {
    if (dom.thumbZoomOverlay && dom.thumbZoomOverlay.classList.contains('open')) {
      closeQuickZoom();
      return;
    }
    renderToken++;
    dom.pageSelectorModal.classList.remove('open');
    dom.pageThumbGrid.innerHTML = '';
    if (pdfDocJs && typeof pdfDocJs.destroy === 'function') {
      pdfDocJs.destroy().catch(() => {});
    }
    pdfDocJs = null;
    canvases = [];
    activeItemIndex = null;
  }

  function setGridSize(size) {
    dom.pageThumbGrid.className = `page-thumb-grid size-${size}`;
    [
      ['sm', dom.thumbSizeSmBtn],
      ['md', dom.thumbSizeMdBtn],
      ['lg', dom.thumbSizeLgBtn]
    ].forEach(([key, btn]) => {
      if (btn) btn.classList.toggle('accent', key === size);
    });
  }

  function init() {
    cacheDom();

    if (dom.thumbSizeSmBtn) dom.thumbSizeSmBtn.addEventListener('click', () => setGridSize('sm'));
    if (dom.thumbSizeMdBtn) dom.thumbSizeMdBtn.addEventListener('click', () => setGridSize('md'));
    if (dom.thumbSizeLgBtn) dom.thumbSizeLgBtn.addEventListener('click', () => setGridSize('lg'));
    if (dom.thumbZoomCloseBtn) dom.thumbZoomCloseBtn.addEventListener('click', closeQuickZoom);
    if (dom.thumbZoomOverlay) {
      dom.thumbZoomOverlay.addEventListener('click', (e) => {
        if (e.target === dom.thumbZoomOverlay) closeQuickZoom();
      });
    }

    dom.applyRangeBtn.addEventListener('click', () => {
      try {
        workingSelection = parseRanges(dom.pageRangeInput.value, totalPages);
        updateSummaryAndCards();
      } catch (err) {
        dom.pageSelectorError.textContent = err.message;
      }
    });

    dom.pageRangeInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        dom.applyRangeBtn.click();
      }
    });

    dom.rotateAllPagesBtn.addEventListener('click', async () => {
      const token = renderToken;
      for (let i = 0; i < totalPages; i++) {
        const nextRot = (getRot(i) + 90) % 360;
        if (nextRot === 0) delete workingRotations[i];
        else workingRotations[i] = nextRot;
      }
      updateSummaryAndCards();
      for (let i = 0; i < totalPages; i++) {
        if (token !== renderToken) return;
        await renderSingleThumbnail(i, token);
      }
    });

    dom.selectAllPagesBtn.addEventListener('click', () => {
      workingSelection = new Set(Array.from({ length: totalPages }, (_, i) => i));
      updateSummaryAndCards();
    });

    dom.invertPagesBtn.addEventListener('click', () => {
      const next = new Set();
      for (let i = 0; i < totalPages; i++) {
        if (!workingSelection.has(i)) next.add(i);
      }
      workingSelection = next;
      updateSummaryAndCards();
    });

    dom.cancelPagesBtn.addEventListener('click', close);
    dom.pageSelectorModal.addEventListener('click', (e) => {
      if (e.target === dom.pageSelectorModal) close();
    });

    dom.savePagesBtn.addEventListener('click', () => {
      if (workingSelection.size === 0 || activeItemIndex === null) return;
      const savedPages = Array.from(workingSelection).sort((a, b) => a - b);
      const savedRots = { ...workingRotations };
      const idx = activeItemIndex;
      const cb = onSaveCallback;
      close();
      if (cb) cb(idx, savedPages, savedRots);
    });
  }

  return { init, open, close };
})();
