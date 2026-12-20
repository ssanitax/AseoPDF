/* global pdfjsLib, PDFLib, JSZip, XLSX, html2canvas, jspdf, docx */
window.AseoTools = window.AseoTools || {};

(function () {
  "use strict";
  const Aseo = window.Aseo;
  const simpleDropUI = Aseo.simpleDropUI;

  function htmlCanvasToPagedPdf(canvas, margins, cutsPx) {
    const { jsPDF } = jspdf;
    const pdf = new jsPDF({ unit: "pt", format: "a4" });
    const pageW = pdf.internal.pageSize.getWidth();
    const pageH = pdf.internal.pageSize.getHeight();
    const marginTop = margins.top;
    const marginBottom = margins.bottom;
    const marginLeft = margins.left;
    const marginRight = margins.right;
    const usableW = pageW - marginLeft - marginRight;
    const usableH = pageH - marginTop - marginBottom;
    const pxPerPt = canvas.width / usableW;
    const pageSlicePx = Math.max(1, Math.floor(usableH * pxPerPt));
    // cutsPx: bordes seguros (px del canvas) para no partir líneas ni filas.
    const k = cutsPx && cutsPx.scale ? cutsPx.scale : 1;
    const slices = sliceOnBlankRows(canvas, 0, canvas.height, pageSlicePx, (cutsPx && cutsPx.points) || [], k, (cutsPx && cutsPx.keeps) || []);

    slices.forEach(([y0, y1], pageIndex) => {
      const pageCanvas = cropCanvas(canvas, y0, y1);
      if (pageIndex > 0) pdf.addPage();
      pdf.addImage(pageCanvas.toDataURL("image/jpeg", 0.93), "JPEG", marginLeft, marginTop, usableW, pageCanvas.height / pxPerPt);
    });
    return pdf;
  }

  /* ——— Fuentes de Office → equivalentes libres con las mismas medidas ———
   * Si el ordenador tiene la fuente original (local) se usa esa; si no, se
   * descarga la equivalente métrica (Carlito = Calibri, Caladea = Cambria,
   * Arimo = Arial, Tinos = Times New Roman, Cousine = Courier New). Así las
   * líneas se cortan igual que en Word y el documento no se descuadra. */
  const FONT_CDN = "https://cdn.jsdelivr.net/fontsource/fonts";
  const OFFICE_FONTS = [
    { names: ["Calibri", "Calibri Light", "Aptos", "Carlito"], free: "carlito" },
    { names: ["Cambria", "Caladea"], free: "caladea" },
    { names: ["Arial", "Helvetica", "Liberation Sans", "Arimo"], free: "arimo" },
    { names: ["Times New Roman", "Times", "Liberation Serif", "Tinos"], free: "tinos" },
    { names: ["Courier New", "Courier", "Liberation Mono", "Cousine"], free: "cousine" },
  ];
  let officeFontsReady = null;

  function ensureOfficeFonts() {
    if (officeFontsReady) return officeFontsReady;
    const rules = [];
    OFFICE_FONTS.forEach(({ names, free }) => {
      names.forEach((name) => {
        [
          ["400", "normal"],
          ["700", "normal"],
          ["400", "italic"],
          ["700", "italic"],
        ].forEach(([weight, style]) => {
          rules.push(`@font-face{font-family:"${name}";font-weight:${weight};font-style:${style};font-display:block;` +
            `src:local("${name}${weight === "700" ? " Bold" : ""}${style === "italic" ? " Italic" : ""}"),` +
            `url("${FONT_CDN}/${free}@latest/latin-${weight}-${style}.woff2") format("woff2");}`);
        });
      });
    });
    const style = document.createElement("style");
    style.id = "aseo-office-fonts";
    style.textContent = rules.join("\n");
    document.head.appendChild(style);
    officeFontsReady = Promise.all(
      OFFICE_FONTS.flatMap(({ names }) =>
        ["400 12px", "700 12px", "italic 400 12px", "italic 700 12px"].map((spec) =>
          document.fonts.load(`${spec} "${names[0]}"`).catch(() => null)
        )
      )
    ).then(() => document.fonts.ready);
    return officeFontsReady;
  }

  /**
   * Decide dónde cortar un contenido alto en páginas sin partir líneas ni
   * filas: corta en el último "borde seguro" que quepa en la página.
   * Todas las medidas en px del canvas.
   */
  function computeSlices(totalPx, windowPx, boundaries, minFill = 0.4) {
    const sorted = [...new Set(boundaries.map((b) => Math.round(b)))].sort((a, b) => a - b);
    const slices = [];
    let start = 0;
    let guard = 0;
    while (start < totalPx - 1 && guard++ < 10000) {
      const limit = start + windowPx;
      if (limit >= totalPx) {
        slices.push([start, totalPx]);
        break;
      }
      let cut = limit;
      for (let i = sorted.length - 1; i >= 0; i--) {
        const b = sorted[i];
        if (b <= limit && b > start + windowPx * minFill) {
          cut = b;
          break;
        }
        if (b <= start) break;
      }
      slices.push([start, cut]);
      start = cut;
    }
    return slices;
  }

  /** Bordes inferiores (px CSS, relativos a root) de líneas de texto, filas, imágenes… */
  function safeCutPoints(root) {
    const top = root.getBoundingClientRect().top;
    const points = [];
    root.querySelectorAll("tr, li, img, table, h1, h2, h3, h4, h5, h6, hr").forEach((el) => {
      points.push(el.getBoundingClientRect().bottom - top);
    });
    // Final de cada línea dentro de los párrafos.
    const range = document.createRange();
    root.querySelectorAll("p").forEach((p) => {
      if (p.closest("tr")) return; // dentro de tablas manda la fila
      range.selectNodeContents(p);
      for (const r of range.getClientRects()) points.push(r.bottom - top);
      points.push(p.getBoundingClientRect().bottom - top);
    });
    return points;
  }

  /**
   * Ajusta un corte a la fila de píxeles en blanco más cercana (buscando
   * hacia arriba), para no partir nunca una línea de texto aunque las
   * medidas del DOM y la captura difieran en unos píxeles.
   */
  function snapToBlankRow(canvas, y, maxUp, minY) {
    const yi = Math.round(y);
    const from = Math.max(Math.round(minY) + 1, yi - Math.round(maxUp));
    if (yi <= from) return y;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    const band = ctx.getImageData(0, from, canvas.width, yi - from + 1).data;
    const rowLen = canvas.width * 4;
    for (let row = yi - from; row >= 0; row--) {
      let blank = true;
      const base = row * rowLen;
      for (let i = base; i < base + rowLen; i += 4) {
        if (band[i] < 235 || band[i + 1] < 235 || band[i + 2] < 235) {
          blank = false;
          break;
        }
      }
      if (blank) return from + row;
    }
    return y;
  }

  /**
   * Zonas que no se deben partir (px CSS relativos a root): cada título junto
   * con la primera línea de lo que le sigue, para no dejar títulos huérfanos
   * al final de una página.
   */
  function keepTogetherZones(root) {
    const top = root.getBoundingClientRect().top;
    const zones = [];
    const range = document.createRange();
    root.querySelectorAll("h1, h2, h3, h4, h5, h6, p[class*='eading'], p[class*='tulo'], p[class*='Title'], p[class*='title']").forEach((h) => {
      let next = h.nextElementSibling;
      while (next && !next.offsetHeight) next = next.nextElementSibling;
      if (!next) return;
      range.selectNodeContents(next);
      const firstLine = [...range.getClientRects()].find((r) => r.height > 0);
      const bottom = firstLine ? firstLine.bottom : next.getBoundingClientRect().top + 24;
      zones.push([h.getBoundingClientRect().top - top, bottom - top]);
    });
    return zones;
  }

  /** Reparte [start,total) en trozos de como mucho `window` px, cortando en blanco. */
  function sliceOnBlankRows(canvas, start, total, windowPx, cuts, k, keeps = []) {
    const out = [];
    let s = start;
    let guard = 0;
    while (s < total - 1 && guard++ < 10000) {
      const [, rawEnd] = computeSlices(total - s, windowPx, cuts.map((c) => c - s))[0];
      let e = s + rawEnd;
      if (e < total) {
        // Si el corte deja un título solo al final, se adelanta al título.
        const inZone = (y) => keeps.find(([a, b]) => a < y && y < b && a > s + windowPx * 0.3);
        let zone = inZone(e);
        if (zone) e = zone[0] - 1;
        e = snapToBlankRow(canvas, e, 40 * k, s + windowPx * 0.3);
        zone = inZone(e); // el ajuste a blanco podría caer entre título y texto
        if (zone) e = snapToBlankRow(canvas, zone[0] - 1, 40 * k, s + windowPx * 0.3);
      }
      out.push([s, e]);
      s = e;
    }
    return out;
  }

  function cropCanvas(canvas, y0, y1) {
    const c = document.createElement("canvas");
    c.width = canvas.width;
    c.height = Math.max(1, Math.round(y1 - y0));
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(canvas, 0, y0, canvas.width, c.height, 0, 0, canvas.width, c.height);
    return c;
  }

  const PX_TO_PT = 72 / 96;

  async function waitForImages(root) {
    const imgs = [...root.querySelectorAll("img")];
    await Promise.all(
      imgs.map((img) =>
        img.complete
          ? Promise.resolve()
          : new Promise((resolve) => {
              img.onload = resolve;
              img.onerror = resolve;
            })
      )
    );
  }


  async function renderDomToPagedPdf(host, margins) {
    await waitForImages(host);
    const points = safeCutPoints(host);
    const keeps = keepTogetherZones(host);
    const canvas = await html2canvas(host, {
      scale: 2,
      backgroundColor: "#ffffff",
      useCORS: true,
      logging: false,
      windowWidth: Math.max(host.scrollWidth, host.offsetWidth),
      windowHeight: Math.max(host.scrollHeight, host.offsetHeight),
    });
    const k = canvas.width / host.offsetWidth;
    return htmlCanvasToPagedPdf(canvas, margins, {
      points: points.map((p) => p * k),
      keeps: keeps.map(([a, b]) => [a * k, b * k]),
      scale: k,
    });
  }

  /**
   * Cada <section class="docx"> de docx-preview es una página de Word con su
   * tamaño y márgenes. Se usa ese tamaño (no siempre A4) y, si el contenido
   * no cabe en una página, se reparte en varias cortando entre líneas en vez
   * de encogerlo todo.
   */
  async function wordSectionsToPdf(sections, onProgress) {
    const { jsPDF } = jspdf;
    let pdf = null;
    const addPage = (wPt, hPt) => {
      const orientation = wPt > hPt ? "landscape" : "portrait";
      if (!pdf) pdf = new jsPDF({ unit: "pt", format: [wPt, hPt], orientation });
      else pdf.addPage([wPt, hPt], orientation);
    };

    for (let i = 0; i < sections.length; i++) {
      onProgress(i, sections.length);
      const sec = sections[i];
      const cs = getComputedStyle(sec);
      const widthPx = sec.offsetWidth;
      // docx-preview pone el alto de página como min-height.
      const pageHPx = parseFloat(cs.minHeight) || widthPx * (297 / 210);
      const padTop = parseFloat(cs.paddingTop) || 0;
      const padBottom = parseFloat(cs.paddingBottom) || 0;
      const contentHPx = sec.scrollHeight;
      const cuts = safeCutPoints(sec);
      const keepsCss = keepTogetherZones(sec);

      const scale = 2;
      const canvas = await html2canvas(sec, {
        scale,
        backgroundColor: "#ffffff",
        useCORS: true,
        logging: false,
        windowWidth: sec.scrollWidth,
        windowHeight: contentHPx,
      });
      const k = canvas.width / widthPx; // px canvas por px CSS
      const wPt = widthPx * PX_TO_PT;
      const hPt = pageHPx * PX_TO_PT;

      if (contentHPx <= pageHPx + 2) {
        addPage(wPt, hPt);
        const img = cropCanvas(canvas, 0, Math.min(canvas.height, pageHPx * k));
        pdf.addImage(img.toDataURL("image/jpeg", 0.95), "JPEG", 0, 0, wPt, (img.height / k) * PX_TO_PT);
        continue;
      }

      // Página desbordada: primera hoja hasta el margen inferior, las
      // siguientes con los mismos márgenes superior e inferior.
      const firstWindow = pageHPx - padBottom;
      const nextWindow = pageHPx - padTop - padBottom;
      const scaledCuts = cuts.map((c) => c * k);
      const end = (contentHPx - padBottom) * k;
      const keeps = keepsCss.map(([a, b]) => [a * k, b * k]);
      const [first] = sliceOnBlankRows(canvas, 0, end, firstWindow * k, scaledCuts, k, keeps);
      const rest = sliceOnBlankRows(canvas, first[1], end, nextWindow * k, scaledCuts, k, keeps);
      [first, ...rest].forEach(([y0, y1], idx) => {
        if (y1 - y0 < 2) return;
        addPage(wPt, hPt);
        const img = cropCanvas(canvas, y0, y1);
        const top = idx === 0 ? 0 : padTop * PX_TO_PT;
        pdf.addImage(img.toDataURL("image/jpeg", 0.95), "JPEG", 0, top, wPt, (img.height / k) * PX_TO_PT);
      });
    }
    return pdf;
  }

  /* ——— Word → PDF ——— */
  window.AseoTools["word-a-pdf"] = async function (body) {
    simpleDropUI(body, {
      lede: "Convierte un .docx a PDF respetando mejor páginas y márgenes del documento.",
      browse: "Elegir Word",
      runLabel: "Convertir a PDF",
      accept: ".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      multiple: false,
      filter: (f) => /\.docx$/i.test(f.name),
      onRun: async (files, { status }) => {
        if (!window.docx || typeof docx.renderAsync !== "function") {
          throw new Error("No se pudo cargar el visor de Word (docx-preview).");
        }

        Aseo.setStatus(status, "Leyendo documento…");
        const arrayBuffer = await files[0].arrayBuffer();

        const host = document.createElement("div");
        host.className = "docx-render-host";
        const bodyBox = document.createElement("div");
        const styleBox = document.createElement("div");
        host.appendChild(styleBox);
        host.appendChild(bodyBox);
        document.body.appendChild(host);

        try {
          Aseo.setStatus(status, "Renderizando como en Word…");
          await docx.renderAsync(arrayBuffer, bodyBox, styleBox, {
            className: "docx",
            inWrapper: true,
            breakPages: true,
            ignoreLastRenderedPageBreak: false,
            ignoreWidth: false,
            ignoreHeight: false,
            useBase64URL: true,
            renderHeaders: true,
            renderFooters: true,
            renderFootnotes: true,
            renderEndnotes: true,
          });

          await waitForImages(bodyBox);
          Aseo.setStatus(status, "Cargando fuentes…");
          await ensureOfficeFonts();

          const pages = [...bodyBox.querySelectorAll("section.docx")];

          if (pages.length) {
            const pdf = await wordSectionsToPdf(pages, (i, n) =>
              Aseo.setStatus(status, `Generando página ${i + 1}/${n}…`)
            );
            pdf.save(`${Aseo.baseName(files[0].name)}.pdf`);
            Aseo.setStatus(status, "PDF descargado.");
            return;
          } else {
            // Fallback si el documento no trae saltos de página detectables
            Aseo.setStatus(status, "Generando PDF…");
            const target = bodyBox.querySelector(".docx-wrapper") || bodyBox;
            const canvas = await html2canvas(target, {
              scale: 2,
              backgroundColor: "#ffffff",
              useCORS: true,
              logging: false,
              windowWidth: target.scrollWidth,
              windowHeight: target.scrollHeight,
            });
            const fallback = htmlCanvasToPagedPdf(canvas, {
              top: 72,
              bottom: 72,
              left: 72,
              right: 72,
            });
            fallback.save(`${Aseo.baseName(files[0].name)}.pdf`);
            Aseo.setStatus(status, "PDF descargado.");
          }
        } finally {
          host.remove();
        }
      },
    });
  };

  function xmlEscape(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function pdfItemFontSize(item) {
    const t = item.transform;
    if (!t) return 11;
    const size = Math.sqrt(t[0] * t[0] + t[1] * t[1]);
    return size > 0.5 ? size : Math.abs(t[3]) || 11;
  }

  function inferRunStyle(item, styles, page) {
    let name = item.fontName || "";
    try {
      const obj = page.commonObjs.get(item.fontName);
      if (obj && obj.name) name = String(obj.name);
    } catch (_) {
      /* ignore */
    }
    const style = (styles && styles[item.fontName]) || {};
    if (style.fontFamily) name += ` ${style.fontFamily}`;
    const n = name.toLowerCase();
    return {
      bold: /bold|black|heavy|demi|extrabold|semibold/.test(n),
      italic: /italic|oblique/.test(n),
      fontSize: pdfItemFontSize(item),
    };
  }

  function pdfPageToStyledLines(content, page) {
    const styles = content.styles || {};
    const lines = [];
    let current = null;
    let lastY = null;

    function pushLine() {
      if (!current || !current.runs.length) return;
      current.runs.forEach((r) => {
        r.text = r.text.replace(/\s+/g, " ");
      });
      current.runs = current.runs.filter((r) => r.text && r.text.trim());
      if (current.runs.length) {
        if (current.runs[0].text.startsWith(" ")) current.runs[0].text = current.runs[0].text.trimStart();
        const last = current.runs[current.runs.length - 1];
        last.text = last.text.trimEnd();
        lines.push(current);
      }
      current = null;
    }

    function sameStyle(a, b) {
      return (
        a &&
        b &&
        a.bold === b.bold &&
        a.italic === b.italic &&
        Math.abs(a.fontSize - b.fontSize) < 0.6
      );
    }

    for (const item of content.items) {
      const str = item.str || "";
      if (!str && !item.hasEOL) continue;
      const y = item.transform ? item.transform[5] : null;
      const style = inferRunStyle(item, styles, page);

      if (lastY !== null && y !== null && Math.abs(y - lastY) > 2.5) pushLine();

      if (!current) current = { runs: [], fontSize: style.fontSize };
      current.fontSize = Math.max(current.fontSize, style.fontSize);

      if (str) {
        const lastRun = current.runs[current.runs.length - 1];
        if (lastRun && sameStyle(lastRun, style)) lastRun.text += str;
        else {
          current.runs.push({
            text: str,
            bold: style.bold,
            italic: style.italic,
            fontSize: style.fontSize,
          });
        }
      }

      if (item.hasEOL) {
        pushLine();
        lastY = null;
      } else {
        lastY = y;
      }
    }
    pushLine();

    // Unir runs adyacentes pegando espacio si hace falta
    lines.forEach((line) => {
      for (let i = 1; i < line.runs.length; i++) {
        const prev = line.runs[i - 1];
        const cur = line.runs[i];
        if (!/\s$/.test(prev.text) && !/^\s/.test(cur.text)) {
          prev.text += " ";
        }
      }
      line.text = line.runs.map((r) => r.text).join("").trim();
    });

    return lines.filter((l) => l.text);
  }

  function runToXml(run) {
    const halfPts = Math.max(16, Math.round(run.fontSize * 2));
    const rPr = [
      run.bold ? "<w:b/>" : "",
      run.italic ? "<w:i/>" : "",
      `<w:sz w:val="${halfPts}"/>`,
      `<w:szCs w:val="${halfPts}"/>`,
    ].join("");
    return `<w:r><w:rPr>${rPr}</w:rPr><w:t xml:space="preserve">${xmlEscape(run.text)}</w:t></w:r>`;
  }

  function imageParagraphXml(relId, cx, cy) {
    return `<w:p>
      <w:r>
        <w:drawing>
          <wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
            xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"
            xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
            xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"
            distT="0" distB="0" distL="0" distR="0">
            <wp:extent cx="${cx}" cy="${cy}"/>
            <wp:docPr id="${relId.replace(/\D/g, "") || 1}" name="Pagina"/>
            <a:graphic>
              <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
                <pic:pic>
                  <pic:nvPicPr>
                    <pic:cNvPr id="0" name="page.png"/>
                    <pic:cNvPicPr/>
                  </pic:nvPicPr>
                  <pic:blipFill>
                    <a:blip r:embed="${relId}"/>
                    <a:stretch><a:fillRect/></a:stretch>
                  </pic:blipFill>
                  <pic:spPr>
                    <a:xfrm>
                      <a:off x="0" y="0"/>
                      <a:ext cx="${cx}" cy="${cy}"/>
                    </a:xfrm>
                    <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
                  </pic:spPr>
                </pic:pic>
              </a:graphicData>
            </a:graphic>
          </wp:inline>
        </w:drawing>
      </w:r>
    </w:p>`;
  }

  async function canvasToPngBlob(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("No se pudo capturar la página."))), "image/png");
    });
  }

  async function buildStyledDocx(pages) {
    // pages: [{ lines, imageBlob, width, height }]
    const zip = new JSZip();
    const media = zip.folder("word").folder("media");
    const bodyParts = [];
    const docRels = [
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>`,
    ];
    // document.xml.rels starts at rId2 for images; rId1 reserved unused in doc rels - use rIdImg
    const imageRels = [];

    const maxWidthEmu = 5486400; // ~6 in
    const emuPerPx = 9525; // 96 dpi approx

    for (let i = 0; i < pages.length; i++) {
      const page = pages[i];
      if (i > 0) bodyParts.push(`<w:p><w:r><w:br w:type="page"/></w:r></w:p>`);

      if (page.imageBlob) {
        const relId = `rId${i + 2}`;
        const fileName = `page-${i + 1}.png`;
        media.file(fileName, page.imageBlob);
        imageRels.push(
          `<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${fileName}"/>`
        );
        let cx = Math.round(page.width * emuPerPx);
        let cy = Math.round(page.height * emuPerPx);
        if (cx > maxWidthEmu) {
          const scale = maxWidthEmu / cx;
          cx = maxWidthEmu;
          cy = Math.round(cy * scale);
        }
        bodyParts.push(imageParagraphXml(relId, cx, cy));
      }

      if (page.lines && page.lines.length) {
        bodyParts.push(
          `<w:p><w:pPr><w:spacing w:before="200"/></w:pPr><w:r><w:rPr><w:b/><w:sz w:val="20"/></w:rPr><w:t>Texto editable</w:t></w:r></w:p>`
        );
        page.lines.forEach((line) => {
          const avgSize =
            line.runs.reduce((s, r) => s + r.fontSize, 0) / Math.max(line.runs.length, 1);
          const isHeading = avgSize >= 16;
          const pPr = isHeading
            ? `<w:pPr><w:spacing w:before="160" w:after="80"/></w:pPr>`
            : `<w:pPr><w:spacing w:after="40"/></w:pPr>`;
          bodyParts.push(`<w:p>${pPr}${line.runs.map(runToXml).join("")}</w:p>`);
        });
      }
    }

    if (!bodyParts.length) bodyParts.push(`<w:p/>`);

    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <w:body>
    ${bodyParts.join("\n    ")}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/>
    </w:sectPr>
  </w:body>
</w:document>`;

    const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

    const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${docRels.join("\n  ")}
</Relationships>`;

    const documentRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${imageRels.join("\n  ")}
</Relationships>`;

    zip.file("[Content_Types].xml", contentTypes);
    zip.folder("_rels").file(".rels", rootRels);
    zip.folder("word").file("document.xml", documentXml);
    zip.folder("word").folder("_rels").file("document.xml.rels", documentRels);
    return zip.generateAsync({ type: "blob" });
  }

  /* ——— PDF → Word ——— */
  window.AseoTools["pdf-a-word"] = async function (body) {
    simpleDropUI(body, {
      lede: "Crea un Word con la vista de cada página y el texto editable (negrita, cursiva y tamaños).",
      browse: "Elegir PDF",
      runLabel: "Crear Word",
      accept: "application/pdf,.pdf",
      multiple: false,
      filter: (f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf",
      onRun: async (files, { status }) => {
        Aseo.setStatus(status, "Leyendo PDF…");
        const data = await Aseo.readPdfFile(files[0]);
        const pdf = await pdfjsLib.getDocument({ data: data.slice() }).promise;
        const pages = [];
        let totalLines = 0;

        for (let i = 1; i <= pdf.numPages; i++) {
          Aseo.setStatus(status, `Procesando página ${i}/${pdf.numPages}…`);
          const page = await pdf.getPage(i);
          await page.getOperatorList();
          const content = await page.getTextContent();
          const lines = pdfPageToStyledLines(content, page);
          totalLines += lines.length;

          const canvas = await Aseo.pdfPageToCanvas(page, 1.5);
          const imageBlob = await canvasToPngBlob(canvas);
          pages.push({
            lines,
            imageBlob,
            width: canvas.width,
            height: canvas.height,
          });
        }

        if (!pages.length) throw new Error("No se pudo leer el PDF.");

        Aseo.setStatus(status, "Creando Word…");
        const blob = await buildStyledDocx(pages);
        Aseo.downloadBlob(blob, `${Aseo.baseName(files[0].name)}.docx`);
        Aseo.setStatus(
          status,
          totalLines
            ? "Word descargado: imagen de cada página + texto editable con estilos básicos."
            : "Word descargado con la vista de cada página (el PDF no tenía texto seleccionable)."
        );
      },
    });
  };

  function clusterColumnXs(xs, threshold) {
    const sorted = [...xs].sort((a, b) => a - b);
    const clusters = [];
    sorted.forEach((x) => {
      const last = clusters[clusters.length - 1];
      if (!last || x - last.center > threshold) clusters.push({ sum: x, n: 1, center: x });
      else {
        last.sum += x;
        last.n += 1;
        last.center = last.sum / last.n;
      }
    });
    return clusters.map((c) => c.center);
  }

  function pdfPageToTableRows(content) {
    const items = content.items
      .filter((it) => (it.str || "").trim())
      .map((it) => ({
        str: it.str,
        x: it.transform ? it.transform[4] : 0,
        y: it.transform ? it.transform[5] : 0,
      }));
    if (!items.length) return [];

    const xs = items.map((it) => it.x);
    const minX = Math.min(...xs);
    const maxX = Math.max(...xs);
    const colCenters = clusterColumnXs(xs, Math.max(18, (maxX - minX) / 12));

    const rowMap = new Map();
    items.forEach((it) => {
      const yKey = Math.round(it.y / 3) * 3;
      if (!rowMap.has(yKey)) rowMap.set(yKey, Array(colCenters.length).fill(""));
      let best = 0;
      let bestDist = Infinity;
      colCenters.forEach((cx, idx) => {
        const d = Math.abs(cx - it.x);
        if (d < bestDist) {
          bestDist = d;
          best = idx;
        }
      });
      const row = rowMap.get(yKey);
      row[best] = row[best] ? `${row[best]} ${it.str}`.trim() : it.str.trim();
    });

    return [...rowMap.entries()]
      .sort((a, b) => b[0] - a[0])
      .map(([, cells]) => cells);
  }

  async function getPptSlideImagePaths(zip) {
    const slides = Object.keys(zip.files)
      .filter((p) => /^ppt\/slides\/slide\d+\.xml$/i.test(p))
      .sort((a, b) => {
        const na = Number((a.match(/slide(\d+)/i) || [])[1] || 0);
        const nb = Number((b.match(/slide(\d+)/i) || [])[1] || 0);
        return na - nb;
      });

    const perSlide = [];
    for (const slidePath of slides) {
      const relPath = slidePath.replace(
        /ppt\/slides\/(slide\d+)\.xml$/i,
        "ppt/slides/_rels/$1.xml.rels"
      );
      const relFile = zip.file(relPath);
      if (!relFile) {
        perSlide.push([]);
        continue;
      }
      const relXml = await relFile.async("string");
      const targets = [...relXml.matchAll(/Target="([^"]+)"/g)].map((m) => m[1]);
      const mediaPaths = targets
        .map((t) => {
          const normalized = t.replace(/\\/g, "/");
          if (/media\//i.test(normalized)) {
            const name = normalized.split(/media\//i).pop();
            return name ? `ppt/media/${name}` : null;
          }
          return null;
        })
        .filter((p) => p && /\.(png|jpe?g)$/i.test(p) && zip.file(p));
      perSlide.push([...new Set(mediaPaths)]);
    }
    return perSlide;
  }

  /** Tabla HTML de la hoja con los anchos de columna y altos de fila de Excel. */
  function sheetToSizedHtml(sheet) {
    const raw = XLSX.utils.sheet_to_html(sheet, { header: "", footer: "" });
    const doc = new DOMParser().parseFromString(raw, "text/html");
    const table = doc.querySelector("table");
    if (!table) return "";
    const ref = sheet["!ref"];
    const range = ref ? XLSX.utils.decode_range(ref) : { s: { c: 0, r: 0 }, e: { c: 0, r: 0 } };
    const cols = sheet["!cols"] || [];
    const rowsInfo = sheet["!rows"] || [];
    const colgroup = doc.createElement("colgroup");
    let totalW = 0;
    for (let c = range.s.c; c <= range.e.c; c++) {
      const info = cols[c] || {};
      let w = info.wpx || (info.wch ? Math.round(info.wch * 7 + 5) : 0) || (info.width ? Math.round(info.width * 7 + 5) : 0) || 64;
      if (info.hidden) w = 0;
      const col = doc.createElement("col");
      col.style.width = `${w}px`;
      if (info.hidden) col.style.visibility = "collapse";
      colgroup.appendChild(col);
      totalW += w;
    }
    table.insertBefore(colgroup, table.firstChild);
    table.style.width = `${totalW}px`;
    [...table.rows].forEach((tr, i) => {
      const info = rowsInfo[range.s.r + i] || {};
      const h = info.hpx || (info.hpt ? info.hpt * (96 / 72) : 0);
      if (info.hidden) tr.style.display = "none";
      else if (h) tr.style.height = `${h}px`;
    });
    return table.outerHTML;
  }

  /* ——— Excel → PDF ——— */
  window.AseoTools["excel-a-pdf"] = async function (body) {
    let workbook = null;

    function chosenSheets() {
      return [...body.querySelectorAll("#sheetList input[type=checkbox]:checked")].map((c) => c.value);
    }

    function refreshSheetCount() {
      const n = chosenSheets().length;
      const total = workbook ? workbook.SheetNames.length : 0;
      const info = body.querySelector("#sheetCount");
      if (info) info.textContent = total ? `${n} de ${total} hoja${total === 1 ? "" : "s"} marcada${n === 1 ? "" : "s"}` : "";
    }

    simpleDropUI(body, {
      lede: "Convierte una o varias hojas de Excel (o un CSV) a un solo PDF con páginas y márgenes correctos.",
      browse: "Elegir Excel / CSV",
      runLabel: "Convertir a PDF",
      accept: ".xlsx,.xls,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv",
      multiple: false,
      filter: (f) => /\.(xlsx|xls|csv)$/i.test(f.name),
      optionsHtml: `
        <div class="opt-row sheet-pick">
          <span>Hojas</span>
          <div id="sheetList" class="sheet-list"><p class="help">Elige un archivo para ver sus hojas.</p></div>
          <div class="sheet-pick-actions">
            <button type="button" class="btn btn-ghost btn-sm" id="sheetAll">Todas</button>
            <button type="button" class="btn btn-ghost btn-sm" id="sheetNone">Ninguna</button>
            <small id="sheetCount"></small>
          </div>
        </div>
        <label class="opt-row"><span>Orientación</span>
          <select id="sheetOrient">
            <option value="auto" selected>Automática (por hoja)</option>
            <option value="portrait">Vertical</option>
            <option value="landscape">Horizontal</option>
          </select>
        </label>
        <label class="opt-row check-row"><input type="checkbox" id="sheetHeader" checked /><span>Repetir la primera fila en cada página</span></label>
        <label class="opt-row check-row"><input type="checkbox" id="sheetGrid" checked /><span>Mostrar cuadrícula</span></label>`,
      onFilesChange: async (files) => {
        const list = body.querySelector("#sheetList");
        if (!list) return;
        workbook = null;
        list.innerHTML = `<p class="help">Elige un archivo para ver sus hojas.</p>`;
        refreshSheetCount();
        if (!files.length) return;
        try {
          const buf = await files[0].arrayBuffer();
          workbook = XLSX.read(buf, { type: "array", cellStyles: true });
          list.innerHTML = "";
          workbook.SheetNames.forEach((name, idx) => {
            const row = document.createElement("label");
            row.className = "check-row sheet-item";
            const cb = document.createElement("input");
            cb.type = "checkbox";
            cb.value = name;
            cb.checked = idx === 0;
            cb.addEventListener("change", refreshSheetCount);
            const span = document.createElement("span");
            span.textContent = name;
            row.append(cb, span);
            list.appendChild(row);
          });
          refreshSheetCount();
        } catch (err) {
          console.error(err);
          list.innerHTML = `<p class="help">No se pudieron leer las hojas.</p>`;
        }
      },
      onRun: async (files, { status }) => {
        Aseo.setStatus(status, "Leyendo libro…");
        const file = files[0];
        if (!workbook) {
          const buf = await file.arrayBuffer();
          workbook = XLSX.read(buf, { type: "array", cellStyles: true });
        }
        let names = chosenSheets();
        if (!body.querySelector("#sheetList input")) names = [workbook.SheetNames[0]];
        if (!names.length) throw new Error("Marca al menos una hoja.");

        Aseo.setStatus(status, "Cargando fuentes…");
        await ensureOfficeFonts();

        const { jsPDF } = jspdf;
        const orientSel = body.querySelector("#sheetOrient")?.value || "auto";
        const wantHeader = !!body.querySelector("#sheetHeader")?.checked;
        const grid = !!body.querySelector("#sheetGrid")?.checked;
        let pdf = null;
        const empty = [];

        for (let s = 0; s < names.length; s++) {
          const sheetName = names[s];
          const sheet = workbook.Sheets[sheetName];
          Aseo.setStatus(status, `Hoja ${s + 1}/${names.length}: “${sheetName}”…`);
          if (!sheet || !sheet["!ref"]) {
            empty.push(sheetName);
            continue;
          }
          const host = document.createElement("div");
          host.className = "sheet-capture";
          host.classList.toggle("no-grid", !grid);
          host.innerHTML = sheetToSizedHtml(sheet);
          document.body.appendChild(host);
          try {
            await waitForImages(host);
            const table = host.querySelector("table");
            if (!table || !table.rows.length) {
              empty.push(sheetName);
              continue;
            }
            const tableW = table.offsetWidth;
            const tableH = table.offsetHeight;
            const hostTop = table.getBoundingClientRect().top;
            const rowBottoms = [...table.rows].map((r) => r.getBoundingClientRect().bottom - hostTop);
            const firstRowH = rowBottoms[0];

            const canvas = await html2canvas(table, {
              scale: 2,
              backgroundColor: "#ffffff",
              logging: false,
              windowWidth: tableW + 40,
              windowHeight: tableH + 40,
            });
            const k = canvas.width / tableW;

            // A4 con márgenes normales de Excel (~1,8 / 1,9 cm).
            const A4 = [595.28, 841.89];
            const margins = { top: 54, bottom: 54, left: 51, right: 51 };
            const naturalW = tableW * PX_TO_PT; // tamaño al 100 %
            const portraitUsable = A4[0] - margins.left - margins.right;
            const landscape =
              orientSel === "landscape" || (orientSel === "auto" && naturalW > portraitUsable);
            const orientation = landscape ? "landscape" : "portrait";
            const [pageW, pageH] = landscape ? [A4[1], A4[0]] : A4;
            const usableW = pageW - margins.left - margins.right;
            const usableH = pageH - margins.top - margins.bottom;
            // Al 100 % como Excel; solo se reduce si no caben todas las columnas.
            const ptPerCssPx = Math.min(PX_TO_PT, usableW / tableW);
            const ptPerCanvasPx = ptPerCssPx / k;

            const repeatHeader = wantHeader && table.rows.length > 1;
            const headerPx = repeatHeader ? firstRowH * k : 0;
            const header = repeatHeader ? cropCanvas(canvas, 0, headerPx) : null;

            const windowFirst = usableH / ptPerCanvasPx;
            const windowNext = windowFirst - headerPx;
            const cuts = rowBottoms.map((b) => b * k);
            const first = computeSlices(canvas.height, windowFirst, cuts, 0.2)[0];
            const rest = computeSlices(
              canvas.height - first[1],
              windowNext,
              cuts.map((c) => c - first[1]),
              0.2
            ).map(([a, b]) => [a + first[1], b + first[1]]);

            [first, ...rest].forEach(([y0, y1], idx) => {
              if (y1 - y0 < 2) return;
              // Cada hoja empieza en una página nueva del mismo PDF.
              if (!pdf) pdf = new jsPDF({ unit: "pt", format: "a4", orientation });
              else pdf.addPage("a4", orientation);
              let y = margins.top;
              if (idx > 0 && header) {
                pdf.addImage(header.toDataURL("image/png"), "PNG", margins.left, y, header.width * ptPerCanvasPx, header.height * ptPerCanvasPx);
                y += header.height * ptPerCanvasPx;
              }
              const slice = cropCanvas(canvas, y0, y1);
              pdf.addImage(slice.toDataURL("image/png"), "PNG", margins.left, y, slice.width * ptPerCanvasPx, slice.height * ptPerCanvasPx);
            });
          } finally {
            host.remove();
          }
        }

        if (!pdf) throw new Error(names.length === 1 ? "La hoja está vacía." : "Las hojas marcadas están vacías.");
        const outName =
          names.length === 1 ? `${Aseo.baseName(file.name)}-${names[0]}.pdf` : `${Aseo.baseName(file.name)}.pdf`;
        pdf.save(outName);
        const done = names.length - empty.length;
        let msg =
          names.length === 1
            ? `PDF de la hoja “${names[0]}” descargado.`
            : `PDF descargado con ${done} hoja${done === 1 ? "" : "s"} (${pdf.getNumberOfPages()} páginas).`;
        if (empty.length && names.length > 1) msg += ` Sin contenido, no incluidas: ${empty.join(", ")}.`;
        Aseo.setStatus(status, msg);
      },
    });

    body.querySelector("#sheetAll")?.addEventListener("click", () => {
      body.querySelectorAll("#sheetList input[type=checkbox]").forEach((c) => (c.checked = true));
      refreshSheetCount();
    });
    body.querySelector("#sheetNone")?.addEventListener("click", () => {
      body.querySelectorAll("#sheetList input[type=checkbox]").forEach((c) => (c.checked = false));
      refreshSheetCount();
    });
  };

  /* ——— PDF → Excel ——— */
  window.AseoTools["pdf-a-excel"] = async function (body) {
    simpleDropUI(body, {
      lede: "Extrae el texto del PDF a Excel intentando detectar columnas.",
      browse: "Elegir PDF",
      runLabel: "Crear Excel",
      accept: "application/pdf,.pdf",
      multiple: false,
      filter: (f) => /\.pdf$/i.test(f.name) || f.type === "application/pdf",
      optionsHtml: `
        <label class="opt-row"><span>Modo</span>
          <select id="excelMode">
            <option value="table" selected>Detectar columnas</option>
            <option value="lines">Una fila por línea</option>
          </select>
        </label>`,
      onRun: async (files, { status }) => {
        Aseo.setStatus(status, "Extrayendo…");
        const data = await Aseo.readPdfFile(files[0]);
        const pdf = await pdfjsLib.getDocument({ data: data.slice() }).promise;
        const mode = body.querySelector("#excelMode")?.value || "table";
        const wb = XLSX.utils.book_new();
        let totalCells = 0;

        if (mode === "lines") {
          const rows = [["Pagina", "Texto"]];
          for (let i = 1; i <= pdf.numPages; i++) {
            Aseo.setStatus(status, `Página ${i}/${pdf.numPages}…`);
            const page = await pdf.getPage(i);
            const content = await page.getTextContent();
            const lines = pdfPageToStyledLines(content, page);
            lines.forEach((line) => rows.push([i, line.text]));
            totalCells += lines.length;
          }
          const ws = XLSX.utils.aoa_to_sheet(rows);
          ws["!cols"] = [{ wch: 10 }, { wch: 80 }];
          XLSX.utils.book_append_sheet(wb, ws, "PDF");
        } else {
          for (let i = 1; i <= pdf.numPages; i++) {
            Aseo.setStatus(status, `Página ${i}/${pdf.numPages}…`);
            const page = await pdf.getPage(i);
            const content = await page.getTextContent();
            const table = pdfPageToTableRows(content);
            totalCells += table.reduce((n, r) => n + r.filter(Boolean).length, 0);
            const sheetName = `Pág ${i}`.slice(0, 31);
            const ws = XLSX.utils.aoa_to_sheet(table.length ? table : [[""]]);
            XLSX.utils.book_append_sheet(wb, ws, sheetName);
          }
        }

        if (!totalCells) {
          throw new Error(
            "Este PDF no tiene texto seleccionable (puede ser solo imagen)."
          );
        }

        const out = XLSX.write(wb, { bookType: "xlsx", type: "array" });
        Aseo.downloadBytes(
          out,
          `${Aseo.baseName(files[0].name)}.xlsx`,
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        );
        Aseo.setStatus(status, "Excel descargado.");
      },
    });
  };

  const loadedScripts = {};
  function loadScriptOnce(src) {
    if (!loadedScripts[src]) {
      loadedScripts[src] = new Promise((resolve, reject) => {
        const s = document.createElement("script");
        s.src = src;
        s.onload = resolve;
        s.onerror = () => {
          delete loadedScripts[src];
          reject(new Error("No se pudo cargar una librería necesaria. Revisa tu conexión."));
        };
        document.head.appendChild(s);
      });
    }
    return loadedScripts[src];
  }

  // pptx-preview (gratis para uso personal y comercial). Pesa ~1,3 MB, así
  // que solo se descarga al usar esta herramienta.
  const PPTX_PREVIEW_URL = "https://cdn.jsdelivr.net/npm/pptx-preview@1.0.7/dist/pptx-preview.umd.js";

  /** Devuelve un jsPDF con una página por diapositiva, o null si no pudo. */
  async function pptxSlidesToPdf(fileBuf, zip, onProgress) {
    await Promise.all([loadScriptOnce(PPTX_PREVIEW_URL), ensureOfficeFonts()]);
    if (!window.pptxPreview || typeof pptxPreview.init !== "function") return null;

    // Tamaño de diapositiva (EMU → pt) desde presentation.xml.
    let cx = 12192000;
    let cy = 6858000;
    const presFile = zip.file("ppt/presentation.xml");
    if (presFile) {
      const m = (await presFile.async("string")).match(/<p:sldSz[^>]*\bcx="(\d+)"[^>]*\bcy="(\d+)"/);
      if (m) {
        cx = Number(m[1]);
        cy = Number(m[2]);
      }
    }
    const renderW = 1280;
    const renderH = Math.round((renderW * cy) / cx);
    const wPt = cx / 12700;
    const hPt = cy / 12700;

    const host = document.createElement("div");
    host.className = "pptx-render-host";
    host.style.width = `${renderW}px`;
    document.body.appendChild(host);
    try {
      const viewer = pptxPreview.init(host, { width: renderW, height: renderH, mode: "list" });
      await viewer.preview(fileBuf.slice(0));
      const slides = [...host.querySelectorAll(".pptx-preview-slide-wrapper")];
      if (!slides.length) return null;
      await waitForImages(host);

      const { jsPDF } = jspdf;
      const pdf = new jsPDF({ unit: "pt", format: [wPt, hPt], orientation: wPt > hPt ? "landscape" : "portrait" });
      for (let i = 0; i < slides.length; i++) {
        onProgress(i, slides.length);
        const canvas = await html2canvas(slides[i], {
          scale: 1.5,
          backgroundColor: "#ffffff",
          useCORS: true,
          logging: false,
          width: renderW,
          height: renderH,
          windowWidth: renderW,
          windowHeight: renderH,
        });
        if (i > 0) pdf.addPage([wPt, hPt], wPt > hPt ? "landscape" : "portrait");
        pdf.addImage(canvas.toDataURL("image/jpeg", 0.92), "JPEG", 0, 0, wPt, hPt);
      }
      return pdf;
    } finally {
      host.remove();
    }
  }

  /* ——— PowerPoint → PDF ——— */
  window.AseoTools["ppt-a-pdf"] = async function (body) {
    simpleDropUI(body, {
      lede: "Convierte un .pptx a PDF: una página por diapositiva, con textos, formas, tablas y fondos.",
      browse: "Elegir PowerPoint",
      runLabel: "Convertir a PDF",
      accept: ".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation",
      multiple: false,
      filter: (f) => /\.pptx$/i.test(f.name),
      onRun: async (files, { status }) => {
        Aseo.setStatus(status, "Leyendo presentación…");
        const fileBuf = await files[0].arrayBuffer();
        const zip = await JSZip.loadAsync(fileBuf);

        // 1) Render real de cada diapositiva (texto, formas, tablas, fondos).
        try {
          const pdf = await pptxSlidesToPdf(fileBuf, zip, (i, n) =>
            Aseo.setStatus(status, `Diapositiva ${i + 1}/${n}…`)
          );
          if (pdf) {
            pdf.save(`${Aseo.baseName(files[0].name)}.pdf`);
            Aseo.setStatus(status, "PDF descargado.");
            return;
          }
        } catch (err) {
          console.warn("Render de diapositivas falló; uso el modo de imágenes.", err);
        }

        // 2) Respaldo: la imagen más grande de cada diapositiva.
        Aseo.setStatus(status, "Usando modo simple (imágenes de cada diapositiva)…");
        const { PDFDocument } = PDFLib;
        const doc = await PDFDocument.create();
        const slideW = 960;
        const slideH = 540;
        let added = 0;

        const perSlide = await getPptSlideImagePaths(zip);
        const queues =
          perSlide.length && perSlide.some((arr) => arr.length)
            ? perSlide
            : [
                Object.keys(zip.files)
                  .filter((p) => /^ppt\/media\//i.test(p) && /\.(png|jpe?g)$/i.test(p))
                  .sort(),
              ];

        for (let s = 0; s < queues.length; s++) {
          const paths = queues[s];
          if (!paths.length) continue;
          Aseo.setStatus(status, `Diapositiva ${s + 1}/${queues.length}…`);
          let best = null;
          for (const path of paths) {
            try {
              const bytes = await zip.file(path).async("uint8array");
              const img = /\.png$/i.test(path)
                ? await doc.embedPng(bytes)
                : await doc.embedJpg(bytes);
              if (!best || img.width * img.height > best.width * best.height) best = img;
            } catch (_) {
              /* skip */
            }
          }
          if (!best) continue;
          const page = doc.addPage([slideW, slideH]);
          const scale = Math.min(slideW / best.width, slideH / best.height);
          const w = best.width * scale;
          const h = best.height * scale;
          page.drawImage(best, {
            x: (slideW - w) / 2,
            y: (slideH - h) / 2,
            width: w,
            height: h,
          });
          added += 1;
        }

        if (!added) {
          throw new Error(
            "No se pudieron convertir las diapositivas. Este modo funciona mejor si el PPTX contiene imágenes PNG/JPG."
          );
        }
        Aseo.downloadBytes(
          await doc.save(),
          `${Aseo.baseName(files[0].name)}.pdf`,
          "application/pdf"
        );
        Aseo.setStatus(status, `PDF con ${added} diapositiva(s) descargado.`);
      },
    });
  };

  /* ——— HTML → PDF ——— */
  window.AseoTools["html-a-pdf"] = async function (body) {
    simpleDropUI(body, {
      lede: "Convierte un archivo .html local a PDF paginado (A4).",
      browse: "Elegir HTML",
      runLabel: "Convertir a PDF",
      accept: ".html,.htm,text/html",
      multiple: false,
      filter: (f) => /\.html?$/i.test(f.name) || f.type === "text/html",
      onRun: async (files, { status }) => {
        Aseo.setStatus(status, "Renderizando HTML…");
        const html = await files[0].text();
        const host = document.createElement("div");
        host.className = "html-capture html-doc-capture";
        host.innerHTML = html;
        document.body.appendChild(host);
        try {
          const pdf = await renderDomToPagedPdf(host, {
            top: 48,
            bottom: 48,
            left: 48,
            right: 48,
          });
          pdf.save(`${Aseo.baseName(files[0].name)}.pdf`);
          Aseo.setStatus(status, "PDF descargado.");
        } finally {
          host.remove();
        }
      },
    });
  };

})();
