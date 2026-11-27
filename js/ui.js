/**
 * FALCÓ — Interfície d'usuari (DOM, Drag & Drop, previsualització en viu i modal PDF)
 */
window.FalcoUI = (function () {
  let draggedIndex = null;
  let lastPreviewUrl = null;
  let currentStep = 1;

  const dom = {};

  const ICONS = {
    drag: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="9" cy="5" r="1"></circle><circle cx="9" cy="12" r="1"></circle><circle cx="9" cy="19" r="1"></circle><circle cx="15" cy="5" r="1"></circle><circle cx="15" cy="12" r="1"></circle><circle cx="15" cy="19" r="1"></circle></svg>`,
    pages: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"></rect><rect x="14" y="3" width="7" height="7"></rect><rect x="14" y="14" width="7" height="7"></rect><rect x="3" y="14" width="7" height="7"></rect></svg>`,
    shield: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path></svg>`,
    rotate: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8"></path><path d="M21 3v5h-5"></path></svg>`,
    up: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="18 15 12 9 6 15"></polyline></svg>`,
    down: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="6 9 12 15 18 9"></polyline></svg>`,
    trash: `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>`
  };

  function cacheDom() {
    const ids = [
      'dropzone', 'fileInput', 'projectFileInput', 'pdfList', 'statsText', 'generateBtn', 'previewPdfBtn',
      'statusBox', 'progressWrap', 'progressBar', 'indexPreviewContent', 'previewStageTitle',
      'indexPagesBadge', 'optIncludeIndex', 'indexOptionsSection', 'indexTitle', 'indexSubtitle', 'outputFilename',
      'optClickable', 'optBookmarks', 'optPageNumbers', 'optBackToIndex',
      'optShowDocPages', 'optShowDate', 'optNumberIndex', 'optStripMetadata', 'optFlattenAll',
      'pageNumberPos', 'watermarkText', 'qualityProfile', 'gsProfile', 'optGsGrayscale', 'gsGrayscaleWrap', 'gsStatusBadge',
      'sortAlphaBtn', 'addSectionBtn', 'anonTitlesBtn', 'saveProjectBtn', 'loadProjectBtn', 'clearAllBtn',
      'pdfModal', 'pdfModalFrame', 'closeModalBtn', 'modalDownloadBtn',
      'stepTab1', 'stepTab2', 'stepTab3', 'stepPanel1', 'stepPanel2', 'stepPanel3',
      'step1Meta', 'step2Meta', 'step3Meta', 'globalToast',
      'goToStep2Btn', 'goToStep3DirectBtn', 'backToStep1Btn', 'goToStep3Btn', 'backToStep2Btn'
    ];
    ids.forEach(id => { dom[id] = document.getElementById(id); });
  }

  function goToStep(stepNum) {
    currentStep = Math.min(3, Math.max(1, stepNum));
    [1, 2, 3].forEach(n => {
      dom[`stepTab${n}`].classList.toggle('active', n === currentStep);
      dom[`stepPanel${n}`].classList.toggle('active', n === currentStep);
    });
    if (currentStep === 2 && window.FalcoAnonymizer) FalcoAnonymizer.refresh();
    if (currentStep === 3) renderPreview();
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function getOptions() {
    return {
      includeIndex: dom.optIncludeIndex.checked,
      indexTitle: dom.indexTitle.value.trim() || 'ÍNDEX DE DOCUMENTS',
      indexSubtitle: dom.indexSubtitle.value.trim(),
      outputFilename: dom.outputFilename.value.trim() || 'FALCO_Documents.pdf',
      addClickable: dom.optClickable.checked,
      addBookmarks: dom.optBookmarks.checked,
      addPageNumbers: dom.optPageNumbers.checked,
      addBackToIndex: dom.optBackToIndex.checked,
      showDocPages: dom.optShowDocPages.checked,
      showDate: dom.optShowDate.checked,
      numberIndex: dom.optNumberIndex.checked,
      stripMetadata: dom.optStripMetadata.checked,
      flattenAll: dom.optFlattenAll.checked,
      pageNumberPos: dom.pageNumberPos.value,
      watermarkText: dom.watermarkText ? dom.watermarkText.value.trim() : '',
      qualityProfile: dom.qualityProfile ? dom.qualityProfile.value : 'high',
      gsProfile: dom.gsProfile && !dom.gsProfile.disabled ? dom.gsProfile.value : 'none',
      gsGrayscale: dom.optGsGrayscale ? dom.optGsGrayscale.checked : false
    };
  }

  function applyOptions(opts) {
    if (!opts) return;
    if (typeof opts.includeIndex === 'boolean') dom.optIncludeIndex.checked = opts.includeIndex;
    if (typeof opts.indexTitle === 'string') dom.indexTitle.value = opts.indexTitle;
    if (typeof opts.indexSubtitle === 'string') dom.indexSubtitle.value = opts.indexSubtitle;
    if (typeof opts.outputFilename === 'string') dom.outputFilename.value = opts.outputFilename;
    if (typeof opts.addClickable === 'boolean') dom.optClickable.checked = opts.addClickable;
    if (typeof opts.addBookmarks === 'boolean') dom.optBookmarks.checked = opts.addBookmarks;
    if (typeof opts.addPageNumbers === 'boolean') dom.optPageNumbers.checked = opts.addPageNumbers;
    if (typeof opts.addBackToIndex === 'boolean') dom.optBackToIndex.checked = opts.addBackToIndex;
    if (typeof opts.showDocPages === 'boolean') dom.optShowDocPages.checked = opts.showDocPages;
    if (typeof opts.showDate === 'boolean') dom.optShowDate.checked = opts.showDate;
    if (typeof opts.numberIndex === 'boolean') dom.optNumberIndex.checked = opts.numberIndex;
    if (typeof opts.stripMetadata === 'boolean') dom.optStripMetadata.checked = opts.stripMetadata;
    if (typeof opts.flattenAll === 'boolean') dom.optFlattenAll.checked = opts.flattenAll;
    if (typeof opts.pageNumberPos === 'string') dom.pageNumberPos.value = opts.pageNumberPos;
    if (typeof opts.watermarkText === 'string' && dom.watermarkText) dom.watermarkText.value = opts.watermarkText;
    if (typeof opts.qualityProfile === 'string' && dom.qualityProfile) dom.qualityProfile.value = opts.qualityProfile;
    if (typeof opts.gsProfile === 'string' && dom.gsProfile && !dom.gsProfile.disabled) dom.gsProfile.value = opts.gsProfile;
    if (typeof opts.gsGrayscale === 'boolean' && dom.optGsGrayscale) dom.optGsGrayscale.checked = opts.gsGrayscale;
    syncIndexControlsState();
  }

  function formatBytes(bytes) {
    if (!bytes || bytes < 1024) return `${bytes || 0} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  }

  async function initGhostscriptCapabilities() {
    const caps = await FalcoPdfEngine.checkServerCapabilities();
    if (caps.ghostscript) {
      dom.gsStatusBadge.textContent = `Ghostscript ${caps.ghostscriptVersion || 'actiu'}`;
      dom.gsStatusBadge.className = 'badge gs-ready';
      dom.gsProfile.disabled = false;
    } else {
      dom.gsStatusBadge.textContent = 'Requereix Docker / GS';
      dom.gsStatusBadge.className = 'badge gs-off';
      dom.gsStatusBadge.title = 'Arrenca FALCÓ amb Docker (docker compose up) o instal·la Ghostscript per habilitar la compressió sense perdre text';
      dom.gsProfile.value = 'none';
      dom.gsProfile.disabled = true;
    }
    const aiStatusEl = document.getElementById('anonAiStatus');
    if (aiStatusEl && caps.localAiModel && caps.localTransformers) {
      aiStatusEl.textContent = 'IA 100% local al servidor FALCÓ (0 consultes externes).';
    }
    syncIndexControlsState();
  }

  function syncIndexControlsState() {
    const enabled = dom.optIncludeIndex.checked;
    dom.indexOptionsSection.hidden = !enabled;
    dom.indexOptionsSection.classList.toggle('is-disabled-opt', !enabled);
    document.querySelectorAll('.index-only-opt').forEach(el => {
      el.classList.toggle('is-disabled-opt', !enabled);
    });
    const pagePosGroup = dom.pageNumberPos.closest('.form-group');
    if (pagePosGroup) {
      pagePosGroup.classList.toggle('is-disabled-opt', !dom.optPageNumbers.checked);
    }
    if (dom.gsGrayscaleWrap && dom.gsProfile) {
      const gsActive = !dom.gsProfile.disabled && dom.gsProfile.value !== 'none';
      dom.gsGrayscaleWrap.classList.toggle('is-disabled-opt', !gsActive);
    }
  }

  let toastTimer = null;

  function showToast(msg, type = 'info') {
    if (!dom.globalToast) {
      showStatus(msg, type);
      return;
    }
    dom.globalToast.textContent = msg;
    dom.globalToast.className = `global-toast visible ${type}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      dom.globalToast.classList.remove('visible');
    }, 3600);
  }

  function showStatus(msg, type = 'info') {
    dom.statusBox.textContent = msg;
    dom.statusBox.className = `status-box ${type}`;
  }

  function hideStatus() {
    dom.statusBox.className = 'status-box';
    dom.statusBox.textContent = '';
  }

  function setProgress(pct, message) {
    if (pct === null) {
      dom.progressWrap.classList.remove('visible');
      dom.progressBar.style.width = '0%';
      return;
    }
    dom.progressWrap.classList.add('visible');
    dom.progressBar.style.width = `${Math.min(100, Math.max(0, pct))}%`;
    if (message) showStatus(message, 'info');
  }

  async function handleFiles(fileList) {
    const validFiles = Array.from(fileList).filter(f =>
      f.type === 'application/pdf' ||
      f.type.startsWith('image/') ||
      /\.(pdf|png|jpe?g)$/i.test(f.name)
    );

    if (!validFiles.length) {
      showToast('Selecciona fitxers PDF o imatges (JPG/PNG) vàlids.', 'error');
      return;
    }

    let errors = 0;
    dom.dropzone.classList.add('is-loading');
    for (let i = 0; i < validFiles.length; i++) {
      const file = validFiles[i];
      dom.statsText.innerHTML = `Analitzant fitxer <strong>${i + 1}</strong> de <strong>${validFiles.length}</strong>: ${escapeHtml(file.name)}...`;
      try {
        const meta = await FalcoPdfEngine.inspectFile(file);
        FalcoState.addPdfItem(meta);
      } catch (err) {
        console.error('Error llegint fitxer:', file.name, err);
        errors++;
      }
    }
    dom.dropzone.classList.remove('is-loading');

    if (errors > 0) {
      showToast(`S'han afegit els fitxers, però ${errors} no s'han pogut llegir (poden estar malmesos o protegits).`, 'error');
    } else {
      showToast(`${validFiles.length} ${validFiles.length === 1 ? 'fitxer afegit' : 'fitxers afegits'} correctament.`, 'success');
    }
    render();
  }

  function updateStepBadges() {
    const items = FalcoState.getItems();
    const pdfItems = FalcoState.getPdfItems();
    const options = getOptions();
    const layout = FalcoPdfEngine.computeIndexLayout(items, options);
    const hasPdfs = pdfItems.length > 0;
    const totalRedactions = pdfItems.reduce((acc, it) => acc + FalcoState.getRedactionCount(it), 0);

    dom.step1Meta.textContent = hasPdfs
      ? `${pdfItems.length} ${pdfItems.length === 1 ? 'document' : 'documents'} · ${layout.totalFinalPages} pàg.`
      : 'Afegeix PDFs o imatges';
    dom.step2Meta.textContent = totalRedactions > 0
      ? `${totalRedactions} ${totalRedactions === 1 ? 'censura activa' : 'censures actives'}`
      : 'Opcional · Dossier sencer';
    dom.step3Meta.textContent = options.includeIndex
      ? (hasPdfs ? `Índex (${layout.numIndexPages} pàg.) + Exportar` : 'Previsualitza i descarrega')
      : 'Fusió directa sense índex';
  }

  function render() {
    const items = FalcoState.getItems();
    const pdfItems = FalcoState.getPdfItems();
    const options = getOptions();
    const layout = FalcoPdfEngine.computeIndexLayout(items, options);

    const hasPdfs = pdfItems.length > 0;
    dom.generateBtn.disabled = !hasPdfs;
    dom.previewPdfBtn.disabled = !hasPdfs;
    dom.goToStep2Btn.disabled = !hasPdfs;
    dom.goToStep3DirectBtn.disabled = !hasPdfs;
    updateStepBadges();

    if (items.length === 0) {
      dom.statsText.textContent = 'Cap document afegit encara';
      dom.pdfList.innerHTML = `
        <div class="empty-state">
          Afegeix fitxers PDF (o imatges JPG/PNG) per editar-ne els títols, organitzar-los en seccions i generar l'índex automàtic.
        </div>
      `;
      if (currentStep === 2 && window.FalcoAnonymizer) FalcoAnonymizer.refresh();
      renderPreview();
      return;
    }

    const totalDocsPages = pdfItems.reduce(
      (acc, it) => acc + FalcoPdfEngine.getEffectivePageCount(it),
      0
    );
    dom.statsText.innerHTML = options.includeIndex
      ? `<strong>${pdfItems.length}</strong> documents · <strong>${totalDocsPages}</strong> pàg. + <strong>${layout.numIndexPages}</strong> d'índex = <strong>${layout.totalFinalPages} pàgines totals</strong>`
      : `<strong>${pdfItems.length}</strong> documents · <strong>${layout.totalFinalPages} pàgines totals</strong> (sense índex)`;

    dom.pdfList.innerHTML = '';
    let docCounter = 0;

    items.forEach((item, idx) => {
      const row = document.createElement('div');
      row.className = `pdf-item${item.type === 'section' ? ' section-item' : ''}`;
      row.draggable = true;
      row.dataset.index = idx;

      if (item.type === 'section') {
        row.innerHTML = `
          <div class="drag-handle" title="Arrossega per moure la secció">${ICONS.drag}</div>
          <div class="item-index">§</div>
          <div class="item-content">
            <input type="text" class="title-input" value="${escapeHtml(item.title)}" placeholder="Nom de la secció (ex: Documentació tècnica)..." />
          </div>
          <div class="item-actions">
            <span class="section-pill">Secció</span>
            <button type="button" class="icon-btn move-up" ${idx === 0 ? 'disabled' : ''} title="Pujar">${ICONS.up}</button>
            <button type="button" class="icon-btn move-down" ${idx === items.length - 1 ? 'disabled' : ''} title="Baixar">${ICONS.down}</button>
            <button type="button" class="icon-btn delete" title="Eliminar secció">${ICONS.trash}</button>
          </div>
        `;
      } else {
        docCounter++;
        const orientText = item.orientations.join(' + ');
        let orientClass = 'orient-v';
        if (item.orientations.length > 1) orientClass = 'orient-mix';
        else if (item.orientations[0] === 'Horitzontal') orientClass = 'orient-h';

        const activeCount = FalcoPdfEngine.getEffectivePageCount(item);
        const isTrimmed = activeCount < item.pageCount;
        const rotatedCount = FalcoState.getRotatedPagesCount(item);

        const pagesText = isTrimmed
          ? `${activeCount}/${item.pageCount} pàgines`
          : `${item.pageCount} ${item.pageCount === 1 ? 'pàgina' : 'pàgines'}`;

        const rotBadge = rotatedCount > 0
          ? `<span class="badge rot-badge">${rotatedCount} ${rotatedCount === 1 ? 'girada' : 'girades'}</span>`
          : '';

        row.innerHTML = `
          <div class="drag-handle" title="Arrossega per canviar l'ordre">${ICONS.drag}</div>
          <div class="item-index">${docCounter}</div>
          <div class="item-content">
            <input type="text" class="title-input" value="${escapeHtml(item.title)}" placeholder="Títol que sortirà a l'índex..." />
            <div class="item-meta">
              <span title="${escapeHtml(item.filename)}">${escapeHtml(item.filename)}</span>
              <span>·</span>
              <button type="button" class="pages-pill-btn${isTrimmed || rotatedCount > 0 ? ' is-trimmed' : ''}" title="Veure miniatures, girar o excloure pàgines d'aquest PDF">
                ${ICONS.pages} ${pagesText} · <span>Veure / Girar</span>
              </button>
              <span class="badge ${orientClass}">${orientText}</span>
              ${rotBadge}
            </div>
          </div>
          <div class="item-actions">
            <button type="button" class="icon-btn move-up" ${idx === 0 ? 'disabled' : ''} title="Pujar">${ICONS.up}</button>
            <button type="button" class="icon-btn move-down" ${idx === items.length - 1 ? 'disabled' : ''} title="Baixar">${ICONS.down}</button>
            <button type="button" class="icon-btn delete" title="Eliminar">${ICONS.trash}</button>
          </div>
        `;

        row.querySelector('.pages-pill-btn').addEventListener('click', () => {
          FalcoPageSelector.open(idx, item, (savedIdx, selectedPages, pageRotations) => {
            FalcoState.setPageEdits(savedIdx, selectedPages, pageRotations);
            render();
          });
        });
      }

      row.querySelector('.title-input').addEventListener('input', (e) => {
        FalcoState.updateTitle(idx, e.target.value);
        renderPreview();
      });

      row.querySelector('.move-up').addEventListener('click', () => {
        if (FalcoState.moveItem(idx, idx - 1)) render();
      });
      row.querySelector('.move-down').addEventListener('click', () => {
        if (FalcoState.moveItem(idx, idx + 1)) render();
      });
      row.querySelector('.delete').addEventListener('click', () => {
        FalcoState.removeItem(idx);
        render();
      });

      // Drag & Drop per reordenar
      row.addEventListener('dragstart', (e) => {
        draggedIndex = idx;
        row.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
      });
      row.addEventListener('dragend', () => {
        row.classList.remove('dragging');
        draggedIndex = null;
      });
      row.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
      });
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (draggedIndex !== null && draggedIndex !== idx) {
          FalcoState.moveItem(draggedIndex, idx);
          render();
        }
      });

      dom.pdfList.appendChild(row);
    });

    if (currentStep === 2 && window.FalcoAnonymizer) FalcoAnonymizer.refresh();
    renderPreview();
  }

  function renderPreview() {
    const items = FalcoState.getItems();
    const pdfItems = FalcoState.getPdfItems();
    const options = getOptions();
    const layout = FalcoPdfEngine.computeIndexLayout(items, options);

    if (pdfItems.length === 0) {
      dom.previewStageTitle.textContent = options.includeIndex
        ? "Previsualització de la portada de l'Índex (A4)"
        : 'Resum de fusió directa (sense índex)';
      dom.indexPagesBadge.textContent = '0 pàgines';
      dom.indexPreviewContent.innerHTML = `
        <div class="a4-noindex-box">
          <strong>Cap document carregat</strong>
          Torna al Pas 1 per afegir PDFs o imatges.
        </div>
      `;
      return;
    }

    if (!options.includeIndex) {
      dom.previewStageTitle.textContent = 'Resum de fusió directa (sense índex)';
      dom.indexPagesBadge.textContent = `${layout.totalFinalPages} pàgines totals`;
      dom.indexPreviewContent.innerHTML = `
        <div class="a4-noindex-box">
          <strong>Mode fusió directa sense portada d'índex</strong>
          S'uniran <strong>${pdfItems.length} documents</strong> (${layout.totalFinalPages} pàgines totals) mantenint l'orientació original de cada full.
        </div>
      `;
      return;
    }

    dom.previewStageTitle.textContent = "Previsualització de la portada de l'Índex (A4)";
    dom.indexPagesBadge.textContent = `${layout.numIndexPages} ${layout.numIndexPages === 1 ? "pàgina d'índex" : "pàgines d'índex"}`;

    const dateStr = options.showDate
      ? `Data: ${new Date().toLocaleDateString('ca-ES', { day: '2-digit', month: '2-digit', year: 'numeric' })}`
      : '';
    const subParts = [escapeHtml(options.indexSubtitle), dateStr].filter(Boolean).join(' · ');

    let html = `<div class="preview-header"><span>${escapeHtml(options.indexTitle)}</span><span>PÀGINA</span></div>`;
    if (subParts) {
      html += `<div class="a4-preview-subtitle">${subParts}</div>`;
    }
    let docCounter = 0;

    items.forEach((item) => {
      if (item.type === 'section') {
        html += `<div class="preview-section">${escapeHtml(item.title || 'SECCIÓ')}</div>`;
      } else {
        docCounter++;
        const startPage = layout.itemStartPages.get(item.id) || '-';
        const activeCount = FalcoPdfEngine.getEffectivePageCount(item);
        const countLabel = options.showDocPages
          ? ` <span style="color:#556969;font-weight:400;">(${activeCount} pàg.)</span>`
          : '';
        html += `
          <div class="preview-row">
            <span class="preview-title">${docCounter}. ${escapeHtml(item.title || item.filename)}${countLabel}</span>
            <span class="preview-dots"></span>
            <span class="preview-page">Pàg. ${startPage}</span>
          </div>
        `;
      }
    });

    dom.indexPreviewContent.innerHTML = html;
  }

  function downloadPdfBytes(bytes, filename) {
    let outName = filename.trim() || 'FALCO_Documents.pdf';
    if (!outName.toLowerCase().endsWith('.pdf')) outName += '.pdf';

    const blob = new Blob([bytes], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = outName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  async function runGeneration({ previewOnly = false } = {}) {
    const items = FalcoState.getItems();
    if (FalcoState.getPdfItems().length === 0) return;

    const options = getOptions();
    dom.generateBtn.disabled = true;
    dom.previewPdfBtn.disabled = true;

    try {
      const { bytes, totalPages, rawSize, finalSize, optimizedByGs } = await FalcoPdfEngine.generateMergedPdf(
        items,
        options,
        (pct, msg) => setProgress(pct, msg)
      );

      let sizeInfo = formatBytes(finalSize);
      if (optimizedByGs && rawSize > 0 && finalSize < rawSize) {
        const pctSaved = Math.round(((rawSize - finalSize) / rawSize) * 100);
        sizeInfo = `${formatBytes(finalSize)} (reduït un ${pctSaved}% des de ${formatBytes(rawSize)})`;
      }

      if (previewOnly) {
        if (lastPreviewUrl) URL.revokeObjectURL(lastPreviewUrl);
        lastPreviewUrl = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
        dom.pdfModalFrame.src = lastPreviewUrl;
        dom.pdfModal.classList.add('open');
        dom.modalDownloadBtn.onclick = () => downloadPdfBytes(bytes, options.outputFilename);
        showStatus(`Previsualització llesta: ${totalPages} pàgines · ${sizeInfo}`, 'success');
      } else {
        downloadPdfBytes(bytes, options.outputFilename);
        showStatus(`PDF generat i descarregat: ${totalPages} pàgines · ${sizeInfo}`, 'success');
      }
    } catch (err) {
      console.error('Error generant PDF:', err);
      showStatus(`Error en generar el PDF: ${err.message}`, 'error');
    } finally {
      setProgress(null);
      const hasPdfs = FalcoState.getPdfItems().length > 0;
      dom.generateBtn.disabled = !hasPdfs;
      dom.previewPdfBtn.disabled = !hasPdfs;
    }
  }

  // Llegeix recursivament fitxers si l'usuari arrossega carpetes senceres
  // IMPORTANT: captura `files` i `entries` de forma SÍNCRONA abans de fer cap `await`,
  // perquè els navegadors buiden `dataTransfer` just en sortir del torn actual.
  async function extractFilesFromDataTransfer(dataTransfer) {
    const directFiles = Array.from(dataTransfer.files || []);
    const items = dataTransfer.items;

    if (!items || !items.length || typeof items[0].webkitGetAsEntry !== 'function') {
      return directFiles;
    }

    const entries = [];
    let hasDirectory = false;
    for (let i = 0; i < items.length; i++) {
      try {
        const entry = items[i].webkitGetAsEntry();
        if (entry) {
          if (entry.isDirectory) hasDirectory = true;
          entries.push(entry);
        }
      } catch (_e) {
        // Fallback als fitxers directes
      }
    }

    // Si no s'ha arrossegat cap carpeta, retornem directament `directFiles` (més ràpid i 100% fiable)
    if (!hasDirectory) {
      return directFiles;
    }

    const collected = [];
    async function traverseEntry(entry) {
      if (entry.isFile) {
        await new Promise(resolve => entry.file(f => { collected.push(f); resolve(); }, () => resolve()));
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        const readBatch = () => new Promise(resolve => reader.readEntries(res => resolve(res), () => resolve([])));
        let batch = await readBatch();
        while (batch.length > 0) {
          for (const child of batch) await traverseEntry(child);
          batch = await readBatch();
        }
      }
    }

    for (const entry of entries) await traverseEntry(entry);
    collected.sort((a, b) => a.name.localeCompare(b.name, 'ca'));
    return collected.length ? collected : directFiles;
  }

  function bindEvents() {
    // Evita que el navegador obri mai un PDF arrossegat per error fora del dropzone
    window.addEventListener('dragover', (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
        e.preventDefault();
      }
    });
    window.addEventListener('drop', async (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
        e.preventDefault();
        dom.dropzone.classList.remove('dragover');
        // Si deixen anar fitxers a qualsevol lloc de la pantalla (fora del dropzone), els carreguem igualment!
        if (!dom.dropzone.contains(e.target)) {
          const files = await extractFilesFromDataTransfer(e.dataTransfer);
          if (files.length) {
            if (currentStep !== 1) goToStep(1);
            await handleFiles(files);
          }
        }
      }
    });

    // Navegació dels 3 passos
    [1, 2, 3].forEach(n => {
      dom[`stepTab${n}`].addEventListener('click', () => goToStep(n));
    });
    dom.goToStep2Btn.addEventListener('click', () => goToStep(2));
    dom.goToStep3DirectBtn.addEventListener('click', () => goToStep(3));
    dom.backToStep1Btn.addEventListener('click', () => goToStep(1));
    dom.goToStep3Btn.addEventListener('click', () => goToStep(3));
    dom.backToStep2Btn.addEventListener('click', () => goToStep(2));

    dom.dropzone.addEventListener('click', () => dom.fileInput.click());
    dom.dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      e.stopPropagation();
      dom.dropzone.classList.add('dragover');
    });
    dom.dropzone.addEventListener('dragleave', () => dom.dropzone.classList.remove('dragover'));
    dom.dropzone.addEventListener('drop', async (e) => {
      e.preventDefault();
      e.stopPropagation();
      dom.dropzone.classList.remove('dragover');
      const files = await extractFilesFromDataTransfer(e.dataTransfer);
      if (files.length) await handleFiles(files);
    });
    dom.fileInput.addEventListener('change', async (e) => {
      if (e.target.files?.length) {
        await handleFiles(e.target.files);
        dom.fileInput.value = '';
      }
    });

    dom.sortAlphaBtn.addEventListener('click', () => {
      FalcoState.sortAlphabetically();
      render();
    });
    dom.addSectionBtn.addEventListener('click', () => {
      FalcoState.addSection('NOVA SECCIÓ');
      render();
    });
    dom.anonTitlesBtn.addEventListener('click', () => {
      if (FalcoState.getPdfItems().length === 0) return;
      FalcoState.anonymizeTitles();
      render();
      showToast("Títols anonimitzats a 'Document 01, 02...'.", 'success');
    });
    dom.saveProjectBtn.addEventListener('click', () => {
      const data = FalcoState.exportProjectData(getOptions());
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'projecte.falco.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      showToast('Projecte desat (projecte.falco.json).', 'success');
    });
    dom.loadProjectBtn.addEventListener('click', () => dom.projectFileInput.click());
    dom.projectFileInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      dom.projectFileInput.value = '';
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        if (parsed.options) applyOptions(parsed.options);
        const { matched, missing } = FalcoState.applyProjectStructure(parsed.structure);
        render();
        if (missing.length > 0) {
          showToast(`Projecte aplicat (${matched} emparellats). Falten: ${missing.join(', ')}`, 'info');
        } else {
          showToast(`Projecte aplicat correctament (${matched} PDFs emparellats)!`, 'success');
        }
      } catch (err) {
        showToast(`No s'ha pogut llegir el projecte: ${err.message}`, 'error');
      }
    });
    dom.clearAllBtn.addEventListener('click', () => {
      if (FalcoState.getItems().length === 0) return;
      if (FalcoState.getPdfItems().length > 0 && !window.confirm('Segur que vols buidar tota la llista de documents i censures?')) {
        return;
      }
      FalcoState.clear();
      hideStatus();
      render();
      showToast('Llista buidada.', 'info');
    });

    window.addEventListener('beforeunload', (e) => {
      if (FalcoState.getPdfItems().length > 0) {
        e.preventDefault();
        e.returnValue = '';
      }
    });

    dom.optIncludeIndex.addEventListener('change', () => {
      syncIndexControlsState();
      render();
    });

    dom.optPageNumbers.addEventListener('change', syncIndexControlsState);
    if (dom.gsProfile) dom.gsProfile.addEventListener('change', syncIndexControlsState);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (dom.pdfModal.classList.contains('open')) {
          dom.pdfModal.classList.remove('open');
          dom.pdfModalFrame.src = 'about:blank';
        }
        if (window.FalcoPageSelector) FalcoPageSelector.close();
      }
    });

    [dom.indexTitle, dom.indexSubtitle, dom.optShowDocPages, dom.optShowDate].forEach(el => {
      el.addEventListener('input', renderPreview);
      el.addEventListener('change', renderPreview);
    });

    dom.generateBtn.addEventListener('click', () => runGeneration({ previewOnly: false }));
    dom.previewPdfBtn.addEventListener('click', () => runGeneration({ previewOnly: true }));

    dom.closeModalBtn.addEventListener('click', () => {
      dom.pdfModal.classList.remove('open');
      dom.pdfModalFrame.src = 'about:blank';
    });
    dom.pdfModal.addEventListener('click', (e) => {
      if (e.target === dom.pdfModal) {
        dom.pdfModal.classList.remove('open');
        dom.pdfModalFrame.src = 'about:blank';
      }
    });
  }

  function init() {
    cacheDom();
    if (window.FalcoPageSelector) FalcoPageSelector.init();
    if (window.FalcoAnonymizer) FalcoAnonymizer.init(updateStepBadges);
    syncIndexControlsState();
    initGhostscriptCapabilities();
    bindEvents();
    render();
  }

  return { init };
})();

document.addEventListener('DOMContentLoaded', () => FalcoUI.init());
