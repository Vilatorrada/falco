/**
 * FALCÓ — Motor PDF modular (pdf-lib)
 * - Inspecció de PDFs i imatges (JPG/PNG)
 * - Càlcul unificat de paginació de l'índex (amb suport per a seccions)
 * - Generació de l'índex paginat amb enllaços interns clicables
 * - Creació de marcadors laterals (PDF Outlines / Bookmarks)
 * - Peu de pàgina global i enllaç discret "Tornar a l'índex"
 */
window.FalcoPdfEngine = (function () {
  const A4_WIDTH = 595.28;
  const A4_HEIGHT = 841.89;

  const LAYOUT = {
    marginX: 52,
    usableWidth: A4_WIDTH - 104,
    titleColMaxWidth: A4_WIDTH - 104 - 115,
    firstPageTopWithSub: 142,
    firstPageTopNoSub: 120,
    otherPageTop: 82,
    bottomLimit: A4_HEIGHT - 65,
    lineHeight: 14.5
  };

  function getEffectivePageCount(item) {
    return Array.isArray(item.selectedPages) ? item.selectedPages.length : item.pageCount;
  }

  /**
   * Neteja les metadades del PDF final (autor, productor, creador, paraules clau...)
   * per evitar filtracions d'informació interna en compartir expedients.
   */
  function stripPdfMetadata(pdfDoc) {
    pdfDoc.setTitle('');
    pdfDoc.setAuthor('');
    pdfDoc.setSubject('');
    pdfDoc.setKeywords([]);
    pdfDoc.setProducer('');
    pdfDoc.setCreator('');
  }

  function sanitizeForWinAnsi(str) {
    return String(str || '')
      .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
      .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
      .replace(/[\u2013\u2014]/g, '-')
      .replace(/\u2026/g, '...')
      .replace(/[^\x00-\xFF]/g, '');
  }

  function cleanTitleFromFilename(filename) {
    return String(filename || '')
      .replace(/\.(pdf|png|jpe?g)$/i, '')
      .replace(/[_-]+/g, ' ')
      .trim();
  }

  function wrapText(text, measureFn, maxWidth) {
    const words = String(text || '').split(/\s+/).filter(Boolean);
    if (words.length === 0) return [''];

    // Si una paraula sola (ex. nom de fitxer llarg o URL) supera maxWidth, la trenquem netament
    const safeWords = [];
    for (const w of words) {
      if (measureFn(w) <= maxWidth) {
        safeWords.push(w);
      } else {
        let chunk = '';
        for (const ch of w) {
          if (chunk && measureFn(chunk + ch) > maxWidth) {
            safeWords.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        if (chunk) safeWords.push(chunk);
      }
    }

    const lines = [];
    let currentLine = safeWords[0];
    for (let i = 1; i < safeWords.length; i++) {
      const candidate = `${currentLine} ${safeWords[i]}`;
      if (measureFn(candidate) <= maxWidth) {
        currentLine = candidate;
      } else {
        lines.push(currentLine);
        currentLine = safeWords[i];
      }
    }
    lines.push(currentLine);
    return lines;
  }

  /**
   * Inspecciona un fitxer PDF o imatge (JPG/PNG) i retorna un objecte normalitzat
   * llest per afegir a FalcoState.
   */
  async function inspectFile(file) {
    const { PDFDocument } = PDFLib;
    const lowerName = file.name.toLowerCase();
    const rawBuffer = await file.arrayBuffer();

    // Suport per a imatges JPG/PNG convertides automàticament a PDF de 1 pàgina
    if (/\.(png|jpe?g)$/i.test(lowerName) || file.type.startsWith('image/')) {
      const tempDoc = await PDFDocument.create();
      const embedded = lowerName.endsWith('.png') || file.type === 'image/png'
        ? await tempDoc.embedPng(rawBuffer)
        : await tempDoc.embedJpg(rawBuffer);

      const { width, height } = embedded.scale(1);
      const isLandscape = width > height;
      const pageW = isLandscape ? A4_HEIGHT : A4_WIDTH;
      const pageH = isLandscape ? A4_WIDTH : A4_HEIGHT;
      const page = tempDoc.addPage([pageW, pageH]);

      const margin = 24;
      const scale = Math.min((pageW - margin * 2) / width, (pageH - margin * 2) / height);
      const drawW = width * scale;
      const drawH = height * scale;

      page.drawImage(embedded, {
        x: (pageW - drawW) / 2,
        y: (pageH - drawH) / 2,
        width: drawW,
        height: drawH
      });

      const pdfBytes = await tempDoc.save();
      return {
        filename: file.name,
        title: cleanTitleFromFilename(file.name),
        arrayBuffer: pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength),
        pageCount: 1,
        orientations: [isLandscape ? 'Horitzontal' : 'Vertical']
      };
    }

    // Fitxer PDF estàndard
    const pdfDoc = await PDFDocument.load(rawBuffer, { ignoreEncryption: true });
    const pages = pdfDoc.getPages();
    if (pages.length === 0) {
      throw new Error('El PDF no conté cap pàgina.');
    }

    const orients = new Set();
    for (const page of pages) {
      const { width, height } = page.getSize();
      const rot = ((page.getRotation().angle || 0) % 360 + 360) % 360;
      const effectiveW = (rot === 90 || rot === 270) ? height : width;
      const effectiveH = (rot === 90 || rot === 270) ? width : height;

      if (effectiveW > effectiveH * 1.05) orients.add('Horitzontal');
      else if (effectiveH > effectiveW * 1.05) orients.add('Vertical');
      else orients.add('Quadrat');
    }

    return {
      filename: file.name,
      title: cleanTitleFromFilename(file.name),
      arrayBuffer: rawBuffer,
      pageCount: pages.length,
      orientations: Array.from(orients)
    };
  }

  /**
   * Calcula la distribució exacta de l'índex (usat tant per la previsualització com pel motor PDF).
   * Si es passa `fontBold` (pdf-lib), mesura amb precisió tipogràfica real; sinó fa una estimació fidel.
   */
  function computeIndexLayout(items, options, fontBold = null) {
    const pdfCount = items.filter(it => it.type === 'pdf').length;
    if (pdfCount === 0) {
      return {
        numIndexPages: 0,
        pagesItems: [],
        itemStartPages: new Map(),
        totalFinalPages: 0
      };
    }

    // Mode només fusió (sense pàgines d'índex)
    if (options.includeIndex === false) {
      const itemStartPages = new Map();
      const flatEntries = [];
      let runningPage0 = 0;
      let docNumber = 0;

      items.forEach((item) => {
        if (item.type === 'pdf') {
          docNumber++;
          const activeCount = Array.isArray(item.selectedPages) ? item.selectedPages.length : item.pageCount;
          const cleanTitle = sanitizeForWinAnsi((item.title || item.filename || `Document ${docNumber}`).trim());
          itemStartPages.set(item.id, runningPage0 + 1);
          flatEntries.push({
            type: 'pdf',
            id: item.id,
            docNumber,
            title: cleanTitle,
            pageCount: activeCount,
            targetPage0: runningPage0
          });
          runningPage0 += activeCount;
        }
      });

      return {
        numIndexPages: 0,
        pagesItems: [flatEntries],
        itemStartPages,
        totalFinalPages: runningPage0
      };
    }

    const hasSubtitle = Boolean((options.indexSubtitle || '').trim() || options.showDate);
    const firstPageTop = hasSubtitle ? LAYOUT.firstPageTopWithSub : LAYOUT.firstPageTopNoSub;

    const measureFn = fontBold
      ? (txt) => fontBold.widthOfTextAtSize(txt, 10.5)
      : (txt) => txt.length * 6.0;

    const pagesItems = [[]];
    let currentY = firstPageTop;
    let docNumber = 0;

    items.forEach((item) => {
      if (item.type === 'section') {
        const cleanSec = sanitizeForWinAnsi((item.title || 'SECCIÓ').trim()).toUpperCase();
        const rowHeight = 26;
        if (currentY + rowHeight > LAYOUT.bottomLimit && pagesItems[pagesItems.length - 1].length > 0) {
          pagesItems.push([]);
          currentY = LAYOUT.otherPageTop;
        }
        pagesItems[pagesItems.length - 1].push({
          type: 'section',
          id: item.id,
          title: cleanSec,
          yTopFromTop: currentY,
          rowHeight
        });
        currentY += rowHeight + 4;
      } else {
        docNumber++;
        const activeCount = Array.isArray(item.selectedPages) ? item.selectedPages.length : item.pageCount;
        const cleanTitle = sanitizeForWinAnsi((item.title || item.filename || `Document ${docNumber}`).trim());
        const fullTitle = `${docNumber}. ${cleanTitle}`;
        const lines = wrapText(fullTitle, measureFn, LAYOUT.titleColMaxWidth);
        const rowHeight = Math.max(24, lines.length * LAYOUT.lineHeight + 9);

        if (currentY + rowHeight > LAYOUT.bottomLimit && pagesItems[pagesItems.length - 1].length > 0) {
          pagesItems.push([]);
          currentY = LAYOUT.otherPageTop;
        }

        pagesItems[pagesItems.length - 1].push({
          type: 'pdf',
          id: item.id,
          docNumber,
          title: cleanTitle,
          lines,
          pageCount: activeCount,
          yTopFromTop: currentY,
          rowHeight
        });
        currentY += rowHeight;
      }
    });

    const numIndexPages = pagesItems.length;
    const itemStartPages = new Map();
    let runningPage0 = numIndexPages;

    for (const pageGroup of pagesItems) {
      for (const entry of pageGroup) {
        if (entry.type === 'pdf') {
          entry.targetPage0 = runningPage0;
          itemStartPages.set(entry.id, runningPage0 + 1); // 1-based
          runningPage0 += entry.pageCount;
        }
      }
    }

    return {
      numIndexPages,
      pagesItems,
      itemStartPages,
      totalFinalPages: runningPage0
    };
  }

  /**
   * Afegeix un enllaç intern clicable (Link Annotation) sobre un rectangle d'una pàgina.
   */
  function addInternalLink(mergedPdf, sourcePage, targetPageRef, rect) {
    const { PDFName, PDFArray } = PDFLib;
    const linkAnnot = mergedPdf.context.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: rect,
      Border: [0, 0, 0],
      Dest: [targetPageRef, 'XYZ', null, null, null]
    });
    const linkAnnotRef = mergedPdf.context.register(linkAnnot);

    let annots = sourcePage.node.lookup(PDFName.of('Annots'), PDFArray);
    if (!annots) {
      annots = mergedPdf.context.obj([]);
      sourcePage.node.set(PDFName.of('Annots'), annots);
    }
    annots.push(linkAnnotRef);
  }

  /**
   * Genera l'arbre de marcadors laterals (PDF Outlines / Bookmarks) natiu.
   */
  function addPdfBookmarks(mergedPdf, entries, indexTitle, allPages, includeIndex = true) {
    const { PDFName, PDFHexString } = PDFLib;
    const context = mergedPdf.context;

    const bookmarkList = [];
    if (includeIndex && allPages[0]) {
      bookmarkList.push({ title: indexTitle, pageRef: allPages[0].ref });
    }

    for (const entry of entries) {
      if (entry.type === 'pdf' && allPages[entry.targetPage0]) {
        bookmarkList.push({
          title: `${entry.docNumber}. ${entry.title}`,
          pageRef: allPages[entry.targetPage0].ref
        });
      }
    }

    if (bookmarkList.length === 0) return;

    const outlineRootRef = context.nextRef();
    const itemRefs = bookmarkList.map(() => context.nextRef());

    bookmarkList.forEach((bm, i) => {
      const dictObj = {
        Title: PDFHexString.fromText(bm.title),
        Parent: outlineRootRef,
        Dest: [bm.pageRef, 'XYZ', null, null, null]
      };
      if (i > 0) dictObj.Prev = itemRefs[i - 1];
      if (i < bookmarkList.length - 1) dictObj.Next = itemRefs[i + 1];
      context.assign(itemRefs[i], context.obj(dictObj));
    });

    const outlineRoot = context.obj({
      Type: 'Outlines',
      First: itemRefs[0],
      Last: itemRefs[itemRefs.length - 1],
      Count: bookmarkList.length
    });
    context.assign(outlineRootRef, outlineRoot);
    mergedPdf.catalog.set(PDFName.of('Outlines'), outlineRootRef);
  }

  /**
   * Dibuixa totes les pàgines de l'índex amb la identitat visual de FALCÓ.
   */
  function renderIndexPages(mergedPdf, indexPages, allPages, layout, options, fonts) {
    const { rgb } = PDFLib;
    const { fontRegular, fontBold } = fonts;

    const olive = rgb(0.337, 0.451, 0.176);     // #56732D (verd exacte icona)
    const darkSlate = rgb(0.141, 0.235, 0.235); // #243C3C (contorn exacte icona)
    const gold = rgb(0.808, 0.659, 0.227);      // #CEA83A (daurat exacte icona)
    const muted = rgb(0.333, 0.412, 0.412);     // #556969
    const rowBg = rgb(0.949, 0.965, 0.925);     // #F2F6EC
    const secBg = rgb(0.984, 0.969, 0.914);     // #FBF7E9
    const borderCol = rgb(0.835, 0.867, 0.816); // #D5DDD0

    const indexTitle = sanitizeForWinAnsi((options.indexTitle || 'ÍNDEX DE DOCUMENTS').trim());
    const dateStr = options.showDate
      ? new Date().toLocaleDateString('ca-ES', { day: '2-digit', month: '2-digit', year: 'numeric' })
      : '';
    const subtitleParts = [sanitizeForWinAnsi((options.indexSubtitle || '').trim()), dateStr ? `Data: ${dateStr}` : ''].filter(Boolean);
    const fullSubtitle = subtitleParts.join('  ·  ');

    const rightX = A4_WIDTH - LAYOUT.marginX;

    layout.pagesItems.forEach((items, pIdx) => {
      const page = indexPages[pIdx];

      // Barra superior decorativa (verd oliva + filet daurat)
      page.drawRectangle({ x: 0, y: A4_HEIGHT - 8, width: A4_WIDTH, height: 8, color: olive });
      page.drawRectangle({ x: 0, y: A4_HEIGHT - 10.5, width: A4_WIDTH, height: 2.5, color: gold });

      let colHeaderTopY;
      if (pIdx === 0) {
        page.drawText(indexTitle, {
          x: LAYOUT.marginX,
          y: A4_HEIGHT - 56,
          size: 19,
          font: fontBold,
          color: darkSlate
        });

        let lineTopY = 74;
        if (fullSubtitle) {
          page.drawText(fullSubtitle, {
            x: LAYOUT.marginX,
            y: A4_HEIGHT - 76,
            size: 10,
            font: fontRegular,
            color: muted
          });
          lineTopY = 92;
        }

        page.drawLine({
          start: { x: LAYOUT.marginX, y: A4_HEIGHT - lineTopY },
          end: { x: rightX, y: A4_HEIGHT - lineTopY },
          thickness: 1.8,
          color: olive
        });
        colHeaderTopY = lineTopY + 18;
      } else {
        page.drawText(`${indexTitle} (continuació)`, {
          x: LAYOUT.marginX,
          y: A4_HEIGHT - 46,
          size: 12,
          font: fontBold,
          color: muted
        });
        page.drawLine({
          start: { x: LAYOUT.marginX, y: A4_HEIGHT - 54 },
          end: { x: rightX, y: A4_HEIGHT - 54 },
          thickness: 1,
          color: borderCol
        });
        colHeaderTopY = 70;
      }

      // Capçaleres de columna
      page.drawText('DOCUMENT', {
        x: LAYOUT.marginX + 6,
        y: A4_HEIGHT - colHeaderTopY,
        size: 8.5,
        font: fontBold,
        color: muted
      });
      const pageColW = fontBold.widthOfTextAtSize('PÀGINA', 8.5);
      page.drawText('PÀGINA', {
        x: rightX - pageColW - 6,
        y: A4_HEIGHT - colHeaderTopY,
        size: 8.5,
        font: fontBold,
        color: muted
      });

      let zebraCount = 0;
      items.forEach((entry) => {
        const rectTopY = A4_HEIGHT - entry.yTopFromTop;
        const rectBottomY = rectTopY - entry.rowHeight + 2;

        if (entry.type === 'section') {
          zebraCount = 0;
          page.drawRectangle({
            x: LAYOUT.marginX,
            y: rectBottomY,
            width: LAYOUT.usableWidth,
            height: entry.rowHeight - 2,
            color: secBg
          });
          page.drawRectangle({
            x: LAYOUT.marginX,
            y: rectBottomY,
            width: 3.5,
            height: entry.rowHeight - 2,
            color: gold
          });
          page.drawText(entry.title, {
            x: LAYOUT.marginX + 10,
            y: rectBottomY + 8,
            size: 9.5,
            font: fontBold,
            color: darkSlate
          });
          return;
        }

        if (zebraCount % 2 === 0) {
          page.drawRectangle({
            x: LAYOUT.marginX,
            y: rectBottomY,
            width: LAYOUT.usableWidth,
            height: entry.rowHeight - 2,
            color: rowBg
          });
        }
        zebraCount++;

        const pageStr = `Pàg. ${entry.targetPage0 + 1}`;
        const pageStrW = fontBold.widthOfTextAtSize(pageStr, 10.5);

        let metaStr = '';
        let metaW = 0;
        if (options.showDocPages) {
          metaStr = entry.pageCount === 1 ? '(1 pàg.)' : `(${entry.pageCount} pàg.)`;
          metaW = fontRegular.widthOfTextAtSize(metaStr, 8.5) + 8;
        }

        let textY = rectTopY - 15;
        let lastLineEndX = LAYOUT.marginX + 8;
        entry.lines.forEach((lineStr, lineIdx) => {
          const f = lineIdx === 0 ? fontBold : fontRegular;
          page.drawText(lineStr, {
            x: LAYOUT.marginX + 8,
            y: textY,
            size: 10.5,
            font: f,
            color: darkSlate
          });
          if (lineIdx === entry.lines.length - 1) {
            lastLineEndX = LAYOUT.marginX + 8 + f.widthOfTextAtSize(lineStr, 10.5);
          }
          textY -= LAYOUT.lineHeight;
        });

        const baselineLast = textY + LAYOUT.lineHeight;
        const pageNumX = rightX - pageStrW - 8;
        const metaX = pageNumX - metaW;

        const dotsStartX = lastLineEndX + 8;
        const dotsEndX = (metaStr ? metaX : pageNumX) - 8;
        if (dotsEndX > dotsStartX + 12) {
          for (let xDot = dotsStartX; xDot < dotsEndX; xDot += 4.5) {
            page.drawCircle({ x: xDot, y: baselineLast + 3, size: 0.7, color: muted });
          }
        }

        if (metaStr) {
          page.drawText(metaStr, {
            x: metaX,
            y: baselineLast,
            size: 8.5,
            font: fontRegular,
            color: muted
          });
        }

        page.drawText(pageStr, {
          x: pageNumX,
          y: baselineLast,
          size: 10.5,
          font: fontBold,
          color: olive
        });

        if (options.addClickable && allPages[entry.targetPage0]) {
          addInternalLink(mergedPdf, page, allPages[entry.targetPage0].ref, [
            LAYOUT.marginX,
            rectBottomY,
            rightX,
            rectTopY
          ]);
        }
      });
    });
  }

  /**
   * Estampa números de pàgina globals i, opcionalment, un enllaç discret per tornar a l'índex.
   */
  function stampPageFooters(mergedPdf, allPages, numIndexPages, options, fontRegular) {
    const { rgb, degrees } = PDFLib;
    const totalPages = allPages.length;
    const startIdx = options.numberIndex ? 0 : numIndexPages;
    const indexPageRef = allPages[0].ref;

    for (let i = startIdx; i < totalPages; i++) {
      const p = allPages[i];
      const { width, height } = p.getSize();
      const rot = ((p.getRotation().angle % 360) + 360) % 360;
      const fontSize = 8.5;
      const marginSide = 26;
      const marginBottom = 16;

      // 1. Número de pàgina
      if (options.addPageNumbers) {
        const label = `Pàgina ${i + 1} de ${totalPages}`;
        const textW = fontRegular.widthOfTextAtSize(label, fontSize);
        const visualW = (rot === 90 || rot === 270) ? height : width;

        let visualX = visualW - marginSide - textW;
        if (options.pageNumberPos === 'bottom-left') visualX = marginSide;
        else if (options.pageNumberPos === 'bottom-center') visualX = (visualW - textW) / 2;

        if (rot === 0) {
          p.drawRectangle({
            x: visualX - 5,
            y: marginBottom - 3,
            width: textW + 10,
            height: fontSize + 6,
            color: rgb(1, 1, 1),
            opacity: 0.9,
            borderColor: rgb(0.84, 0.88, 0.82),
            borderWidth: 0.5
          });
          p.drawText(label, { x: visualX, y: marginBottom, size: fontSize, font: fontRegular, color: rgb(0.22, 0.28, 0.30) });
        } else if (rot === 90) {
          p.drawText(label, { x: width - marginBottom, y: visualX, size: fontSize, font: fontRegular, color: rgb(0.22, 0.28, 0.30), rotate: degrees(90) });
        } else if (rot === 270) {
          p.drawText(label, { x: marginBottom, y: height - visualX, size: fontSize, font: fontRegular, color: rgb(0.22, 0.28, 0.30), rotate: degrees(270) });
        } else if (rot === 180) {
          p.drawText(label, { x: width - visualX, y: height - marginBottom, size: fontSize, font: fontRegular, color: rgb(0.22, 0.28, 0.30), rotate: degrees(180) });
        }
      }

      // 2. Enllaç discret "Tornar a l'índex" (només si hi ha índex, a pàgines de documents i rotació 0)
      if (numIndexPages > 0 && options.addBackToIndex && i >= numIndexPages && rot === 0) {
        const backLabel = "Tornar a l'índex";
        const backW = fontRegular.widthOfTextAtSize(backLabel, 8);
        const backX = options.pageNumberPos === 'bottom-left' ? width - marginSide - backW : marginSide;
        const backY = marginBottom;

        p.drawRectangle({
          x: backX - 5,
          y: backY - 3,
          width: backW + 10,
          height: 14,
          color: rgb(0.95, 0.97, 0.94),
          opacity: 0.92,
          borderColor: rgb(0.75, 0.82, 0.72),
          borderWidth: 0.5
        });
        p.drawText(backLabel, {
          x: backX,
          y: backY,
          size: 8,
          font: fontRegular,
          color: rgb(0.30, 0.45, 0.15)
        });

        addInternalLink(mergedPdf, p, indexPageRef, [
          backX - 5,
          backY - 3,
          backX + backW + 5,
          backY + 11
        ]);
      }
    }
  }

  /**
   * Configura el worker local de PDF.js una sola vegada i carrega un document PDF.js
   * tant sota http:// (Node/Docker) com sota file://.
   */
  function loadPdfJsDocument(arrayBuffer) {
    if (typeof window.pdfjsLib === 'undefined') {
      throw new Error('PDF.js no està carregat.');
    }
    if (!window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';
    }
    const isFileProtocol = window.location.protocol === 'file:';
    return window.pdfjsLib.getDocument({
      data: new Uint8Array(arrayBuffer.slice(0)),
      disableWorker: isFileProtocol
    }).promise;
  }

  /**
   * Estampa una marca d'aigua diagonal discreta (ex: "COPIA ANONIMITZADA") sobre totes
   * les pàgines de documents (i opcionalment l'índex).
   */
  function stampWatermarks(allPages, numIndexPages, watermarkText, fontBold) {
    const cleanText = sanitizeForWinAnsi(watermarkText).trim();
    if (!cleanText) return;
    const { rgb, degrees } = PDFLib;

    for (let i = numIndexPages; i < allPages.length; i++) {
      const p = allPages[i];
      const { width, height } = p.getSize();
      const diag = Math.hypot(width, height);
      const fontSize = Math.max(24, Math.min(54, diag / Math.max(12, cleanText.length * 1.05)));
      const textW = fontBold.widthOfTextAtSize(cleanText, fontSize);

      const angleRad = Math.atan2(height, width);
      const angleDeg = (angleRad * 180) / Math.PI;
      const cx = width / 2 - (textW / 2) * Math.cos(angleRad);
      const cy = height / 2 - (textW / 2) * Math.sin(angleRad);

      p.drawText(cleanText, {
        x: cx,
        y: cy,
        size: fontSize,
        font: fontBold,
        color: rgb(0.34, 0.45, 0.18),
        opacity: 0.14,
        rotate: degrees(angleDeg)
      });
    }
  }

  /**
   * Rasteritza una pàgina específica amb PDF.js segons el perfil de qualitat (standard | high),
   * hi crema els rectangles negres de censura directament als píxels (redacció 100% irreversible)
   * i l'insereix com a nova pàgina al PDF final mantenint les dimensions exactes.
   */
  async function appendRedactedPage(mergedPdf, pdfJsDoc, pageIdx0, boxes, extraRotation = 0, qualityProfile = 'high') {
    const pageJs = await pdfJsDoc.getPage(pageIdx0 + 1);
    const totalRot = (pageJs.rotate + (extraRotation || 0)) % 360;
    const vp1 = pageJs.getViewport({ scale: 1, rotation: totalRot });
    const isStandard = qualityProfile === 'standard';
    const renderScale = isStandard ? 1.85 : 2.5; // ~135-150 DPI vs ~180-220 DPI
    const jpegQuality = isStandard ? 0.82 : 0.92;
    const vpHi = pageJs.getViewport({ scale: renderScale, rotation: totalRot });

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vpHi.width);
    canvas.height = Math.round(vpHi.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const renderParams = { canvasContext: ctx, viewport: vpHi };
    if (window.pdfjsLib && window.pdfjsLib.AnnotationMode) {
      // ENABLE (1) pinta el text dels camps de formulari i signatures dins la imatge abans de cremar censures
      renderParams.annotationMode = window.pdfjsLib.AnnotationMode.ENABLE;
    }
    await pageJs.render(renderParams).promise;

    // Cremem les caixes negres irreversibles directament sobre els píxels
    if (Array.isArray(boxes) && boxes.length > 0) {
      ctx.fillStyle = '#000000';
      boxes.forEach(b => {
        ctx.fillRect(
          Math.floor(b.x * canvas.width),
          Math.floor(b.y * canvas.height),
          Math.ceil(b.w * canvas.width),
          Math.ceil(b.h * canvas.height)
        );
      });
    }

    const dataUrl = canvas.toDataURL('image/jpeg', jpegQuality);
    const imgBytes = await fetch(dataUrl).then(r => r.arrayBuffer());
    const embeddedImg = await mergedPdf.embedJpg(imgBytes);

    const outPage = mergedPdf.addPage([vp1.width, vp1.height]);
    outPage.drawImage(embeddedImg, {
      x: 0,
      y: 0,
      width: vp1.width,
      height: vp1.height
    });
  }

  /**
   * Comprova si el servidor Node/Docker té Ghostscript disponible per a optimització
   * vectorial sense perdre selecció de text.
   */
  async function checkServerCapabilities() {
    if (window.location.protocol === 'file:') {
      return { ghostscript: false, ghostscriptVersion: null };
    }
    try {
      const res = await fetch('/api/capabilities', { cache: 'no-store' });
      if (!res.ok) return { ghostscript: false, ghostscriptVersion: null };
      return await res.json();
    } catch (_e) {
      return { ghostscript: false, ghostscriptVersion: null };
    }
  }

  /**
   * Envia el PDF al nostre propi servidor local/Docker perquè Ghostscript re-comprimeixi
   * imatges i deduplici fonts conservant el text 100% seleccionable i els enllaços.
   */
  async function optimizePdfViaGhostscript(pdfBytes, profile = 'ebook', grayscale = false) {
    const qs = new URLSearchParams({
      profile,
      grayscale: grayscale ? '1' : '0'
    });
    const res = await fetch(`/api/optimize-pdf?${qs.toString()}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/pdf' },
      body: pdfBytes
    });
    if (!res.ok) {
      let msg = `Error HTTP ${res.status}`;
      try {
        const errJson = await res.json();
        if (errJson.error) msg = errJson.error;
      } catch (_e) {}
      throw new Error(msg);
    }
    const outBuf = await res.arrayBuffer();
    return new Uint8Array(outBuf);
  }

  /**
   * Orquestra la fusió completa i retorna { bytes, totalPages, originalSize, finalSize, optimizedByGs }.
   */
  async function generateMergedPdf(items, options, onProgress = () => { }) {
    const { PDFDocument, StandardFonts, degrees } = PDFLib;
    const pdfItems = items.filter(it => it.type === 'pdf');
    if (pdfItems.length === 0) {
      throw new Error('Cal afegir com a mínim un document PDF.');
    }

    onProgress(5, 'Preparant document i índex...');
    const mergedPdf = await PDFDocument.create();
    const fontRegular = await mergedPdf.embedFont(StandardFonts.Helvetica);
    const fontBold = await mergedPdf.embedFont(StandardFonts.HelveticaBold);

    const layout = computeIndexLayout(items, options, fontBold);

    const includeIndex = options.includeIndex !== false;

    // 1. Crear pàgines de l'índex a l'inici (només si includeIndex està activat)
    const indexPages = [];
    if (includeIndex) {
      for (let i = 0; i < layout.numIndexPages; i++) {
        indexPages.push(mergedPdf.addPage([A4_WIDTH, A4_HEIGHT]));
      }
    }

    // 2. Copiar pàgines de cada PDF (preservant orientació/mida + redacció irreversible o aplanat si cal)
    for (let idx = 0; idx < pdfItems.length; idx++) {
      const item = pdfItems[idx];
      const pct = 10 + Math.round(((idx + 1) / pdfItems.length) * 65);
      onProgress(pct, `Processant (${idx + 1}/${pdfItems.length}): ${item.title || item.filename}`);

      const srcDoc = await PDFDocument.load(item.arrayBuffer, { ignoreEncryption: true });
      // Si el PDF té camps de formulari emplenats (AcroForm), els aplanem a vector abans de copiar
      // perquè els valors (NIF, nom, caselles X...) no es perdin en unir-los amb altres PDFs.
      try {
        const form = srcDoc.getForm();
        if (form && form.getFields().length > 0) {
          form.flatten();
        }
      } catch (_e) {
        // Alguns formularis signats o amb XFA no admeten flatten; mantenim les pàgines originals intactes
      }
      const indicesToCopy = Array.isArray(item.selectedPages) && item.selectedPages.length > 0
        ? item.selectedPages
        : srcDoc.getPageIndices();

      const itemRedactions = item.redactions || {};
      const activeBoxesFor = (pIdx) => (itemRedactions[pIdx] || []).filter(b => b.enabled !== false);
      const needsPdfJs = options.flattenAll || indicesToCopy.some(pIdx => activeBoxesFor(pIdx).length > 0);
      let pdfJsDoc = null;

      if (needsPdfJs && typeof window.pdfjsLib !== 'undefined') {
        pdfJsDoc = await loadPdfJsDocument(item.arrayBuffer);
      }

      try {
        for (const pageIdx0 of indicesToCopy) {
          const pageBoxes = activeBoxesFor(pageIdx0);
          const extraRot = FalcoState.getPageRotation(item, pageIdx0);
          const mustRasterize = pdfJsDoc && (options.flattenAll || pageBoxes.length > 0);

          if (mustRasterize) {
            await appendRedactedPage(mergedPdf, pdfJsDoc, pageIdx0, pageBoxes, extraRot, options.qualityProfile || 'high');
          } else {
            const [copiedPage] = await mergedPdf.copyPages(srcDoc, [pageIdx0]);
            if (extraRot) {
              const currentRot = copiedPage.getRotation().angle || 0;
              copiedPage.setRotation(degrees((currentRot + extraRot) % 360));
            }
            mergedPdf.addPage(copiedPage);
          }
        }
      } finally {
        if (pdfJsDoc && typeof pdfJsDoc.destroy === 'function') {
          await pdfJsDoc.destroy().catch(() => {});
        }
      }
    }

    const allPages = mergedPdf.getPages();

    // 3. Dibuixar l'índex i enllaços clicables (només si includeIndex està activat)
    if (includeIndex && layout.numIndexPages > 0) {
      onProgress(82, "Dibuixant l'índex paginat...");
      renderIndexPages(mergedPdf, indexPages, allPages, layout, options, { fontRegular, fontBold });
    }

    // 4. Afegir marcadors laterals (bookmarks)
    if (options.addBookmarks) {
      onProgress(88, 'Creant marcadors laterals (bookmarks)...');
      const flatEntries = layout.pagesItems.flat();
      const indexTitle = sanitizeForWinAnsi((options.indexTitle || 'ÍNDEX DE DOCUMENTS').trim());
      addPdfBookmarks(mergedPdf, flatEntries, indexTitle, allPages, includeIndex);
    }

    // 5. Peu de pàgina i enllaç "Tornar a l'índex"
    if (options.addPageNumbers || (includeIndex && options.addBackToIndex)) {
      onProgress(91, 'Numerant pàgines...');
      stampPageFooters(mergedPdf, allPages, includeIndex ? layout.numIndexPages : 0, options, fontRegular);
    }

    // 5b. Marca d'aigua diagonal opcional
    if (options.watermarkText && options.watermarkText.trim()) {
      onProgress(94, "Estampant marca d'aigua...");
      stampWatermarks(allPages, includeIndex ? layout.numIndexPages : 0, options.watermarkText, fontBold);
    }

    // 6. Neteja de metadades (anonimització bàsica)
    if (options.stripMetadata) {
      onProgress(96, 'Eliminant metadades del PDF...');
      stripPdfMetadata(mergedPdf);
    }

    onProgress(95, 'Empaquetant fitxer PDF (Object Streams)...');
    let bytes = await mergedPdf.save({ useObjectStreams: true });
    const rawSize = bytes.byteLength;
    let optimizedByGs = false;

    if (options.gsProfile && options.gsProfile !== 'none') {
      onProgress(97, `Optimitzant mida amb Ghostscript (${options.gsProfile}) conservant text seleccionable...`);
      bytes = await optimizePdfViaGhostscript(bytes, options.gsProfile, Boolean(options.gsGrayscale));
      optimizedByGs = true;
    }

    onProgress(100, 'PDF generat correctament!');

    return {
      bytes,
      totalPages: allPages.length,
      rawSize,
      finalSize: bytes.byteLength,
      optimizedByGs
    };
  }

  return {
    getEffectivePageCount,
    loadPdfJsDocument,
    checkServerCapabilities,
    inspectFile,
    computeIndexLayout,
    generateMergedPdf
  };
})();
