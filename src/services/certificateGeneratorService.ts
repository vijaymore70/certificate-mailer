import { PDFDocument, StandardFonts, rgb, degrees } from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import JSZip from 'jszip';
import { getFontById, CertificateFont } from '../utils/certificateFonts';

export interface TemplatePageInfo {
  pageNumber: number; // 1-indexed
  width: number;
  height: number;
  rotation: number;
  pageSizeLabel: string;
  orientation: 'Landscape' | 'Portrait' | 'Square';
}

export interface TemplateInfo {
  type: 'pdf' | 'image';
  width: number;
  height: number;
  rotation: number;
  pageCount: number;
  pageSizeLabel: string;
  orientation: 'Landscape' | 'Portrait' | 'Square';
  pages?: TemplatePageInfo[];
}

export interface TextFieldConfig {
  id: string;
  label: string;
  columnKey: string; // Header name from Excel or '' for custom text
  isCustomText?: boolean;
  customValue?: string;
  pageNumber?: number; // 0 (default) means All Pages (header/footer mode); 1..N targets a specific page
  xPercent: number; // 0 to 100
  yPercent: number; // 0 to 100
  fontSize: number;
  fontColor: string; // Hex string e.g. '#000000'
  fontFamily?: string; // Font ID from CERTIFICATE_FONTS
  fontStyle: 'normal' | 'bold' | 'italic';
  alignment: 'left' | 'center' | 'right';
}

export interface GeneratedCertificate {
  participantName: string;
  certificateId: string;
  email: string;
  filename: string;
  pdfBlob: Blob;
  arrayBuffer: ArrayBuffer;
}

export class CertificateGeneratorService {
  private static fontBytesCache: Map<string, ArrayBuffer> = new Map();

  /**
   * Helper to fetch and cache TTF font files
   */
  private static async fetchFontBytes(url: string): Promise<ArrayBuffer> {
    if (this.fontBytesCache.has(url)) {
      return this.fontBytesCache.get(url)!;
    }
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Failed to fetch font from ${url}`);
    }
    const buffer = await response.arrayBuffer();
    this.fontBytesCache.set(url, buffer);
    return buffer;
  }

  /**
   * Helper to convert HEX color to pdf-lib RGB color
   */
  private static hexToRgb(hex: string) {
    let cleanHex = hex.replace('#', '');
    if (cleanHex.length === 3) {
      cleanHex = cleanHex.split('').map((c) => c + c).join('');
    }
    const num = parseInt(cleanHex, 16);
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    return rgb(r / 255, g / 255, b / 255);
  }

  /**
   * Helper to select standard fallback PDF font
   */
  private static getFontName(
    category: 'script' | 'serif' | 'sans' | 'mono' | 'marathi' = 'sans',
    style: 'normal' | 'bold' | 'italic' = 'normal'
  ): StandardFonts {
    if (category === 'serif' || category === 'script') {
      switch (style) {
        case 'bold':
          return StandardFonts.TimesRomanBold;
        case 'italic':
          return StandardFonts.TimesRomanItalic;
        default:
          return StandardFonts.TimesRoman;
      }
    } else if (category === 'mono') {
      switch (style) {
        case 'bold':
          return StandardFonts.CourierBold;
        case 'italic':
          return StandardFonts.CourierOblique;
        default:
          return StandardFonts.Courier;
      }
    } else {
      switch (style) {
        case 'bold':
          return StandardFonts.HelveticaBold;
        case 'italic':
          return StandardFonts.HelveticaOblique;
        default:
          return StandardFonts.Helvetica;
      }
    }
  }

  /**
   * Helper to check if string contains Devanagari / Indic script characters (Marathi/Hindi)
   */
  static containsDevanagari(text: string): boolean {
    return /[\u0900-\u097F]/.test(text);
  }

  /**
   * Detect whether raw bytes represent a PDF file (checks %PDF- magic header within first 1024 bytes)
   */
  static isPdfBytes(bytes: ArrayBuffer): boolean {
    const view = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 1024));
    // Look for "%PDF-" (0x25 0x50 0x44 0x46 0x2D)
    for (let i = 0; i <= view.length - 5; i++) {
      if (
        view[i] === 0x25 &&
        view[i + 1] === 0x50 &&
        view[i + 2] === 0x44 &&
        view[i + 3] === 0x46 &&
        view[i + 4] === 0x2d
      ) {
        return true;
      }
    }
    return false;
  }

  /**
   * Detect image format from magic bytes first, falling back to MIME type
   */
  static detectImageFormat(bytes: ArrayBuffer, mimeType = ''): 'png' | 'jpg' | 'other' {
    const view = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 12));
    // PNG: 89 50 4E 47
    if (view.length >= 4 && view[0] === 0x89 && view[1] === 0x50 && view[2] === 0x4e && view[3] === 0x47) {
      return 'png';
    }
    // JPEG: FF D8 FF
    if (view.length >= 3 && view[0] === 0xff && view[1] === 0xd8 && view[2] === 0xff) {
      return 'jpg';
    }
    const lowerMime = mimeType.toLowerCase();
    if (lowerMime.includes('png')) return 'png';
    if (lowerMime.includes('jpeg') || lowerMime.includes('jpg')) return 'jpg';
    return 'other';
  }

  /**
   * Convert non-PNG/JPEG image bytes (WebP, GIF, BMP, SVG, etc.) to PNG bytes via Canvas
   */
  static async convertImageBytesToPng(bytes: ArrayBuffer, mimeType = ''): Promise<ArrayBuffer> {
    if (typeof document === 'undefined') {
      throw new Error('Unsupported image format. Please use PNG or JPG.');
    }
    const blob = new Blob([bytes], { type: mimeType || 'image/png' });
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('Could not decode image template.'));
        el.src = url;
      });
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || img.width;
      canvas.height = img.naturalHeight || img.height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas context unavailable for image conversion.');
      ctx.drawImage(img, 0, 0);
      const pngBlob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('PNG conversion failed.'))), 'image/png');
      });
      return await pngBlob.arrayBuffer();
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  /**
   * Compute orientation label from dimensions
   */
  static getOrientation(width: number, height: number): 'Landscape' | 'Portrait' | 'Square' {
    const ratio = width / (height || 1);
    if (Math.abs(ratio - 1) < 0.05) return 'Square';
    return width > height ? 'Landscape' : 'Portrait';
  }

  /**
   * Recognize common standard PDF/print page sizes (in PDF points, 1 pt = 1/72 in)
   */
  static detectPageSizeLabel(widthPt: number, heightPt: number): string {
    const shortSide = Math.min(widthPt, heightPt);
    const longSide = Math.max(widthPt, heightPt);
    const orientation = this.getOrientation(widthPt, heightPt);
    const tol = 10; // ±10 pt tolerance for exports/rounding

    const knownSizes: Array<{ name: string; w: number; h: number }> = [
      { name: 'A5', w: 419.53, h: 595.28 },
      { name: 'A4', w: 595.28, h: 841.89 },
      { name: 'A3', w: 841.89, h: 1190.55 },
      { name: 'A2', w: 1190.55, h: 1683.78 },
      { name: 'B5', w: 498.9, h: 708.66 },
      { name: 'B4', w: 708.66, h: 1000.63 },
      { name: 'Letter', w: 612, h: 792 },
      { name: 'Legal', w: 612, h: 1008 },
      { name: 'Tabloid', w: 792, h: 1224 },
      { name: 'Executive', w: 522, h: 756 },
    ];

    for (const s of knownSizes) {
      if (Math.abs(shortSide - s.w) <= tol && Math.abs(longSide - s.h) <= tol) {
        return `${s.name} ${orientation}`;
      }
    }

    const ratio = longSide / (shortSide || 1);
    if (Math.abs(ratio - 1) < 0.05) return 'Square';
    if (Math.abs(ratio - 16 / 9) < 0.05) return `16:9 ${orientation}`;
    if (Math.abs(ratio - 4 / 3) < 0.05) return `4:3 ${orientation}`;
    return `Custom ${orientation}`;
  }

  /**
   * Read the visible bounding box and normalized rotation of a PDF page
   */
  private static getVisiblePageGeometry(sourcePage: any) {
    const mediaBox = sourcePage.getMediaBox();
    const cropBox = sourcePage.getCropBox ? sourcePage.getCropBox() : mediaBox;

    // Intersect CropBox with MediaBox if valid, otherwise fall back to MediaBox
    const left = Math.max(mediaBox.x, cropBox.x);
    const bottom = Math.max(mediaBox.y, cropBox.y);
    const right = Math.min(mediaBox.x + mediaBox.width, cropBox.x + cropBox.width);
    const top = Math.min(mediaBox.y + mediaBox.height, cropBox.y + cropBox.height);

    const hasValidCrop = right - left > 1 && top - bottom > 1;
    const box = hasValidCrop
      ? { x: left, y: bottom, width: right - left, height: top - bottom }
      : { x: mediaBox.x, y: mediaBox.y, width: mediaBox.width, height: mediaBox.height };

    const rawAngle = sourcePage.getRotation ? sourcePage.getRotation().angle : 0;
    const rotation = ((Math.round(rawAngle / 90) * 90) % 360 + 360) % 360;
    const isSwapped = rotation === 90 || rotation === 270;

    return {
      box,
      rotation,
      visibleWidth: isSwapped ? box.height : box.width,
      visibleHeight: isSwapped ? box.width : box.height,
    };
  }

  /**
   * Inspect a PDF template buffer to detect every page's visible dimensions, orientation, rotation, and page count
   */
  static async inspectPdfTemplate(templateBytes: ArrayBuffer): Promise<TemplateInfo> {
    const sourcePdf = await PDFDocument.load(templateBytes.slice(0), { ignoreEncryption: true });
    const pageCount = sourcePdf.getPageCount();
    if (pageCount === 0) {
      throw new Error('The uploaded PDF file contains no pages.');
    }

    const pages: TemplatePageInfo[] = [];
    for (let i = 0; i < pageCount; i++) {
      const p = sourcePdf.getPage(i);
      const { visibleWidth, visibleHeight, rotation } = this.getVisiblePageGeometry(p);
      pages.push({
        pageNumber: i + 1,
        width: visibleWidth,
        height: visibleHeight,
        rotation,
        orientation: this.getOrientation(visibleWidth, visibleHeight),
        pageSizeLabel: this.detectPageSizeLabel(visibleWidth, visibleHeight),
      });
    }

    const first = pages[0];
    return {
      type: 'pdf',
      width: first.width,
      height: first.height,
      rotation: first.rotation,
      pageCount,
      orientation: first.orientation,
      pageSizeLabel: first.pageSizeLabel,
      pages,
    };
  }

  /**
   * Render a list of text fields onto a single pdf-lib page (uses high-DPI Canvas overlay when Devanagari/Marathi is present)
   */
  private static async renderFieldsOnPage(
    pdfDoc: PDFDocument,
    page: any,
    width: number,
    height: number,
    fieldsForPage: TextFieldConfig[],
    rowData: Record<string, any>,
    fontCache: Record<string, any>,
    fontBytesMap?: Map<string, ArrayBuffer>
  ): Promise<void> {
    if (fieldsForPage.length === 0) return;

    const resolutionScale = width / 1000;

    // Check if any text field on this page contains Devanagari/Marathi characters or uses a Marathi font
    const hasDevanagari = fieldsForPage.some((field) => {
      const textValue = field.isCustomText
        ? field.customValue || ''
        : String(rowData[field.columnKey] || '').trim();
      const fontConfig = getFontById(field.fontFamily || 'great_vibes');
      return this.containsDevanagari(textValue) || fontConfig.category === 'marathi';
    });

    // If Devanagari text is present, render via high-DPI HTML Canvas overlay for 100% PERFECT Devanagari ligatures
    if (hasDevanagari && typeof document !== 'undefined') {
      const scale = 2; // 2x scale for 300+ DPI razor-sharp output
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      const ctx = canvas.getContext('2d');

      if (ctx) {
        ctx.scale(scale, scale);

        for (const field of fieldsForPage) {
          const textValue = field.isCustomText
            ? field.customValue || ''
            : String(rowData[field.columnKey] || '').trim();

          if (!textValue) continue;

          const fontConfig = getFontById(field.fontFamily || 'great_vibes');
          const baseFontSize = field.fontSize || 32;
          const effectiveFontSize = Math.max(6, baseFontSize * resolutionScale);

          const fontStyleStr =
            field.fontStyle === 'bold' ? 'bold ' : field.fontStyle === 'italic' ? 'italic ' : '';

          ctx.font = `${fontStyleStr}${effectiveFontSize}px ${fontConfig.cssFamily}, 'Baloo 2', 'Rozha One', 'Yatra One', 'Tiro Devanagari Marathi', sans-serif`;
          ctx.fillStyle = field.fontColor || '#000000';
          ctx.textAlign = field.alignment || 'center';
          ctx.textBaseline = 'middle';

          const x = (field.xPercent / 100) * width;
          const y = (field.yPercent / 100) * height;

          ctx.fillText(textValue, x, y);
        }

        const overlayDataUrl = canvas.toDataURL('image/png');
        const overlayBytes = await fetch(overlayDataUrl).then((r) => r.arrayBuffer());
        const overlayImage = await pdfDoc.embedPng(overlayBytes);
        page.drawImage(overlayImage, {
          x: 0,
          y: 0,
          width,
          height,
        });

        return;
      }
    }

    // Standard pdf-lib embedding for non-Devanagari / English text
    for (const field of fieldsForPage) {
      const textValue = field.isCustomText
        ? field.customValue || ''
        : String(rowData[field.columnKey] || '').trim();

      if (!textValue) continue;

      const fontConfig = getFontById(field.fontFamily || 'great_vibes');
      const cacheKey = fontConfig.id + '_' + field.fontStyle;

      if (!fontCache[cacheKey]) {
        if (fontConfig.ttfUrl) {
          try {
            const fontBytes =
              fontBytesMap?.get(fontConfig.id) || (await this.fetchFontBytes(fontConfig.ttfUrl));
            fontCache[cacheKey] = await pdfDoc.embedFont(fontBytes);
          } catch (err) {
            console.warn(`Fallback to standard PDF font for ${fontConfig.id}`, err);
            const fontName = this.getFontName(fontConfig.category, field.fontStyle);
            fontCache[cacheKey] = await pdfDoc.embedFont(fontName);
          }
        } else {
          const fontName = this.getFontName(fontConfig.category, field.fontStyle);
          fontCache[cacheKey] = await pdfDoc.embedFont(fontName);
        }
      }

      const font = fontCache[cacheKey];
      const baseFontSize = field.fontSize || 32;
      const effectiveFontSize = Math.max(6, baseFontSize * resolutionScale);

      const textWidth = font.widthOfTextAtSize(textValue, effectiveFontSize);
      const color = this.hexToRgb(field.fontColor || '#000000');

      let x = (field.xPercent / 100) * width;
      // Use exact cap/ascent height (without descender) so vertical center matches preview DOM & Canvas overlay
      const capHeight = font.heightAtSize(effectiveFontSize, { descender: false });
      let y = height - (field.yPercent / 100) * height - capHeight / 2;

      if (field.alignment === 'center') {
        x = x - textWidth / 2;
      } else if (field.alignment === 'right') {
        x = x - textWidth;
      }

      page.drawText(textValue, {
        x,
        y,
        size: effectiveFontSize,
        font,
        color,
      });
    }
  }

  /**
   * Generate a single PDF document (preserving all pages for multi-page PDF templates)
   */
  static async generateSinglePDF(
    templateBytes: ArrayBuffer,
    templateType: 'image' | 'pdf',
    mimeType: string,
    fieldConfigs: TextFieldConfig[],
    rowData: Record<string, any>,
    fontBytesMap?: Map<string, ArrayBuffer>
  ): Promise<Uint8Array> {
    const pdfDoc = await PDFDocument.create();
    pdfDoc.registerFontkit(fontkit);
    const fontCache: Record<string, any> = {};

    if (templateType === 'pdf') {
      const sourcePdf = await PDFDocument.load(templateBytes.slice(0), { ignoreEncryption: true });
      const pageCount = sourcePdf.getPageCount();
      if (pageCount === 0) {
        throw new Error('The uploaded PDF template has no pages.');
      }

      for (let i = 0; i < pageCount; i++) {
        const currentPageNumber = i + 1;
        const sourcePage = sourcePdf.getPage(i);
        const { box, rotation, visibleWidth, visibleHeight } = this.getVisiblePageGeometry(sourcePage);

        const page = pdfDoc.addPage([visibleWidth, visibleHeight]);

        // Embed the visible CropBox region and normalize rotation so (0,0)-(visibleWidth,visibleHeight) is always upright
        const embeddedPage = await pdfDoc.embedPage(sourcePage, {
          left: box.x,
          bottom: box.y,
          right: box.x + box.width,
          top: box.y + box.height,
        });

        if (rotation === 90) {
          page.drawPage(embeddedPage, {
            x: 0,
            y: box.width,
            width: box.width,
            height: box.height,
            rotate: degrees(-90),
          });
        } else if (rotation === 180) {
          page.drawPage(embeddedPage, {
            x: box.width,
            y: box.height,
            width: box.width,
            height: box.height,
            rotate: degrees(180),
          });
        } else if (rotation === 270) {
          page.drawPage(embeddedPage, {
            x: box.height,
            y: 0,
            width: box.width,
            height: box.height,
            rotate: degrees(90),
          });
        } else {
          page.drawPage(embeddedPage, {
            x: 0,
            y: 0,
            width: box.width,
            height: box.height,
          });
        }

        const fieldsForPage = fieldConfigs.filter(
          (f) => (f.pageNumber ?? 0) === 0 || f.pageNumber === currentPageNumber
        );
        await this.renderFieldsOnPage(
          pdfDoc,
          page,
          visibleWidth,
          visibleHeight,
          fieldsForPage,
          rowData,
          fontCache,
          fontBytesMap
        );
      }
    } else {
      const format = this.detectImageFormat(templateBytes, mimeType);
      let image: any;
      if (format === 'png') {
        image = await pdfDoc.embedPng(templateBytes);
      } else if (format === 'jpg') {
        image = await pdfDoc.embedJpg(templateBytes);
      } else {
        const pngBytes = await this.convertImageBytesToPng(templateBytes, mimeType);
        image = await pdfDoc.embedPng(pngBytes);
      }
      const width = image.width;
      const height = image.height;
      const page = pdfDoc.addPage([width, height]);
      page.drawImage(image, {
        x: 0,
        y: 0,
        width,
        height,
      });

      await this.renderFieldsOnPage(
        pdfDoc,
        page,
        width,
        height,
        fieldConfigs,
        rowData,
        fontCache,
        fontBytesMap
      );
    }

    return await pdfDoc.save();
  }

  /**
   * Sanitize filename for individual participant PDFs (supports Marathi, English & international Unicode characters)
   */
  static sanitizeFilename(name: string): string {
    const clean = name
      .replace(/[\/\\:\*\?"<>\|\x00-\x1F]/g, '')
      .trim()
      .replace(/\s+/g, '_');
    return clean || 'Certificate';
  }

  /**
   * Batch generate PDFs for all rows in Excel/CSV dataset
   */
  static async batchGenerate(
    templateBytes: ArrayBuffer,
    templateType: 'image' | 'pdf',
    mimeType: string,
    fieldConfigs: TextFieldConfig[],
    rawRows: Record<string, any>[],
    nameColumn: string,
    certIdColumn: string,
    emailColumn: string,
    onProgress?: (current: number, total: number) => void
  ): Promise<{
    certificates: GeneratedCertificate[];
    zipBlob: Blob;
  }> {
    const zip = new JSZip();
    const certificates: GeneratedCertificate[] = [];
    const usedFilenames = new Map<string, number>();

    // Initial progress report & yield 50ms so React mounts and renders the progress bar
    if (onProgress) {
      onProgress(0, rawRows.length);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }

    // Pre-load web fonts into browser document.fonts for canvas rendering
    if (typeof document !== 'undefined' && document.fonts) {
      for (const field of fieldConfigs) {
        const fontConfig = getFontById(field.fontFamily || 'great_vibes');
        try {
          await document.fonts.load(`16px ${fontConfig.cssFamily}`);
        } catch (e) {
          // ignore font load error
        }
      }
      try {
        await document.fonts.ready;
      } catch (e) {
        // ignore
      }
    }

    // Pre-fetch all needed TTF fonts in parallel before rendering loop
    const fontBytesMap = new Map<string, ArrayBuffer>();
    for (const field of fieldConfigs) {
      const fontConfig = getFontById(field.fontFamily || 'great_vibes');
      if (fontConfig.ttfUrl && !fontBytesMap.has(fontConfig.id)) {
        try {
          const bytes = await this.fetchFontBytes(fontConfig.ttfUrl);
          fontBytesMap.set(fontConfig.id, bytes);
        } catch (err) {
          console.warn(`Could not pre-fetch font ${fontConfig.id}`, err);
        }
      }
    }

    // Normalize non-PNG/JPG image templates once before the batch loop
    let normalizedTemplateBytes = templateBytes;
    let normalizedMimeType = mimeType;
    if (templateType === 'image' && this.detectImageFormat(templateBytes, mimeType) === 'other') {
      normalizedTemplateBytes = await this.convertImageBytesToPng(templateBytes, mimeType);
      normalizedMimeType = 'image/png';
    }

    for (let i = 0; i < rawRows.length; i++) {
      const row = rawRows[i];
      const participantName = String(row[nameColumn] || `Participant_${i + 1}`).trim();
      const certificateId = certIdColumn ? String(row[certIdColumn] || '').trim() : '';
      const email = emailColumn ? String(row[emailColumn] || '').trim() : '';

      const pdfBytes = await this.generateSinglePDF(
        normalizedTemplateBytes,
        templateType,
        normalizedMimeType,
        fieldConfigs,
        row,
        fontBytesMap
      );

      let baseFilename = this.sanitizeFilename(participantName);
      if (usedFilenames.has(baseFilename)) {
        const count = usedFilenames.get(baseFilename)! + 1;
        usedFilenames.set(baseFilename, count);
        baseFilename = `${baseFilename}_${count}`;
      } else {
        usedFilenames.set(baseFilename, 1);
      }

      const filename = `${baseFilename}.pdf`;
      const buffer = pdfBytes.buffer.slice(pdfBytes.byteOffset, pdfBytes.byteOffset + pdfBytes.byteLength) as ArrayBuffer;
      const pdfBlob = new Blob([buffer], { type: 'application/pdf' });

      certificates.push({
        participantName,
        certificateId,
        email,
        filename,
        pdfBlob,
        arrayBuffer: buffer,
      });

      zip.file(filename, buffer);

      if (onProgress) {
        onProgress(i + 1, rawRows.length);
        // Yield 20ms macro-task to give browser time for UI repaint & keep page 100% responsive
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    }

    const zipBlob = await zip.generateAsync({ type: 'blob' });

    return { certificates, zipBlob };
  }
}
