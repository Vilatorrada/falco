/**
 * FALCÓ — Mòdul d'Anonimització Unificada sobre el Dossier Sencer (Pas 2 integrat)
 * - Opera directament sobre la seqüència contínua de totes les pàgines actives del dossier
 *   (respectant ordre, pàgines seleccionades i rotacions del Pas 1).
 * - Desa les censures vinculades a cada (item, originalPageIdx), de manera que si reordenes
 *   els documents al Pas 1, cap censura es perd.
 * - Suporta dibuix manual, detecció instantània (DNI/NIE/CIF, Email, Telèfon, IBAN, Dates, Paraules)
 *   i IA Local WebAssembly (Noms, Llocs/Adreces, Organitzacions) sobre la pàgina o sobre TOT el dossier.
 */
window.FalcoAnonymizer = (function () {
  // Llista plana de totes les pàgines actives del dossier:
  // [{ item, itemIndex, origPageIdx, docLabel, dossierPageNum }]
  let timeline = [];
  let currentPos = 0; // índex dins timeline
  let pdfJsCache = new Map(); // item.id -> PDFDocumentProxy
  let onStateChange = () => {};
  let pageRenderToken = 0;
  let activeRenderTask = null;
  let zoomMode = 'fit-width'; // 'fit-width' | 'fit-page' | 'custom'
  let currentScale = 1.0;
  let hoveredBoxIdx = -1;
  let focusedBoxIdx = -1;
  let cancelScanRequested = false;

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function appendAiEntityRegexes(targetList, entities, suffix = '') {
    for (const ent of entities) {
      const baseLabel = `${AI_LABELS[ent.entity] || 'IA'}${suffix}: ${ent.text}`;
      const escapedFull = ent.text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      targetList.push({ label: baseLabel, regex: new RegExp(escapedFull, 'gi') });
      const parts = ent.text.split(/\s+/).filter(p => p.length >= 4);
      if (parts.length > 1) {
        parts.forEach(part => {
          const escPart = part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          targetList.push({ label: baseLabel, regex: new RegExp(`\\b${escPart}\\b`, 'gi') });
        });
      }
    }
  }

  // Estat de dibuix manual
  let isDrawing = false;
  let startNorm = null;
  let draftBox = null;

  const dom = {};

  const PII_PATTERNS = {
    dni: {
      label: 'DNI/NIE',
      regex: /\b(?:\d{8}[-\s]?[A-HJ-NP-TV-Z]|[XYZ]\d{7}[-\s]?[A-HJ-NP-TV-Z]|[ABCDEFGHJKLMNPQRSUVW]\d{7}[0-9A-J])\b/gi
    },
    email: {
      label: 'Email',
      regex: /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi
    },
    phone: {
      label: 'Telèfon',
      regex: /(?:\+34[\s.-]?)?(?:\b[6789]\d{2}[\s.-]?\d{2,3}[\s.-]?\d{2,3}\b)/g
    },
    iban: {
      label: 'IBAN',
      regex: /\bES\d{2}[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{2}[\s-]?\d{10}\b/gi
    },
    date: {
      label: 'Data',
      regex: /\b(?:\d{1,2}[\/\-.]\d{1,2}[\/\-.](?:19|20)?\d{2}|\d{1,2}\s+d(?:e\s+|')(?:gener|febrer|mar[çc]|abril|maig|juny|juliol|agost|setembre|octubre|novembre|desembre|enero|febrero|marzo|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\s+(?:de\s+|del\s+)?(?:19|20)\d{2})\b/gi
    }
  };

  const AI_LABELS = {
    PER: 'IA · Nom',
    LOC: 'IA · Lloc',
    ORG: 'IA · Entitat'
  };

  function cacheDom() {
    const ids = [
      'anonEmptyState', 'anonWorkspaceWrap',
      'anonDocJump', 'anonPageLabel', 'anonPrevBtn', 'anonNextBtn', 'anonNextHitBtn',
      'anonZoomOutBtn', 'anonZoomInBtn', 'anonZoomLabel', 'anonZoomFitWidthBtn', 'anonZoomFitPageBtn',
      'anonCanvas', 'anonOverlay', 'anonCanvasStage',
      'anonPiiDni', 'anonPiiEmail', 'anonPiiPhone', 'anonPiiIban', 'anonPiiDate', 'anonPiiSig',
      'anonAiPer', 'anonAiLoc', 'anonAiOrg', 'anonAiStatus', 'anonCustomTerms', 'anonPreviewMode',
      'anonScanPageBtn', 'anonScanAllBtn', 'anonOcrPageBtn', 'anonCancelScanBtn',
      'anonProgressWrap', 'anonProgressBar', 'anonProgressText', 'anonProgressLabel',
      'anonUndoBtn', 'anonClearPageBtn', 'anonClearAllBtn',
      'anonSummary', 'anonBoxesList', 'privacyTotalBadge'
    ];
    ids.forEach(id => { dom[id] = document.getElementById(id); });
  }

  function buildTimeline() {
    const items = FalcoState.getItems();
    const list = [];
    let docNum = 0;

    items.forEach((item, itemIndex) => {
      if (item.type !== 'pdf') return;
      docNum++;
      const selected = Array.isArray(item.selectedPages) && item.selectedPages.length > 0
        ? item.selectedPages
        : Array.from({ length: item.pageCount }, (_, i) => i);

      selected.forEach((origPageIdx, localIdx) => {
        list.push({
          item,
          itemIndex,
          origPageIdx,
          docNum,
          docTitle: item.title || item.filename,
          localPageNum: localIdx + 1,
          localTotal: selected.length,
          dossierPageNum: list.length + 1
        });
      });
    });

    // Netegem la caché i alliberem memòria de PDF.js per a items eliminats
    const activeIds = new Set(items.filter(it => it.type === 'pdf').map(it => it.id));
    for (const [cachedId, docProxy] of pdfJsCache.entries()) {
      if (!activeIds.has(cachedId)) {
        if (docProxy && typeof docProxy.destroy === 'function') docProxy.destroy().catch(() => {});
        pdfJsCache.delete(cachedId);
      }
    }

    timeline = list;
    if (currentPos >= timeline.length) currentPos = Math.max(0, timeline.length - 1);
  }

  function getCurrentSlot() {
    return timeline[currentPos] || null;
  }

  function getSlotBoxes(slot) {
    if (!slot || !slot.item.redactions) return [];
    return slot.item.redactions[slot.origPageIdx] || [];
  }

  function setSlotBoxes(slot, boxes) {
    if (!slot) return;
    if (!slot.item.redactions) slot.item.redactions = {};
    if (boxes && boxes.length > 0) slot.item.redactions[slot.origPageIdx] = boxes;
    else delete slot.item.redactions[slot.origPageIdx];
    onStateChange();
  }

  function getTotalActiveRedactions() {
    let total = 0;
    let affectedPages = 0;
    for (const slot of timeline) {
      const active = getSlotBoxes(slot).filter(b => b.enabled !== false).length;
      if (active > 0) {
        total += active;
        affectedPages++;
      }
    }
    return { total, affectedPages };
  }

  async function getPdfJsForItem(item) {
    if (pdfJsCache.has(item.id)) return pdfJsCache.get(item.id);
    const doc = await FalcoPdfEngine.loadPdfJsDocument(item.arrayBuffer);
    pdfJsCache.set(item.id, doc);
    return doc;
  }

  function drawOverlay() {
    const overlay = dom.anonOverlay;
    if (!overlay) return;
    const ctx = overlay.getContext('2d');
    const w = overlay.width;
    const h = overlay.height;
    ctx.clearRect(0, 0, w, h);

    const slot = getCurrentSlot();
    if (!slot) return;

    const previewTransparent = dom.anonPreviewMode ? dom.anonPreviewMode.checked : true;
    const boxes = getSlotBoxes(slot);

    boxes.forEach((b, idx) => {
      const rx = b.x * w;
      const ry = b.y * h;
      const rw = b.w * w;
      const rh = b.h * h;
      const isEnabled = b.enabled !== false;

      if (!isEnabled) {
        ctx.strokeStyle = 'rgba(100, 116, 139, 0.55)';
        ctx.setLineDash([3, 3]);
        ctx.lineWidth = 1;
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.setLineDash([]);
        return;
      }

      const isHovered = idx === hoveredBoxIdx;
      const isFocused = idx === focusedBoxIdx;

      if (previewTransparent) {
        ctx.fillStyle = isFocused
          ? 'rgba(206, 168, 58, 0.52)'
          : (isHovered ? 'rgba(201, 48, 44, 0.35)' : 'rgba(206, 168, 58, 0.34)');
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeStyle = isFocused ? '#1D4ED8' : (isHovered ? '#991B1B' : '#C9302C');
        ctx.lineWidth = isFocused ? 3.2 : (isHovered ? 2.4 : 1.6);
        ctx.strokeRect(rx, ry, rw, rh);
      } else {
        ctx.fillStyle = '#000000';
        ctx.fillRect(rx, ry, rw, rh);
        ctx.strokeStyle = isFocused ? '#60A5FA' : (isHovered ? '#ffffff' : '#CEA83A');
        ctx.lineWidth = isFocused ? 3.2 : (isHovered ? 2.4 : 1.5);
        ctx.strokeRect(rx, ry, rw, rh);
      }

      // Halo exterior ben visible per a la detecció seleccionada amb "Seg. detecció"
      if (isFocused) {
        ctx.save();
        ctx.strokeStyle = 'rgba(29, 78, 216, 0.45)';
        ctx.lineWidth = 6;
        ctx.strokeRect(rx - 4, ry - 4, rw + 8, rh + 8);
        ctx.restore();
      }

      if (rw > 18 && rh > 12) {
        ctx.fillStyle = isFocused ? '#1D4ED8' : (previewTransparent ? '#991B1B' : '#CEA83A');
        ctx.font = 'bold 10px Inter, sans-serif';
        ctx.fillText(`#${idx + 1}`, rx + 3, ry + 11);
      }
    });

    if (draftBox) {
      ctx.fillStyle = previewTransparent ? 'rgba(206, 168, 58, 0.45)' : 'rgba(0, 0, 0, 0.72)';
      ctx.fillRect(draftBox.x * w, draftBox.y * h, draftBox.w * w, draftBox.h * h);
      ctx.strokeStyle = '#CEA83A';
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.5;
      ctx.strokeRect(draftBox.x * w, draftBox.y * h, draftBox.w * w, draftBox.h * h);
      ctx.setLineDash([]);
    }
  }

  function populateDocJumpDropdown() {
    if (!dom.anonDocJump) return;
    const seenDocs = new Map();
    timeline.forEach((slot, idx) => {
      if (!seenDocs.has(slot.item.id)) {
        seenDocs.set(slot.item.id, { firstPos: idx, label: `${slot.docNum}. ${slot.docTitle} (${slot.localTotal} pàg.)` });
      }
    });

    const currentSlot = getCurrentSlot();
    dom.anonDocJump.innerHTML = '';
    for (const [itemId, info] of seenDocs.entries()) {
      const opt = document.createElement('option');
      opt.value = String(info.firstPos);
      opt.textContent = info.label;
      if (currentSlot && currentSlot.item.id === itemId) opt.selected = true;
      dom.anonDocJump.appendChild(opt);
    }
  }

  function updateSidebar() {
    const slot = getCurrentSlot();
    const { total, affectedPages } = getTotalActiveRedactions();

    if (dom.privacyTotalBadge) {
      dom.privacyTotalBadge.textContent = `${total} ${total === 1 ? 'censura activa' : 'censures actives'}`;
    }

    if (!slot) return;

    const pageBoxes = getSlotBoxes(slot);
    dom.anonPageLabel.textContent = `Full ${slot.dossierPageNum} de ${timeline.length} (${slot.docTitle} · pàg. ${slot.localPageNum}/${slot.localTotal})`;
    dom.anonPrevBtn.disabled = currentPos === 0;
    dom.anonNextBtn.disabled = currentPos >= timeline.length - 1;
    if (dom.anonNextHitBtn) {
      dom.anonNextHitBtn.disabled = affectedPages === 0;
    }
    dom.anonUndoBtn.disabled = pageBoxes.length === 0;
    dom.anonClearPageBtn.disabled = pageBoxes.length === 0;
    dom.anonClearAllBtn.disabled = total === 0 && !timeline.some(s => getSlotBoxes(s).length > 0);

    dom.anonSummary.innerHTML = total > 0
      ? `<strong>${total}</strong> censures actives en <strong>${affectedPages}</strong> ${affectedPages === 1 ? 'pàgina' : 'pàgines'} del dossier (redacció negra irreversible al generar el PDF)`
      : `Cap censura activa. Detecta automàticament sobre tot el dossier o arrossega sobre la pàgina.`;

    populateDocJumpDropdown();

    dom.anonBoxesList.innerHTML = '';
    if (pageBoxes.length === 0) {
      dom.anonBoxesList.innerHTML = `<div class="anon-empty">Sense deteccions ni censures en aquest full</div>`;
      return;
    }

    pageBoxes.forEach((box, idx) => {
      const isEnabled = box.enabled !== false;
      const isFocused = idx === focusedBoxIdx;
      const chip = document.createElement('div');
      chip.className = `anon-box-chip${isEnabled ? '' : ' is-unchecked'}${isFocused ? ' is-focused' : ''}`;
      const safeLabel = escapeHtml(box.label || 'Manual');
      const matchPreview = box.matchedText ? ` <span class="anon-match-text">«${escapeHtml(box.matchedText)}»</span>` : '';
      chip.innerHTML = `
        <label class="anon-chip-toggle">
          <input type="checkbox" ${isEnabled ? 'checked' : ''} />
          <span class="anon-chip-text" title="Fes clic per centrar aquesta detecció al visor"><strong>#${idx + 1}</strong> ${safeLabel}${matchPreview}</span>
        </label>
        <button type="button" title="Eliminar aquesta entrada">✕</button>
      `;
      chip.addEventListener('mouseenter', () => {
        hoveredBoxIdx = idx;
        drawOverlay();
      });
      chip.addEventListener('mouseleave', () => {
        hoveredBoxIdx = -1;
        drawOverlay();
      });
      chip.querySelector('.anon-chip-text').addEventListener('click', (e) => {
        e.preventDefault();
        focusedBoxIdx = idx;
        drawOverlay();
        updateSidebar();
        scrollToBox(box);
      });
      chip.querySelector('input').addEventListener('change', (e) => {
        box.enabled = e.target.checked;
        onStateChange();
        drawOverlay();
        updateSidebar();
      });
      chip.querySelector('button').addEventListener('click', () => {
        const next = pageBoxes.filter((_, i) => i !== idx);
        hoveredBoxIdx = -1;
        if (focusedBoxIdx === idx) focusedBoxIdx = -1;
        else if (focusedBoxIdx > idx) focusedBoxIdx--;
        setSlotBoxes(slot, next);
        drawOverlay();
        updateSidebar();
      });
      dom.anonBoxesList.appendChild(chip);

      if (isFocused) {
        chip.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
  }

  /**
   * Fa scroll suau al visor `#anonCanvasStage` perquè la caixa normalitzada `box`
   * quedi centrada i ben visible a pantalla (a qualsevol nivell de zoom).
   */
  function scrollToBox(box) {
    if (!box || !dom.anonCanvasStage || !dom.anonOverlay) return;
    const stage = dom.anonCanvasStage;
    const overlay = dom.anonOverlay;

    const stageRect = stage.getBoundingClientRect();
    const overlayRect = overlay.getBoundingClientRect();

    // Posició del centre de la caixa en coordenades del contingut scrollable de `stage`
    const boxCenterX = (overlayRect.left - stageRect.left + stage.scrollLeft) + (box.x + box.w / 2) * overlayRect.width;
    const boxCenterY = (overlayRect.top - stageRect.top + stage.scrollTop) + (box.y + box.h / 2) * overlayRect.height;

    const targetLeft = Math.max(0, boxCenterX - stage.clientWidth / 2);
    const targetTop = Math.max(0, boxCenterY - stage.clientHeight / 2);

    stage.scrollTo({
      left: targetLeft,
      top: targetTop,
      behavior: 'smooth'
    });
  }

  async function renderCurrentPage() {
    const slot = getCurrentSlot();
    if (!slot) return;

    const myToken = ++pageRenderToken;
    if (activeRenderTask) {
      try { activeRenderTask.cancel(); } catch (_e) {}
      activeRenderTask = null;
    }

    try {
      const pdfJsDoc = await getPdfJsForItem(slot.item);
      if (myToken !== pageRenderToken) return;

      const page = await pdfJsDoc.getPage(slot.origPageIdx + 1);
      if (myToken !== pageRenderToken) return;

      const extraRot = FalcoState.getPageRotation(slot.item, slot.origPageIdx);
      const rot = (page.rotate + extraRot) % 360;
      const baseVp = page.getViewport({ scale: 1, rotation: rot });

      const stageW = dom.anonCanvasStage.clientWidth > 120 ? dom.anonCanvasStage.clientWidth - 40 : 720;
      const stageH = dom.anonCanvasStage.clientHeight > 120 ? dom.anonCanvasStage.clientHeight - 40 : 620;

      if (zoomMode === 'fit-width') {
        currentScale = Math.max(0.5, Math.min(2.2, stageW / baseVp.width));
      } else if (zoomMode === 'fit-page') {
        currentScale = Math.max(0.4, Math.min(2.0, Math.min(stageW / baseVp.width, stageH / baseVp.height)));
      }
      currentScale = Math.max(0.4, Math.min(3.0, currentScale));

      if (dom.anonZoomLabel) {
        dom.anonZoomLabel.textContent = `${Math.round(currentScale * 100)}%`;
      }

      // Renderitzat HiDPI per nitidesa màxima del text en pantalles Retina/4K
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const displayVp = page.getViewport({ scale: currentScale, rotation: rot });
      const renderVp = page.getViewport({ scale: currentScale * dpr, rotation: rot });

      const canvas = dom.anonCanvas;
      const overlay = dom.anonOverlay;
      const cssW = Math.round(displayVp.width);
      const cssH = Math.round(displayVp.height);

      canvas.width = Math.round(renderVp.width);
      canvas.height = Math.round(renderVp.height);
      canvas.style.width = `${cssW}px`;
      canvas.style.height = `${cssH}px`;

      overlay.width = cssW;
      overlay.height = cssH;
      overlay.style.width = `${cssW}px`;
      overlay.style.height = `${cssH}px`;

      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const renderParams = { canvasContext: ctx, viewport: renderVp };
      if (window.pdfjsLib.AnnotationMode) {
        // ENABLE (1) dibuixa els valors dels camps de formulari i signatures directament al canvas
        // (ENABLE_FORMS els oculta del canvas esperant una capa HTML d'<input>)
        renderParams.annotationMode = window.pdfjsLib.AnnotationMode.ENABLE;
      }

      activeRenderTask = page.render(renderParams);
      await activeRenderTask.promise;
      activeRenderTask = null;
      if (myToken !== pageRenderToken) return;

      drawOverlay();
      updateSidebar();
    } catch (err) {
      if (err && err.name === 'RenderingCancelledException') return;
      console.error('Error dibuixant full del dossier:', err);
      dom.anonSummary.textContent = `No s'ha pogut mostrar el full: ${err.message}`;
    }
  }

  async function refresh() {
    buildTimeline();
    const hasPages = timeline.length > 0;
    if (dom.anonEmptyState) dom.anonEmptyState.style.display = hasPages ? 'none' : 'block';
    if (dom.anonWorkspaceWrap) dom.anonWorkspaceWrap.style.display = hasPages ? 'flex' : 'none';

    if (!hasPages) {
      if (dom.privacyTotalBadge) dom.privacyTotalBadge.textContent = '0 censures';
      return;
    }

    await new Promise(resolve => requestAnimationFrame(resolve));
    await renderCurrentPage();
  }

  function getActiveRegexList() {
    const list = [];
    if (dom.anonPiiDni.checked) list.push(PII_PATTERNS.dni);
    if (dom.anonPiiEmail.checked) list.push(PII_PATTERNS.email);
    if (dom.anonPiiPhone.checked) list.push(PII_PATTERNS.phone);
    if (dom.anonPiiIban.checked) list.push(PII_PATTERNS.iban);
    if (dom.anonPiiDate && dom.anonPiiDate.checked) list.push(PII_PATTERNS.date);

    const customRaw = dom.anonCustomTerms.value.trim();
    if (customRaw) {
      const terms = customRaw.split(/[,;\n]+/).map(s => s.trim()).filter(s => s.length >= 2);
      terms.forEach(term => {
        const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        list.push({ label: `Paraula: ${term}`, regex: new RegExp(escaped, 'gi') });
      });
    }
    return list;
  }

  function getActiveAiTypes() {
    const types = [];
    if (dom.anonAiPer && dom.anonAiPer.checked) types.push('PER');
    if (dom.anonAiLoc && dom.anonAiLoc.checked) types.push('LOC');
    if (dom.anonAiOrg && dom.anonAiOrg.checked) types.push('ORG');
    return types;
  }

  async function detectPiiOnSlot(slot, regexList, aiTypes = [], onAiProgress = () => {}) {
    const pdfJsDoc = await getPdfJsForItem(slot.item);
    const page = await pdfJsDoc.getPage(slot.origPageIdx + 1);
    const extraRot = FalcoState.getPageRotation(slot.item, slot.origPageIdx);
    const rot = (page.rotate + extraRot) % 360;
    const viewport = page.getViewport({ scale: 1, rotation: rot });

    // Llegim tant el text estàtic com els camps de formulari i anotacions (AcroForm Widgets + Signatures)
    const [textContent, annotations] = await Promise.all([
      page.getTextContent(),
      page.getAnnotations({ intent: 'display' }).catch(() => [])
    ]);

    const detectSigs = dom.anonPiiSig ? dom.anonPiiSig.checked : true;

    // Recollim els valors dels camps de formulari (ex: Model 145, instàncies...)
    const formFields = [];
    for (const annot of annotations || []) {
      if (!annot.rect || annot.rect.length !== 4) continue;
      const val = typeof annot.fieldValue === 'string'
        ? annot.fieldValue.trim()
        : (Array.isArray(annot.fieldValue) ? annot.fieldValue.join(' ').trim() : '');
      const isSig = annot.fieldType === 'Sig' || annot.subtype === 'Sig' || /firma|sign/i.test(annot.fieldName || '');
      if (val || isSig) {
        formFields.push({ annot, val, isSig });
      }
    }

    const effectiveRegexList = [...regexList];

    if (aiTypes.length > 0 && window.FalcoAiNer) {
      const staticText = textContent.items.map(it => it.str || '').join(' ');
      const formText = formFields.map(f => f.val).filter(Boolean).join('. ');
      const combinedText = `${formText}. ${staticText}`.trim();

      if (combinedText.length > 5) {
        const entities = await window.FalcoAiNer.detectEntities(combinedText, aiTypes, onAiProgress);
        appendAiEntityRegexes(effectiveRegexList, entities);
      }
    }

    const foundBoxes = [];
    const padX = 2.5;
    const padY = 2.0;

    function pushBoxIfUnique(norm) {
      const isDup = foundBoxes.some(b =>
        Math.abs(b.x - norm.x) < 0.008 && Math.abs(b.y - norm.y) < 0.008 && Math.abs(b.w - norm.w) < 0.015
      );
      if (!isDup) foundBoxes.push(norm);
    }

    // 1. Escaneig del text estàtic de la pàgina
    for (const textItem of textContent.items) {
      const str = textItem.str || '';
      if (!str.trim()) continue;

      for (const { label, regex } of effectiveRegexList) {
        regex.lastIndex = 0;
        let match;
        while ((match = regex.exec(str)) !== null) {
          const matchText = match[0];
          if (!matchText) break;

          const tx = window.pdfjsLib.Util.transform(viewport.transform, textItem.transform);
          const fontHeight = Math.hypot(tx[2], tx[3]) || Math.abs(textItem.height) || 10;
          const totalWidth = (textItem.width || 10) * viewport.scale;

          const startRatio = match.index / str.length;
          const lenRatio = matchText.length / str.length;

          const boxX = tx[4] + totalWidth * startRatio - padX;
          const boxW = Math.max(12, totalWidth * lenRatio + padX * 2);
          const boxY = tx[5] - fontHeight - padY;
          const boxH = fontHeight + padY * 2.5;

          pushBoxIfUnique({
            x: Math.max(0, Math.min(1, boxX / viewport.width)),
            y: Math.max(0, Math.min(1, boxY / viewport.height)),
            w: Math.max(0.01, Math.min(1, boxW / viewport.width)),
            h: Math.max(0.01, Math.min(1, boxH / viewport.height)),
            label,
            matchedText: matchText.trim().slice(0, 32),
            enabled: true
          });
        }
      }
    }

    // 2. Escaneig dels camps de formulari (AcroForm) i Signatures Digitals
    for (const { annot, val, isSig } of formFields) {
      const vpRect = viewport.convertToViewportRectangle(annot.rect);
      const x1 = Math.min(vpRect[0], vpRect[2]);
      const x2 = Math.max(vpRect[0], vpRect[2]);
      const y1 = Math.min(vpRect[1], vpRect[3]);
      const y2 = Math.max(vpRect[1], vpRect[3]);

      const fieldNorm = {
        x: Math.max(0, Math.min(1, x1 / viewport.width)),
        y: Math.max(0, Math.min(1, y1 / viewport.height)),
        w: Math.max(0.01, Math.min(1, (x2 - x1) / viewport.width)),
        h: Math.max(0.01, Math.min(1, (y2 - y1) / viewport.height))
      };

      // Signatures digitals (ex: caixa "Firmado digitalmente por... DNI...")
      if (isSig && detectSigs) {
        pushBoxIfUnique({
          ...fieldNorm,
          label: 'Signatura digital',
          matchedText: val ? val.slice(0, 32) : (annot.fieldName || 'Signatura'),
          enabled: true
        });
        continue;
      }

      if (!val) continue;

      // Comprovem patrons Regex i entitats IA sobre el valor del camp de formulari
      let matchedAny = false;
      for (const { label, regex } of effectiveRegexList) {
        regex.lastIndex = 0;
        const m = regex.exec(val);
        if (m && m[0]) {
          pushBoxIfUnique({
            ...fieldNorm,
            label: `${label} (formulari)`,
            matchedText: val.slice(0, 32),
            enabled: true
          });
          matchedAny = true;
          break;
        }
      }

      // Heurística extra per a camps de formulari etiquetats explícitament com a NIF/Nom/Domicili
      if (!matchedAny && annot.fieldName) {
        const fname = annot.fieldName.toLowerCase();
        if (dom.anonPiiDni.checked && /(nif|dni|nie|cif)/i.test(fname) && val.length >= 6) {
          pushBoxIfUnique({ ...fieldNorm, label: 'DNI/NIF (formulari)', matchedText: val.slice(0, 32), enabled: true });
        } else if (aiTypes.includes('PER') && /(nombre|apellid|nom|cognom|fdo|perceptor|interesad)/i.test(fname) && val.length >= 3) {
          pushBoxIfUnique({ ...fieldNorm, label: 'Nom (formulari)', matchedText: val.slice(0, 32), enabled: true });
        } else if (aiTypes.includes('LOC') && /(poblac|municip|domicil|direcc|lugar|localidad)/i.test(fname) && val.length >= 3) {
          pushBoxIfUnique({ ...fieldNorm, label: 'Lloc (formulari)', matchedText: val.slice(0, 32), enabled: true });
        }
      }
    }

    return foundBoxes;
  }

  function setScanProgress(pct, label = '', { busy = false, pctLabel = null, showCancel = true } = {}) {
    if (!dom.anonProgressWrap) return;
    if (pct === null) {
      dom.anonProgressWrap.classList.remove('visible');
      dom.anonProgressBar.style.width = '0%';
      dom.anonProgressBar.classList.remove('is-busy');
      dom.anonProgressText.textContent = '0%';
      if (dom.anonProgressLabel) dom.anonProgressLabel.textContent = '';
      if (dom.anonCancelScanBtn) dom.anonCancelScanBtn.style.display = 'none';
      return;
    }
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    dom.anonProgressWrap.classList.add('visible');
    dom.anonProgressBar.style.width = `${clamped}%`;
    dom.anonProgressBar.classList.toggle('is-busy', Boolean(busy));
    dom.anonProgressText.textContent = pctLabel !== null ? pctLabel : `${clamped}%`;
    if (dom.anonProgressLabel && label) {
      dom.anonProgressLabel.textContent = label;
      dom.anonProgressLabel.title = label;
    }
    if (dom.anonCancelScanBtn) {
      dom.anonCancelScanBtn.style.display = showCancel ? 'inline-block' : 'none';
    }
    if (label && dom.anonAiStatus) {
      dom.anonAiStatus.textContent = label;
      dom.anonAiStatus.className = 'anon-ai-status';
    }
  }

  async function runAutoScan(allDossier = false) {
    buildTimeline();
    if (timeline.length === 0) return;
    const regexList = getActiveRegexList();
    const aiTypes = getActiveAiTypes();
    const detectSigs = dom.anonPiiSig ? dom.anonPiiSig.checked : false;

    if (regexList.length === 0 && aiTypes.length === 0 && !detectSigs) {
      dom.anonSummary.textContent = 'Activa com a mínim un tipus de dada (DNI, Email, IA Noms...) o escriu una paraula clau.';
      return;
    }

    cancelScanRequested = false;
    dom.anonScanPageBtn.disabled = true;
    dom.anonScanAllBtn.disabled = true;
    if (dom.anonOcrPageBtn) dom.anonOcrPageBtn.disabled = true;
    let added = 0;
    let pagesWithHits = 0;
    let scannedPages = 0;

    const setAiStatus = (msg, isError = false) => {
      if (!dom.anonAiStatus) return;
      dom.anonAiStatus.textContent = msg;
      dom.anonAiStatus.className = `anon-ai-status${isError ? ' error' : ''}`;
    };

    try {
      const targetSlots = allDossier ? timeline : [getCurrentSlot()];
      const totalSlots = targetSlots.length;
      const prefix = aiTypes.length > 0 ? 'Pas 3/3 · ' : '';
      setScanProgress(
        4,
        `Preparant anàlisi de ${totalSlots} ${totalSlots === 1 ? 'pàgina' : 'pàgines'}...`,
        { busy: true }
      );

      for (let i = 0; i < totalSlots; i++) {
        if (cancelScanRequested) break;
        const slot = targetSlots[i];
        if (!slot) continue;

        const pageNum = i + 1;
        const pagePrefix = `${prefix}Processant pàgina ${pageNum} de ${totalSlots}`;
        const basePct = Math.round((i / totalSlots) * 100);
        setScanProgress(
          Math.max(4, basePct),
          `${pagePrefix} — ${slot.docTitle} (pàg. ${slot.localPageNum})...`,
          { busy: aiTypes.length > 0 }
        );
        await new Promise(r => setTimeout(r, 0));

        const detected = await detectPiiOnSlot(slot, regexList, aiTypes, (workerPct, msg, meta = {}) => {
          if (meta.phase === 'wasm' || meta.phase === 'model') {
            setScanProgress(
              typeof workerPct === 'number' ? workerPct : 15,
              msg || 'Carregant model IA...',
              { busy: Boolean(meta.busy) }
            );
          } else if (meta.phase === 'init') {
            setScanProgress(100, msg || 'Inicialitzant xarxa neuronal IA en memòria...', {
              busy: true,
              pctLabel: 'IA…'
            });
          } else if (meta.phase === 'ready') {
            setScanProgress(
              Math.max(4, basePct),
              `${pagePrefix} (iniciant detecció IA)...`,
              { busy: true }
            );
          } else if (meta.phase === 'infer' && meta.totalChunks) {
            const subFrac = (meta.chunk - 0.5) / meta.totalChunks;
            const livePct = Math.round(((i + subFrac) / totalSlots) * 100);
            const chunkInfo = meta.totalChunks > 1 ? ` · bloc ${meta.chunk}/${meta.totalChunks}` : '';
            setScanProgress(
              Math.max(5, Math.min(99, livePct)),
              `${pagePrefix} (IA${chunkInfo})...`,
              { busy: true }
            );
          } else if (msg) {
            setAiStatus(msg);
          }
        });

        scannedPages++;
        if (detected.length > 0) {
          const existing = getSlotBoxes(slot);
          const merged = [...existing];
          let addedThisPage = 0;
          detected.forEach(d => {
            const dup = merged.some(e => Math.abs(e.x - d.x) < 0.01 && Math.abs(e.y - d.y) < 0.01);
            if (!dup) {
              merged.push(d);
              added++;
              addedThisPage++;
            }
          });
          if (addedThisPage > 0) {
            pagesWithHits++;
            setSlotBoxes(slot, merged);
          }
        }

        const donePct = Math.round(((i + 1) / totalSlots) * 100);
        setScanProgress(
          donePct,
          `${pagePrefix} completada (${added} trobades)`,
          { busy: pageNum < totalSlots }
        );
        if (slot === getCurrentSlot()) {
          drawOverlay();
          updateSidebar();
        }
      }

      const { total, affectedPages } = getTotalActiveRedactions();
      if (cancelScanRequested) {
        setAiStatus(`Anàlisi aturada després de ${scannedPages} fulls (${added} noves dades trobades conservades).`);
      } else {
        setAiStatus(
          added > 0
            ? `Escanejats ${scannedPages} ${scannedPages === 1 ? 'full' : 'fulls'}: +${added} noves dades en ${pagesWithHits} ${pagesWithHits === 1 ? 'full' : 'fulls'} (${total} actives en ${affectedPages} fulls). Usa «Seg. detecció ↷» per revisar-les.`
            : `Escanejats ${scannedPages} ${scannedPages === 1 ? 'full' : 'fulls'}: cap nova coincidència (per a escaneigs en imatge usa «OCR full» o dibuix manual).`
        );
      }

      drawOverlay();
      updateSidebar();

      if (added > 0 && !cancelScanRequested) {
        const currentBoxes = getSlotBoxes(getCurrentSlot());
        const firstActiveIdx = currentBoxes.findIndex(b => b.enabled !== false);
        if (firstActiveIdx >= 0) {
          focusedBoxIdx = firstActiveIdx;
          drawOverlay();
          updateSidebar();
          scrollToBox(currentBoxes[firstActiveIdx]);
        } else if (allDossier) {
          await jumpToNextDetection();
        }
      }
    } catch (err) {
      console.error('Error en detecció PII / IA:', err);
      setAiStatus(err.message || 'Error en la detecció automàtica.', true);
    } finally {
      setScanProgress(null);
      dom.anonScanPageBtn.disabled = false;
      dom.anonScanAllBtn.disabled = false;
      if (dom.anonOcrPageBtn) dom.anonOcrPageBtn.disabled = false;
    }
  }

  /**
   * OCR local (Tesseract.js en WebAssembly) sobre el canvas actual per detectar text
   * en PDFs escanejats en imatge i aplicar-hi els mateixos patrons PII / IA.
   */
  async function runOcrOnCurrentPage() {
    const slot = getCurrentSlot();
    if (!slot || !dom.anonCanvas) return;

    const regexList = getActiveRegexList();
    const aiTypes = getActiveAiTypes();
    if (regexList.length === 0 && aiTypes.length === 0) {
      dom.anonSummary.textContent = 'Activa com a mínim un tipus de dada (DNI, Email, IA Noms...) o escriu una paraula clau abans de fer OCR.';
      return;
    }

    const setAiStatus = (msg, isError = false) => {
      if (!dom.anonAiStatus) return;
      dom.anonAiStatus.textContent = msg;
      dom.anonAiStatus.className = `anon-ai-status${isError ? ' error' : ''}`;
    };

    dom.anonOcrPageBtn.disabled = true;
    dom.anonScanPageBtn.disabled = true;
    dom.anonScanAllBtn.disabled = true;

    try {
      setScanProgress(8, `OCR · Carregant motor Tesseract (pàgina ${slot.dossierPageNum}/${timeline.length})...`, {
        busy: true,
        showCancel: false
      });

      // Comprovem si el servidor FALCÓ té Tesseract OCR + idiomes (cat+spa) precarregats en local
      let hasLocalTesseract = false;
      if (window.location.protocol !== 'file:') {
        try {
          const probe = await fetch('lib/tesseract/tesseract.min.js', { method: 'HEAD' });
          hasLocalTesseract = probe.ok;
        } catch (_e) {
          hasLocalTesseract = false;
        }
      }

      if (typeof window.Tesseract === 'undefined') {
        await new Promise((resolve, reject) => {
          const s = document.createElement('script');
          s.src = hasLocalTesseract
            ? 'lib/tesseract/tesseract.min.js'
            : 'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js';
          s.onload = resolve;
          s.onerror = () => reject(new Error("No s'ha pogut carregar Tesseract.js."));
          document.head.appendChild(s);
        });
      }

      const ocrOptions = {
        logger: (m) => {
          if (m.status === 'loading tesseract core' || m.status === 'initializing tesseract') {
            setScanProgress(18, 'OCR · Inicialitzant motor WebAssembly...', { busy: true, showCancel: false });
          } else if (m.status === 'loading language traineddata') {
            const p = typeof m.progress === 'number' ? Math.round(20 + m.progress * 20) : 30;
            setScanProgress(p, 'OCR · Carregant diccionaris català i castellà...', { busy: true, showCancel: false });
          } else if (m.status === 'recognizing text' && typeof m.progress === 'number') {
            const p = Math.round(40 + m.progress * (aiTypes.length > 0 ? 45 : 58));
            setScanProgress(p, `OCR · Llegint escaneig (${Math.round(m.progress * 100)}%)...`, {
              busy: false,
              showCancel: false
            });
          }
        }
      };

      if (hasLocalTesseract) {
        const origin = window.location.origin;
        ocrOptions.workerPath = `${origin}/lib/tesseract/worker.min.js`;
        ocrOptions.corePath = `${origin}/lib/tesseract/core`;
        ocrOptions.langPath = `${origin}/lib/tesseract/lang`;
        ocrOptions.workerBlobURL = false;
      }

      const result = await window.Tesseract.recognize(dom.anonCanvas, 'spa+cat', ocrOptions);

      const words = result?.data?.words || [];
      const fullOcrText = result?.data?.text || '';
      const effectiveRegexList = [...regexList];

      if (aiTypes.length > 0 && window.FalcoAiNer && fullOcrText.trim().length > 5) {
        setScanProgress(88, 'OCR · Analitzant noms/entitats amb IA...', { busy: true, showCancel: false });
        const entities = await window.FalcoAiNer.detectEntities(fullOcrText, aiTypes, (p, msg, meta = {}) => {
          if (meta.phase === 'init') {
            setScanProgress(92, msg || 'OCR · Inicialitzant model IA en memòria...', {
              busy: true,
              pctLabel: 'IA…',
              showCancel: false
            });
          } else if (msg) {
            setScanProgress(typeof p === 'number' ? Math.max(85, Math.min(98, p)) : 90, msg, {
              busy: true,
              showCancel: false
            });
          }
        });
        appendAiEntityRegexes(effectiveRegexList, entities, ' (OCR)');
      }

      const cw = dom.anonCanvas.width || 1;
      const ch = dom.anonCanvas.height || 1;
      const existing = getSlotBoxes(slot);
      const merged = [...existing];
      let added = 0;

      for (const wObj of words) {
        const txt = (wObj.text || '').trim();
        if (!txt || !wObj.bbox) continue;
        for (const { label, regex } of effectiveRegexList) {
          regex.lastIndex = 0;
          if (regex.test(txt)) {
            const norm = {
              x: Math.max(0, (wObj.bbox.x0 - 3) / cw),
              y: Math.max(0, (wObj.bbox.y0 - 2) / ch),
              w: Math.min(1, (wObj.bbox.x1 - wObj.bbox.x0 + 6) / cw),
              h: Math.min(1, (wObj.bbox.y1 - wObj.bbox.y0 + 4) / ch),
              label: `${label} (OCR)`,
              matchedText: txt.slice(0, 32),
              enabled: true
            };
            const dup = merged.some(e => Math.abs(e.x - norm.x) < 0.01 && Math.abs(e.y - norm.y) < 0.01);
            if (!dup) {
              merged.push(norm);
              added++;
            }
            break;
          }
        }
      }

      setSlotBoxes(slot, merged);
      drawOverlay();
      updateSidebar();
      setAiStatus(added > 0 ? `OCR completat: ${added} noves dades detectades en aquest escaneig.` : 'OCR completat: cap nova coincidència.');
    } catch (err) {
      console.error('Error OCR:', err);
      setAiStatus(err.message || 'Error executant OCR.', true);
    } finally {
      setScanProgress(null);
      dom.anonOcrPageBtn.disabled = false;
      dom.anonScanPageBtn.disabled = false;
      dom.anonScanAllBtn.disabled = false;
    }
  }

  /**
   * Avança a la següent detecció activa (dins del full actual o saltant al següent full
   * del dossier amb deteccions), la ressalta i fa scroll automàtic per centrar-la al visor.
   */
  async function jumpToNextDetection() {
    if (timeline.length === 0) return;

    // 1. Primer provem la següent detecció activa dins del full actual
    const curBoxes = getSlotBoxes(getCurrentSlot());
    for (let i = focusedBoxIdx + 1; i < curBoxes.length; i++) {
      if (curBoxes[i].enabled !== false) {
        focusedBoxIdx = i;
        drawOverlay();
        updateSidebar();
        scrollToBox(curBoxes[i]);
        return;
      }
    }

    // 2. Si ja hem revisat totes les d'aquest full, saltem al següent full del dossier amb deteccions
    for (let offset = 1; offset <= timeline.length; offset++) {
      const nextPos = (currentPos + offset) % timeline.length;
      const boxes = getSlotBoxes(timeline[nextPos]);
      const firstActive = boxes.findIndex(b => b.enabled !== false);
      if (firstActive !== -1) {
        const changedPage = nextPos !== currentPos;
        currentPos = nextPos;
        focusedBoxIdx = firstActive;
        hoveredBoxIdx = -1;
        if (changedPage) {
          await renderCurrentPage();
        } else {
          drawOverlay();
          updateSidebar();
        }
        scrollToBox(boxes[firstActive]);
        return;
      }
    }
  }

  function getNormPointerPos(e) {
    const rect = dom.anonOverlay.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return { x, y };
  }

  function findBoxIndexAt(normPos) {
    const slot = getCurrentSlot();
    if (!slot) return -1;
    const boxes = getSlotBoxes(slot);
    // Busquem de l'última a la primera (la que està a dalt)
    for (let i = boxes.length - 1; i >= 0; i--) {
      const b = boxes[i];
      if (normPos.x >= b.x && normPos.x <= b.x + b.w && normPos.y >= b.y && normPos.y <= b.y + b.h) {
        return i;
      }
    }
    return -1;
  }

  function deleteBoxAtPos(normPos) {
    const slot = getCurrentSlot();
    if (!slot) return false;
    const hitIdx = findBoxIndexAt(normPos);
    if (hitIdx === -1) return false;
    const boxes = getSlotBoxes(slot);
    setSlotBoxes(slot, boxes.filter((_, i) => i !== hitIdx));
    hoveredBoxIdx = -1;
    if (focusedBoxIdx === hitIdx) focusedBoxIdx = -1;
    else if (focusedBoxIdx > hitIdx) focusedBoxIdx--;
    drawOverlay();
    updateSidebar();
    return true;
  }

  function init(changeCb = () => {}) {
    onStateChange = changeCb;
    cacheDom();

    // Controls de Zoom (+, −, Amplada, Sencera i Ctrl+Roda)
    if (dom.anonZoomInBtn) {
      dom.anonZoomInBtn.addEventListener('click', () => {
        zoomMode = 'custom';
        currentScale = Math.min(3.0, Math.round((currentScale + 0.25) * 100) / 100);
        renderCurrentPage();
      });
    }
    if (dom.anonZoomOutBtn) {
      dom.anonZoomOutBtn.addEventListener('click', () => {
        zoomMode = 'custom';
        currentScale = Math.max(0.4, Math.round((currentScale - 0.25) * 100) / 100);
        renderCurrentPage();
      });
    }
    if (dom.anonZoomFitWidthBtn) {
      dom.anonZoomFitWidthBtn.addEventListener('click', () => {
        zoomMode = 'fit-width';
        renderCurrentPage();
      });
    }
    if (dom.anonZoomFitPageBtn) {
      dom.anonZoomFitPageBtn.addEventListener('click', () => {
        zoomMode = 'fit-page';
        renderCurrentPage();
      });
    }
    if (dom.anonCanvasStage) {
      dom.anonCanvasStage.addEventListener('wheel', (e) => {
        if (!e.ctrlKey && !e.metaKey) return;
        e.preventDefault();
        zoomMode = 'custom';
        const delta = e.deltaY < 0 ? 0.2 : -0.2;
        currentScale = Math.max(0.4, Math.min(3.0, Math.round((currentScale + delta) * 100) / 100));
        renderCurrentPage();
      }, { passive: false });
    }

    dom.anonPrevBtn.addEventListener('click', () => {
      if (currentPos > 0) {
        currentPos--;
        hoveredBoxIdx = -1;
        focusedBoxIdx = -1;
        dom.anonCanvasStage.scrollTop = 0;
        renderCurrentPage();
      }
    });

    dom.anonNextBtn.addEventListener('click', () => {
      if (currentPos < timeline.length - 1) {
        currentPos++;
        hoveredBoxIdx = -1;
        focusedBoxIdx = -1;
        dom.anonCanvasStage.scrollTop = 0;
        renderCurrentPage();
      }
    });

    dom.anonDocJump.addEventListener('change', (e) => {
      const nextPos = parseInt(e.target.value, 10);
      if (!Number.isNaN(nextPos) && nextPos >= 0 && nextPos < timeline.length) {
        currentPos = nextPos;
        hoveredBoxIdx = -1;
        focusedBoxIdx = -1;
        dom.anonCanvasStage.scrollTop = 0;
        renderCurrentPage();
      }
    });

    // Clic dret o doble clic sobre una caixa per eliminar-la directament!
    dom.anonOverlay.addEventListener('contextmenu', (e) => {
      const pos = getNormPointerPos(e);
      if (deleteBoxAtPos(pos)) {
        e.preventDefault();
      }
    });

    dom.anonOverlay.addEventListener('dblclick', (e) => {
      const pos = getNormPointerPos(e);
      deleteBoxAtPos(pos);
    });

    dom.anonOverlay.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || !getCurrentSlot()) return;
      isDrawing = true;
      startNorm = getNormPointerPos(e);
      draftBox = { x: startNorm.x, y: startNorm.y, w: 0, h: 0 };
    });

    dom.anonOverlay.addEventListener('mousemove', (e) => {
      if (isDrawing) return;
      const pos = getNormPointerPos(e);
      const hit = findBoxIndexAt(pos);
      if (hit !== hoveredBoxIdx) {
        hoveredBoxIdx = hit;
        dom.anonOverlay.title = hit >= 0 ? 'Clic dret o doble clic per eliminar aquesta censura' : 'Arrossega per censurar una zona';
        drawOverlay();
      }
    });

    dom.anonOverlay.addEventListener('mouseleave', () => {
      if (!isDrawing && hoveredBoxIdx !== -1) {
        hoveredBoxIdx = -1;
        drawOverlay();
      }
    });

    window.addEventListener('mousemove', (e) => {
      if (!isDrawing || !startNorm) return;
      const pos = getNormPointerPos(e);
      draftBox = {
        x: Math.min(startNorm.x, pos.x),
        y: Math.min(startNorm.y, pos.y),
        w: Math.abs(pos.x - startNorm.x),
        h: Math.abs(pos.y - startNorm.y)
      };
      drawOverlay();
    });

    window.addEventListener('mouseup', () => {
      if (!isDrawing) return;
      isDrawing = false;
      const slot = getCurrentSlot();
      if (slot && draftBox && draftBox.w > 0.008 && draftBox.h > 0.006) {
        const boxes = [...getSlotBoxes(slot), { ...draftBox, label: 'Manual', enabled: true }];
        setSlotBoxes(slot, boxes);
      }
      draftBox = null;
      startNorm = null;
      drawOverlay();
      updateSidebar();
    });

    dom.anonScanPageBtn.addEventListener('click', () => runAutoScan(false));
    dom.anonScanAllBtn.addEventListener('click', () => runAutoScan(true));
    if (dom.anonCancelScanBtn) {
      dom.anonCancelScanBtn.addEventListener('click', () => {
        cancelScanRequested = true;
        if (dom.anonProgressLabel) {
          dom.anonProgressLabel.textContent = 'Aturant anàlisi en acabar el pas actual...';
        }
      });
    }
    if (dom.anonOcrPageBtn) {
      dom.anonOcrPageBtn.addEventListener('click', runOcrOnCurrentPage);
    }
    if (dom.anonNextHitBtn) {
      dom.anonNextHitBtn.addEventListener('click', jumpToNextDetection);
    }

    // Dreceres de teclat quan el Pas 2 està actiu i no s'escriu en un input
    document.addEventListener('keydown', (e) => {
      const panel2 = document.getElementById('stepPanel2');
      if (!panel2 || !panel2.classList.contains('active')) return;
      const tag = (document.activeElement?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

      if (e.key === 'ArrowLeft' && currentPos > 0) {
        e.preventDefault();
        currentPos--;
        hoveredBoxIdx = -1;
        focusedBoxIdx = -1;
        dom.anonCanvasStage.scrollTop = 0;
        renderCurrentPage();
      } else if (e.key === 'ArrowRight' && currentPos < timeline.length - 1) {
        e.preventDefault();
        currentPos++;
        hoveredBoxIdx = -1;
        focusedBoxIdx = -1;
        dom.anonCanvasStage.scrollTop = 0;
        renderCurrentPage();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        dom.anonUndoBtn.click();
      } else if (e.code === 'Space' && dom.anonPreviewMode) {
        e.preventDefault();
        dom.anonPreviewMode.checked = !dom.anonPreviewMode.checked;
        drawOverlay();
      }
    });

    dom.anonUndoBtn.addEventListener('click', () => {
      const slot = getCurrentSlot();
      if (!slot) return;
      const boxes = getSlotBoxes(slot);
      if (boxes.length > 0) {
        setSlotBoxes(slot, boxes.slice(0, -1));
        drawOverlay();
        updateSidebar();
      }
    });

    dom.anonClearPageBtn.addEventListener('click', () => {
      const slot = getCurrentSlot();
      if (!slot) return;
      hoveredBoxIdx = -1;
      focusedBoxIdx = -1;
      setSlotBoxes(slot, []);
      drawOverlay();
      updateSidebar();
    });

    dom.anonClearAllBtn.addEventListener('click', () => {
      timeline.forEach(slot => {
        if (slot.item.redactions) slot.item.redactions = {};
      });
      hoveredBoxIdx = -1;
      focusedBoxIdx = -1;
      onStateChange();
      drawOverlay();
      updateSidebar();
    });

    if (dom.anonPreviewMode) {
      dom.anonPreviewMode.addEventListener('change', drawOverlay);
    }
  }

  return { init, refresh };
})();
