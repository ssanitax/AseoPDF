# Pendientes de AseoPDF

Última revisión: 20/12/2026

## 1. Publicar lo que ya está hecho

- [ ] **Hacer commit y push** de los cambios sin publicar:
  - Convertidores mejorados: Word, Excel, PowerPoint y HTML → PDF.
  - Firma por imagen: girar y quitar fondo.
- [ ] Después de publicar, abrir la web con **Ctrl+F5** y probar con archivos reales:
  - [ ] Un Word guardado desde Word (no generado por programa).
  - [ ] Un Excel con varias hojas y columnas anchas.
  - [ ] Un PowerPoint real.
  - [ ] Firmar con una foto de firma hecha con el móvil.
  - [ ] Firmar el PDF de la solicitud (formulario con campo "Firma") y abrirlo en Chrome/Edge/Acrobat para confirmar que la firma se ve.
- [ ] Recordatorio: cada vez que cambies algo en `js/` o `styles.css`, sube el número de versión `?v=...` en `index.html`. Si no, los navegadores siguen usando la versión antigua guardada en caché.

## 2. Fallos conocidos

- [x] **PDFs protegidos en todas las herramientas.** Hecho: al abrir un PDF con contraseña se pide en una ventana; si solo está protegido se descifra solo. Lo descargado sale sin cifrar.
  - `js/tools/rotar-pdf.js`
  - `js/tools/unir-pdf.js`
  - `js/tools/dividir-pdf.js`
  - `js/tools/quitar-anuncios.js`
- [ ] **Marca de agua en páginas giradas.** Calcula la posición igual que lo hacía Firmar antes del arreglo, así que en PDFs con páginas giradas puede salir fuera de sitio. Arreglo: convertir coordenadas con `viewport.convertToPdfPoint` como en Firmar.
- [ ] **PowerPoint con algunos archivos.** pptx-preview no reconoce las diapositivas de presentaciones generadas por ciertos programas (pasó con PptxGenJS). En ese caso se usa el modo antiguo, que solo saca la imagen más grande de cada diapositiva. Probar con archivos de Google Slides y LibreOffice.
- [ ] **Word con secciones horizontales.** En documentos que nunca se han abierto en Word, el visor puede juntar todas las secciones y una página horizontal sale vertical.
- [ ] **Tablas partidas entre páginas** (Word/HTML): a veces falta la línea inferior de la última fila de la página.
- [ ] **Firma por imagen**: tarda 1-2 segundos en prepararse al subirla. Se podría acelerar.

## 3. Mejoras de convertidores

- [ ] **PDF → Word** (el más flojo): ahora mete una imagen de cada página y el texto suelto debajo. Mejoras posibles:
  - Agrupar líneas en párrafos de verdad.
  - Detectar títulos, listas y tablas.
  - Respetar márgenes y tamaño de página.
  - Opción "solo texto editable" sin las imágenes de página.
- [ ] **PDF → Excel**: mejorar la detección de columnas en tablas complejas (celdas combinadas, columnas sin separación clara).
- [ ] **Texto seleccionable** en los PDF de Word/Excel/HTML: ahora el PDF es una imagen. Opción: añadir una capa de texto invisible, o un modo "Imprimir → Guardar como PDF" del navegador, que da texto real.
- [ ] **Excel**: copiar colores de celda, negritas y bordes (la versión gratuita de SheetJS no los lee; habría que leer el XML de estilos a mano).
- [ ] **Fuente Aptos** (la nueva de Office): no tiene equivalente libre con las mismas medidas; ahora se sustituye por Carlito y puede variar un poco.
- [ ] **Probar LibreOffice en el navegador (WebAssembly)** como modo "alta calidad" opcional para Word/Excel/PowerPoint. Es gratis pero pesa decenas de MB y puede ir lento. Paquetes a mirar: `@matbee/libreoffice-converter`, `@bentopdf/libreoffice-wasm`.

## 4. Ideas para más adelante

- [ ] Mover y redimensionar la firma arrastrándola después de colocarla.
- [ ] Guardar la firma en el navegador para no tener que subirla cada vez.
- [ ] Rellenar formularios PDF (como la solicitud de plaza) desde la web.

## Notas

- Las librerías externas se cargan desde CDN (jsdelivr, cdnjs, cdn.sheetjs.com). Si alguna deja de funcionar, la herramienta correspondiente fallará.
- pptx-preview es gratuita para uso personal y comercial, pero su código no es abierto.
- Para probar en local hay una configuración de servidor en `.claude/launch.json` (no se sube a git).
