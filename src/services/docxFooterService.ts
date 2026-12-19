import JSZip from 'jszip';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import * as XLSX from 'xlsx';
import Papa from 'papaparse';
import { getFontById } from '../utils/certificateFonts';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const FOOTER_REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer';
const FOOTER_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml';

export type FooterAlignment = 'left' | 'center' | 'right';
export type FooterInsertMode = 'replace' | 'append' | 'prepend';
export type FooterTargetScope = 'all' | 'default_only' | 'section_1_only';

export interface DocxFooterRefInfo {
  rId: string;
  type: 'default' | 'first' | 'even' | string;
  target: string; // e.g. "word/footer1.xml"
  existingText: string;
}

export interface DocxSectionInfo {
  sectionNumber: number; // 1-indexed
  hasTitlePg: boolean;
  pageWidthPt: number;
  pageHeightPt: number;
  orientation: 'Portrait' | 'Landscape' | 'Square';
  footers: DocxFooterRefInfo[];
}

export interface DocxPreviewRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  color?: string;
  sizePt?: number;
  fontFamily?: string;
  imageUrl?: string;
  imageWidthPx?: number;
}

export type DocxPreviewBlock =
  | {
      kind: 'paragraph';
      runs: DocxPreviewRun[];
      align: 'left' | 'center' | 'right' | 'justify';
      isHeading?: boolean;
      headingLevel?: number;
      spacingAfterPx?: number;
    }
  | {
      kind: 'table';
      rows: Array<Array<{ text: string; isHeader?: boolean; imageUrls?: string[] }>>;
    }
  | {
      kind: 'pagebreak';
    };

export interface DocxSectionPreview {
  sectionNumber: number;
  widthPt: number;
  heightPt: number;
  orientation: 'Portrait' | 'Landscape' | 'Square';
  headerText: string;
  existingFooterText: string;
  blocks: DocxPreviewBlock[];
}

export interface DocxTemplateInfo {
  fileName: string;
  fileSize: number;
  sectionCount: number;
  headerCount: number;
  footerCount: number;
  imageCount: number;
  tableCount: number;
  sections: DocxSectionInfo[];
  sectionPreviewSnippets: string[]; // Short preview text per section
  previewSections: DocxSectionPreview[];
  mediaUrls: string[]; // Object URLs for cleanup
}

export interface FooterConfig {
  template: string; // e.g. "Name: {{Name}} | Roll No: {{Roll Number}} | Class: {{Class}}"
  fontFamily: string; // Display font name or ID from CERTIFICATE_FONTS
  fontSize: number; // In points (pt), e.g. 9 - 14
  fontColor: string; // Hex color e.g. "#334155"
  bold: boolean;
  italic: boolean;
  alignment: FooterAlignment;
  mode: FooterInsertMode;
  scope: FooterTargetScope;
  topBorder: boolean;
  spacingAfterPt: number;
  generateDocx: boolean;
  generatePdf: boolean;
}

export interface StudentFieldMapping {
  nameColumn: string;
  rollNumberColumn: string;
  classColumn: string;
}

export interface StudentBatchLogEntry {
  rowIndex: number;
  studentName: string;
  rollNumber: string;
  className: string;
  baseFilename: string;
  docxFilename?: string;
  pdfFilename?: string;
  docxSizeBytes?: number;
  pdfSizeBytes?: number;
  pdfValid?: boolean;
  status: 'SUCCESS' | 'FAILED';
  errorMessage?: string;
  timestamp: string;
  rawRow: Record<string, any>;
}

export interface DocxBatchResult {
  batchFolderName: string;
  zipBlob: Blob;
  logs: StudentBatchLogEntry[];
  successCount: number;
  failedCount: number;
  generatedFiles: Map<string, { docx?: Uint8Array; pdf?: Uint8Array }>;
}

export class DocxFooterService {
  /**
   * Detect if text contains Devanagari (Marathi / Hindi) characters
   */
  static containsDevanagari(text: string): boolean {
    return /[\u0900-\u097F]/.test(text);
  }

  /**
   * Sanitize filename preserving Marathi/English Unicode while removing illegal OS characters
   */
  static sanitizeFilenamePart(value: string): string {
    return value
      .replace(/[\/\\:\*\?"<>\|\x00-\x1F]/g, '')
      .trim()
      .replace(/\s+/g, '_')
      .replace(/\.+$/g, '');
  }

  /**
   * Build safe unique filename base: RollNumber_StudentName
   */
  static buildBaseFilename(
    rollNumber: string,
    studentName: string,
    usedNames: Map<string, number>,
    fallbackIndex: number
  ): string {
    const cleanRoll = this.sanitizeFilenamePart(rollNumber);
    const cleanName = this.sanitizeFilenamePart(studentName);
    let base = '';
    if (cleanRoll && cleanName) {
      base = `${cleanRoll}_${cleanName}`;
    } else if (cleanName) {
      base = cleanName;
    } else if (cleanRoll) {
      base = `${cleanRoll}_Student_${fallbackIndex + 1}`;
    } else {
      base = `Student_${fallbackIndex + 1}`;
    }

    // Prevent overly long Windows paths
    if (base.length > 100) {
      base = base.slice(0, 100).replace(/_+$/, '');
    }

    const key = base.toLowerCase();
    if (usedNames.has(key)) {
      const count = usedNames.get(key)! + 1;
      usedNames.set(key, count);
      return `${base}_${count}`;
    }
    usedNames.set(key, 1);
    return base;
  }

  /**
   * Replace {{Column}} placeholders in the footer template with values from a student row
   */
  static renderFooterText(
    template: string,
    row: Record<string, any>,
    mapping: StudentFieldMapping
  ): string {
    if (!template) return '';
    return template.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_, rawKey: string) => {
      const key = rawKey.trim();
      const lower = key.toLowerCase();

      // Convenience alias resolution via explicit mapping
      if (lower === 'name' || lower === 'student name' || lower === 'studentname') {
        if (mapping.nameColumn && row[mapping.nameColumn] !== undefined) {
          return String(row[mapping.nameColumn] ?? '').trim();
        }
      }
      if (
        lower === 'roll number' ||
        lower === 'rollnumber' ||
        lower === 'roll no' ||
        lower === 'roll_no' ||
        lower === 'roll'
      ) {
        if (mapping.rollNumberColumn && row[mapping.rollNumberColumn] !== undefined) {
          return String(row[mapping.rollNumberColumn] ?? '').trim();
        }
      }
      if (lower === 'class' || lower === 'standard' || lower === 'division' || lower === 'batch') {
        if (mapping.classColumn && row[mapping.classColumn] !== undefined) {
          return String(row[mapping.classColumn] ?? '').trim();
        }
      }

      // Direct exact match
      if (row[key] !== undefined) {
        return String(row[key] ?? '').trim();
      }
      // Case-insensitive match across headers
      const matchedKey = Object.keys(row).find((h) => h.trim().toLowerCase() === lower);
      if (matchedKey) {
        return String(row[matchedKey] ?? '').trim();
      }
      return '';
    });
  }

  /**
   * Validate that generated bytes represent a non-empty valid PDF
   */
  static isValidPdf(bytes: Uint8Array | undefined | null): boolean {
    if (!bytes || bytes.byteLength < 100) return false;
    return (
      bytes[0] === 0x25 && // %
      bytes[1] === 0x50 && // P
      bytes[2] === 0x44 && // D
      bytes[3] === 0x46 && // F
      bytes[4] === 0x2d // -
    );
  }

  /**
   * Parse XML string safely
   */
  private static parseXml(xmlText: string): Document {
    const parser = new DOMParser();
    const doc = parser.parseFromString(xmlText, 'application/xml');
    const parseErr = doc.getElementsByTagName('parsererror')[0];
    if (parseErr) {
      throw new Error(`Invalid DOCX XML structure: ${parseErr.textContent?.slice(0, 120) || 'parse error'}`);
    }
    return doc;
  }

  /**
   * Serialize XML Document back to string
   */
  private static serializeXml(doc: Document): string {
    const serializer = new XMLSerializer();
    let out = serializer.serializeToString(doc);
    if (!out.startsWith('<?xml')) {
      out = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n${out}`;
    }
    return out;
  }

  /**
   * Read plain text inside a Word XML node (<w:t> elements)
   */
  private static extractPlainText(docOrEl: Document | Element): string {
    const tNodes = docOrEl.getElementsByTagNameNS(W_NS, 't');
    const parts: string[] = [];
    for (let i = 0; i < tNodes.length; i++) {
      parts.push(tNodes[i].textContent || '');
    }
    return parts.join('').replace(/\s+/g, ' ').trim();
  }

  /**
   * Normalize a target path inside word/_rels/document.xml.rels
   */
  private static normalizeWordTarget(target: string): string {
    const clean = target.replace(/^\/+/, '');
    if (clean.startsWith('word/')) return clean;
    return `word/${clean}`;
  }

  /**
   * Extract all w:sectPr elements from word/document.xml in document order
   */
  private static getSectPrElements(docXml: Document): Element[] {
    const body = docXml.getElementsByTagNameNS(W_NS, 'body')[0];
    if (!body) return [];
    const results: Element[] = [];
    const all = body.getElementsByTagNameNS(W_NS, 'sectPr');
    for (let i = 0; i < all.length; i++) {
      results.push(all[i]);
    }
    return results;
  }

  /**
   * Inspect a master .docx file and report all sections, footers, headers, images, and tables
   */
  static async inspectDocx(file: File, arrayBuffer: ArrayBuffer): Promise<DocxTemplateInfo> {
    const zip = await JSZip.loadAsync(arrayBuffer.slice(0));
    const docXmlFile = zip.file('word/document.xml');
    if (!docXmlFile) {
      throw new Error('This file does not appear to be a valid .docx document (missing word/document.xml).');
    }

    const docXml = this.parseXml(await docXmlFile.async('string'));

    // Read relationships map: rId -> target
    const relsMap = new Map<string, string>();
    const relsFile = zip.file('word/_rels/document.xml.rels');
    if (relsFile) {
      const relsXml = this.parseXml(await relsFile.async('string'));
      const relNodes = relsXml.getElementsByTagName('Relationship');
      for (let i = 0; i < relNodes.length; i++) {
        const node = relNodes[i];
        const id = node.getAttribute('Id') || '';
        const target = node.getAttribute('Target') || '';
        if (id && target) {
          relsMap.set(id, this.normalizeWordTarget(target));
        }
      }
    }

    // Count media, headers, footers, tables
    let headerCount = 0;
    let footerCount = 0;
    let imageCount = 0;
    zip.forEach((relativePath) => {
      if (/^word\/header\d*\.xml$/i.test(relativePath)) headerCount++;
      if (/^word\/footer\d*\.xml$/i.test(relativePath)) footerCount++;
      if (relativePath.startsWith('word/media/')) imageCount++;
    });

    const tableCount = docXml.getElementsByTagNameNS(W_NS, 'tbl').length;
    const sectPrs = this.getSectPrElements(docXml);

    const sections: DocxSectionInfo[] = [];
    for (let s = 0; s < sectPrs.length; s++) {
      const sectPr = sectPrs[s];
      const pgSz = sectPr.getElementsByTagNameNS(W_NS, 'pgSz')[0];
      // Default to A4 in twips (1 inch = 1440 twips = 72 pt => 1 pt = 20 twips)
      const wTwips = pgSz ? parseInt(pgSz.getAttribute('w:w') || pgSz.getAttributeNS(W_NS, 'w') || '11906', 10) : 11906;
      const hTwips = pgSz ? parseInt(pgSz.getAttribute('w:h') || pgSz.getAttributeNS(W_NS, 'h') || '16838', 10) : 16838;
      const pageWidthPt = Math.round((wTwips || 11906) / 20);
      const pageHeightPt = Math.round((hTwips || 16838) / 20);

      const ratio = pageWidthPt / (pageHeightPt || 1);
      const orientation: 'Portrait' | 'Landscape' | 'Square' =
        Math.abs(ratio - 1) < 0.05 ? 'Square' : pageWidthPt > pageHeightPt ? 'Landscape' : 'Portrait';

      const hasTitlePg = sectPr.getElementsByTagNameNS(W_NS, 'titlePg').length > 0;

      const footerRefs = sectPr.getElementsByTagNameNS(W_NS, 'footerReference');
      const footers: DocxFooterRefInfo[] = [];
      for (let f = 0; f < footerRefs.length; f++) {
        const ref = footerRefs[f];
        const rId = ref.getAttributeNS(R_NS, 'id') || ref.getAttribute('r:id') || '';
        const type = ref.getAttributeNS(W_NS, 'type') || ref.getAttribute('w:type') || 'default';
        const target = relsMap.get(rId) || '';
        let existingText = '';
        if (target && zip.file(target)) {
          try {
            const fXml = this.parseXml(await zip.file(target)!.async('string'));
            existingText = this.extractPlainText(fXml);
          } catch {
            existingText = '';
          }
        }
        footers.push({ rId, type, target, existingText });
      }

      sections.push({
        sectionNumber: s + 1,
        hasTitlePg,
        pageWidthPt,
        pageHeightPt,
        orientation,
        footers,
      });
    }

    // Build short text snippet per section AND full rich preview blocks (headings, styles, tables, images, page breaks)
    const mediaUrlByPath = new Map<string, string>();
    const mediaUrls: string[] = [];
    const mediaMime = (path: string) => {
      const ext = path.split('.').pop()?.toLowerCase() || '';
      if (ext === 'png') return 'image/png';
      if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
      if (ext === 'gif') return 'image/gif';
      if (ext === 'webp') return 'image/webp';
      if (ext === 'bmp') return 'image/bmp';
      if (ext === 'svg') return 'image/svg+xml';
      return 'image/png';
    };

    const mediaEntries: Array<{ path: string; entry: JSZip.JSZipObject }> = [];
    zip.forEach((relPath, entry) => {
      if (!entry.dir && relPath.startsWith('word/media/')) {
        mediaEntries.push({ path: relPath, entry });
      }
    });
    for (const { path, entry } of mediaEntries) {
      try {
        const blobData = await entry.async('arraybuffer');
        const blob = new Blob([blobData], { type: mediaMime(path) });
        const url = URL.createObjectURL(blob);
        mediaUrlByPath.set(path, url);
        mediaUrls.push(url);
      } catch {
        // skip unreadable media
      }
    }

    const extractParagraphBlock = (pEl: Element): { block: DocxPreviewBlock; hasPageBreakAfter: boolean } => {
      const pPr = pEl.getElementsByTagNameNS(W_NS, 'pPr')[0];
      let align: 'left' | 'center' | 'right' | 'justify' = 'left';
      let isHeading = false;
      let headingLevel = 0;
      let spacingAfterPx = 6;

      if (pPr) {
        const jc = pPr.getElementsByTagNameNS(W_NS, 'jc')[0];
        const jcVal = (jc?.getAttributeNS(W_NS, 'val') || jc?.getAttribute('w:val') || '').toLowerCase();
        if (jcVal === 'center' || jcVal === 'right' || jcVal === 'justify' || jcVal === 'both') {
          align = jcVal === 'both' ? 'justify' : jcVal;
        }
        const pStyle = pPr.getElementsByTagNameNS(W_NS, 'pStyle')[0];
        const styleVal = (pStyle?.getAttributeNS(W_NS, 'val') || pStyle?.getAttribute('w:val') || '').toLowerCase();
        const hm = styleVal.match(/heading\s*(\d)|title/);
        if (hm) {
          isHeading = true;
          headingLevel = hm[1] ? parseInt(hm[1], 10) : 1;
        }
        const sp = pPr.getElementsByTagNameNS(W_NS, 'spacing')[0];
        const afterVal = sp?.getAttributeNS(W_NS, 'after') || sp?.getAttribute('w:after');
        if (afterVal) {
          spacingAfterPx = Math.min(28, Math.max(2, Math.round(parseInt(afterVal, 10) / 15)));
        }
      }

      const runs: DocxPreviewRun[] = [];
      let hasPageBreakAfter = false;

      const rNodes = pEl.childNodes;
      for (let i = 0; i < rNodes.length; i++) {
        const node = rNodes[i] as Element;
        if (!node || node.nodeType !== 1) continue;
        if (node.localName !== 'r' && node.localName !== 'hyperlink') continue;

        const targetRuns: Element[] =
          node.localName === 'hyperlink'
            ? Array.from(node.getElementsByTagNameNS(W_NS, 'r'))
            : [node];

        for (const rEl of targetRuns) {
          const rPr = rEl.getElementsByTagNameNS(W_NS, 'rPr')[0];
          const bold = !!(rPr && (rPr.getElementsByTagNameNS(W_NS, 'b').length > 0 || isHeading));
          const italic = !!(rPr && rPr.getElementsByTagNameNS(W_NS, 'i').length > 0);
          const underline = !!(rPr && rPr.getElementsByTagNameNS(W_NS, 'u').length > 0);

          let color: string | undefined;
          const colorEl = rPr?.getElementsByTagNameNS(W_NS, 'color')[0];
          const cVal = colorEl?.getAttributeNS(W_NS, 'val') || colorEl?.getAttribute('w:val');
          if (cVal && /^[0-9a-fA-F]{6}$/.test(cVal)) {
            color = `#${cVal}`;
          }

          let sizePt: number | undefined;
          const szEl = rPr?.getElementsByTagNameNS(W_NS, 'sz')[0];
          const szVal = szEl?.getAttributeNS(W_NS, 'val') || szEl?.getAttribute('w:val');
          if (szVal) {
            sizePt = Math.max(7, Math.min(36, Math.round(parseInt(szVal, 10) / 2)));
          }

          let fontFamily: string | undefined;
          const rfEl = rPr?.getElementsByTagNameNS(W_NS, 'rFonts')[0];
          const rfVal =
            rfEl?.getAttributeNS(W_NS, 'cs') ||
            rfEl?.getAttributeNS(W_NS, 'ascii') ||
            rfEl?.getAttribute('w:ascii');
          if (rfVal) fontFamily = rfVal;

          // Walk children of w:r in order for text, tabs, breaks, and drawings/images
          for (let k = 0; k < rEl.childNodes.length; k++) {
            const c = rEl.childNodes[k] as Element;
            if (!c || c.nodeType !== 1) continue;
            if (c.localName === 't') {
              runs.push({
                text: c.textContent || '',
                bold,
                italic,
                underline,
                color,
                sizePt,
                fontFamily,
              });
            } else if (c.localName === 'tab') {
              runs.push({ text: '\u00A0\u00A0\u00A0\u00A0' });
            } else if (c.localName === 'br') {
              const brType = (c.getAttributeNS(W_NS, 'type') || c.getAttribute('w:type') || '').toLowerCase();
              if (brType === 'page') {
                hasPageBreakAfter = true;
              } else {
                runs.push({ text: '\n' });
              }
            } else if (c.localName === 'drawing' || c.localName === 'pict') {
              // DrawingML: a:blip r:embed="rIdX"
              const blips = c.getElementsByTagName('*');
              let imgRid = '';
              let imgWidthPx: number | undefined;
              for (let b = 0; b < blips.length; b++) {
                const el = blips[b];
                if (el.localName === 'extent') {
                  const cx = parseInt(el.getAttribute('cx') || '0', 10);
                  if (cx > 0) imgWidthPx = Math.min(540, Math.max(24, Math.round(cx / 9525)));
                }
                if (el.localName === 'blip') {
                  imgRid = el.getAttributeNS(R_NS, 'embed') || el.getAttribute('r:embed') || '';
                } else if (el.localName === 'imagedata' && !imgRid) {
                  imgRid = el.getAttributeNS(R_NS, 'id') || el.getAttribute('r:id') || '';
                }
              }
              if (imgRid) {
                const target = relsMap.get(imgRid);
                const url = target ? mediaUrlByPath.get(target) : undefined;
                if (url) {
                  runs.push({ text: '', imageUrl: url, imageWidthPx: imgWidthPx });
                }
              }
            }
          }
        }
      }

      return {
        block: {
          kind: 'paragraph',
          runs,
          align,
          isHeading,
          headingLevel,
          spacingAfterPx,
        },
        hasPageBreakAfter,
      };
    };

    const body = docXml.getElementsByTagNameNS(W_NS, 'body')[0];
    const sectionPreviewSnippets: string[] = [];
    const previewSections: DocxSectionPreview[] = [];

    if (body) {
      let currentLines: string[] = [];
      let currentBlocks: DocxPreviewBlock[] = [];
      let secIdx = 0;

      const flushSection = () => {
        const secMeta = sections[secIdx];
        // Try reading first header text referenced by this section
        let headerText = '';
        if (sectPrs[secIdx]) {
          const hRefs = sectPrs[secIdx].getElementsByTagNameNS(W_NS, 'headerReference');
          for (let h = 0; h < hRefs.length; h++) {
            const rId = hRefs[h].getAttributeNS(R_NS, 'id') || hRefs[h].getAttribute('r:id') || '';
            const target = relsMap.get(rId);
            if (target && zip.file(target)) {
              try {
                // Header XMLs already loaded synchronously if needed? Skip async here and fill below
                headerText = target;
              } catch {
                headerText = '';
              }
              break;
            }
          }
        }

        sectionPreviewSnippets.push(currentLines.join('\n').slice(0, 1200));
        previewSections.push({
          sectionNumber: secIdx + 1,
          widthPt: secMeta?.pageWidthPt || 595,
          heightPt: secMeta?.pageHeightPt || 842,
          orientation: secMeta?.orientation || 'Portrait',
          headerText, // path temporarily, resolved to plain text right after loop
          existingFooterText: secMeta?.footers.map((f) => f.existingText).filter(Boolean).join(' | ') || '',
          blocks: currentBlocks,
        });

        currentLines = [];
        currentBlocks = [];
        secIdx += 1;
      };

      const children = body.childNodes;
      for (let i = 0; i < children.length; i++) {
        const child = children[i] as Element;
        if (!child || child.nodeType !== 1) continue;
        const localName = child.localName;
        if (localName === 'p') {
          const t = this.extractPlainText(child);
          if (t) currentLines.push(t);
          const { block, hasPageBreakAfter } = extractParagraphBlock(child);
          currentBlocks.push(block);
          if (hasPageBreakAfter) {
            currentBlocks.push({ kind: 'pagebreak' });
          }
          if (child.getElementsByTagNameNS(W_NS, 'sectPr').length > 0) {
            flushSection();
          }
        } else if (localName === 'tbl') {
          const t = this.extractPlainText(child);
          if (t) currentLines.push(`[Table] ${t.slice(0, 200)}`);

          const rows: Array<Array<{ text: string; isHeader?: boolean; imageUrls?: string[] }>> = [];
          const trNodes = child.childNodes;
          for (let r = 0; r < trNodes.length; r++) {
            const tr = trNodes[r] as Element;
            if (!tr || tr.nodeType !== 1 || tr.localName !== 'tr') continue;
            const cells: Array<{ text: string; isHeader?: boolean; imageUrls?: string[] }> = [];
            const tcNodes = tr.childNodes;
            for (let c = 0; c < tcNodes.length; c++) {
              const tc = tcNodes[c] as Element;
              if (!tc || tc.nodeType !== 1 || tc.localName !== 'tc') continue;
              const cellText = this.extractPlainText(tc);
              const cellImages: string[] = [];
              const allDesc = tc.getElementsByTagName('*');
              for (let d = 0; d < allDesc.length; d++) {
                const desc = allDesc[d];
                if (desc.localName === 'blip') {
                  const rid = desc.getAttributeNS(R_NS, 'embed') || desc.getAttribute('r:embed') || '';
                  const target = relsMap.get(rid);
                  const url = target ? mediaUrlByPath.get(target) : undefined;
                  if (url) cellImages.push(url);
                }
              }
              cells.push({ text: cellText, isHeader: rows.length === 0, imageUrls: cellImages });
            }
            if (cells.length > 0) rows.push(cells);
          }
          if (rows.length > 0) {
            currentBlocks.push({ kind: 'table', rows });
          }
        }
      }

      if (currentBlocks.length > 0 || previewSections.length === 0) {
        flushSection();
      }
    }

    // Resolve header paths to plain text
    for (const ps of previewSections) {
      if (ps.headerText && zip.file(ps.headerText)) {
        try {
          const hXml = this.parseXml(await zip.file(ps.headerText)!.async('string'));
          ps.headerText = this.extractPlainText(hXml);
        } catch {
          ps.headerText = '';
        }
      } else {
        ps.headerText = '';
      }
    }

    return {
      fileName: file.name,
      fileSize: file.size,
      sectionCount: Math.max(1, sections.length),
      headerCount,
      footerCount,
      imageCount,
      tableCount,
      sections,
      sectionPreviewSnippets,
      previewSections,
      mediaUrls,
    };
  }

  /**
   * Build a WordprocessingML footer paragraph element with exact formatting & Unicode support
   */
  private static createFooterParagraph(
    xmlDoc: Document,
    text: string,
    config: FooterConfig
  ): Element {
    const p = xmlDoc.createElementNS(W_NS, 'w:p');
    const pPr = xmlDoc.createElementNS(W_NS, 'w:pPr');

    // Optional thin top divider line
    if (config.topBorder) {
      const pBdr = xmlDoc.createElementNS(W_NS, 'w:pBdr');
      const top = xmlDoc.createElementNS(W_NS, 'w:top');
      top.setAttributeNS(W_NS, 'w:val', 'single');
      top.setAttributeNS(W_NS, 'w:sz', '4');
      top.setAttributeNS(W_NS, 'w:space', '4');
      top.setAttributeNS(W_NS, 'w:color', 'CBD5E1');
      pBdr.appendChild(top);
      pPr.appendChild(pBdr);
    }

    // Spacing
    const spacing = xmlDoc.createElementNS(W_NS, 'w:spacing');
    spacing.setAttributeNS(W_NS, 'w:before', '40');
    spacing.setAttributeNS(W_NS, 'w:after', String(Math.max(0, Math.round((config.spacingAfterPt || 0) * 20))));
    pPr.appendChild(spacing);

    // Alignment
    const jc = xmlDoc.createElementNS(W_NS, 'w:jc');
    jc.setAttributeNS(W_NS, 'w:val', config.alignment || 'center');
    pPr.appendChild(jc);

    p.appendChild(pPr);

    // Run properties (font, size, color, bold, italic)
    const r = xmlDoc.createElementNS(W_NS, 'w:r');
    const rPr = xmlDoc.createElementNS(W_NS, 'w:rPr');

    const fontObj = getFontById(config.fontFamily || 'helvetica');
    // Extract clean primary font name for Word (strip quotes & fallbacks)
    const primaryFont = fontObj.cssFamily.split(',')[0].replace(/['"]/g, '').trim() || 'Calibri';
    const rFonts = xmlDoc.createElementNS(W_NS, 'w:rFonts');
    rFonts.setAttributeNS(W_NS, 'w:ascii', primaryFont);
    rFonts.setAttributeNS(W_NS, 'w:hAnsi', primaryFont);
    rFonts.setAttributeNS(W_NS, 'w:cs', primaryFont);
    rFonts.setAttributeNS(W_NS, 'w:eastAsia', primaryFont);
    rPr.appendChild(rFonts);

    if (config.bold) {
      rPr.appendChild(xmlDoc.createElementNS(W_NS, 'w:b'));
      rPr.appendChild(xmlDoc.createElementNS(W_NS, 'w:bCs'));
    }
    if (config.italic) {
      rPr.appendChild(xmlDoc.createElementNS(W_NS, 'w:i'));
      rPr.appendChild(xmlDoc.createElementNS(W_NS, 'w:iCs'));
    }

    const colorHex = (config.fontColor || '#334155').replace('#', '').toUpperCase();
    const colorEl = xmlDoc.createElementNS(W_NS, 'w:color');
    colorEl.setAttributeNS(W_NS, 'w:val', colorHex.length === 6 ? colorHex : '334155');
    rPr.appendChild(colorEl);

    // Half-points in Word XML (10pt = 20)
    const halfPts = String(Math.max(12, Math.round((config.fontSize || 10) * 2)));
    const sz = xmlDoc.createElementNS(W_NS, 'w:sz');
    sz.setAttributeNS(W_NS, 'w:val', halfPts);
    const szCs = xmlDoc.createElementNS(W_NS, 'w:szCs');
    szCs.setAttributeNS(W_NS, 'w:val', halfPts);
    rPr.appendChild(sz);
    rPr.appendChild(szCs);

    r.appendChild(rPr);

    const t = xmlDoc.createElementNS(W_NS, 'w:t');
    t.setAttribute('xml:space', 'preserve');
    t.textContent = text;
    r.appendChild(t);

    p.appendChild(r);
    return p;
  }

  /**
   * Build a brand-new minimal valid footer XML document string
   */
  private static createBlankFooterXml(): string {
    return (
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:ftr xmlns:w="${W_NS}" xmlns:r="${R_NS}"></w:ftr>`
    );
  }

  /**
   * Generate a personalized .docx file preserving 100% of original layout, images, tables, headers, margins, and sections
   */
  static async generatePersonalizedDocx(
    masterBytes: ArrayBuffer,
    footerText: string,
    config: FooterConfig
  ): Promise<Uint8Array> {
    const zip = await JSZip.loadAsync(masterBytes.slice(0));
    const docXmlFile = zip.file('word/document.xml');
    if (!docXmlFile) {
      throw new Error('Invalid .docx template: missing word/document.xml');
    }

    const docXml = this.parseXml(await docXmlFile.async('string'));

    // Load or initialize relationships XML
    const relsPath = 'word/_rels/document.xml.rels';
    const relsXml = zip.file(relsPath)
      ? this.parseXml(await zip.file(relsPath)!.async('string'))
      : this.parseXml(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${REL_NS}"></Relationships>`);

    const relsMap = new Map<string, string>();
    let maxRidNum = 0;
    const relNodes = relsXml.getElementsByTagName('Relationship');
    for (let i = 0; i < relNodes.length; i++) {
      const node = relNodes[i];
      const id = node.getAttribute('Id') || '';
      const target = node.getAttribute('Target') || '';
      if (id && target) {
        relsMap.set(id, this.normalizeWordTarget(target));
        const m = id.match(/^rId(\d+)$/i);
        if (m) maxRidNum = Math.max(maxRidNum, parseInt(m[1], 10));
      }
    }

    // Track highest existing footerN.xml index
    let maxFooterNum = 0;
    zip.forEach((relPath) => {
      const m = relPath.match(/^word\/footer(\d+)\.xml$/i);
      if (m) maxFooterNum = Math.max(maxFooterNum, parseInt(m[1], 10));
    });

    const ctPath = '[Content_Types].xml';
    const ctXml = zip.file(ctPath) ? this.parseXml(await zip.file(ctPath)!.async('string')) : null;
    let relsDirty = false;
    let docDirty = false;
    let ctDirty = false;

    const sectPrs = this.getSectPrElements(docXml);
    const updatedFooterPaths = new Set<string>();

    const registerNewFooter = async (sectPr: Element, footerType: string): Promise<string> => {
      maxFooterNum += 1;
      maxRidNum += 1;
      const newTargetRel = `footer${maxFooterNum}.xml`;
      const newTargetFull = `word/${newTargetRel}`;
      const newRid = `rId${maxRidNum}`;

      // 1. Add blank footer XML to zip
      zip.file(newTargetFull, this.createBlankFooterXml());

      // 2. Add Relationship entry
      const relEl = relsXml.createElementNS(REL_NS, 'Relationship');
      relEl.setAttribute('Id', newRid);
      relEl.setAttribute('Type', FOOTER_REL_TYPE);
      relEl.setAttribute('Target', newTargetRel);
      relsXml.documentElement.appendChild(relEl);
      relsMap.set(newRid, newTargetFull);
      relsDirty = true;

      // 3. Add Override in [Content_Types].xml
      if (ctXml) {
        const overrideEl = ctXml.createElementNS(CT_NS, 'Override');
        overrideEl.setAttribute('PartName', `/${newTargetFull}`);
        overrideEl.setAttribute('ContentType', FOOTER_CONTENT_TYPE);
        ctXml.documentElement.appendChild(overrideEl);
        ctDirty = true;
      }

      // 4. Add w:footerReference inside w:sectPr (as first child per OOXML schema order)
      const fRef = docXml.createElementNS(W_NS, 'w:footerReference');
      fRef.setAttributeNS(W_NS, 'w:type', footerType);
      fRef.setAttributeNS(R_NS, 'r:id', newRid);
      sectPr.insertBefore(fRef, sectPr.firstChild);
      docDirty = true;

      return newTargetFull;
    };

    for (let s = 0; s < sectPrs.length; s++) {
      if (config.scope === 'section_1_only' && s > 0) continue;

      const sectPr = sectPrs[s];
      const footerRefs = sectPr.getElementsByTagNameNS(W_NS, 'footerReference');

      const targetsForSection: string[] = [];
      let hasDefault = false;
      for (let f = 0; f < footerRefs.length; f++) {
        const ref = footerRefs[f];
        const fType = (ref.getAttributeNS(W_NS, 'type') || ref.getAttribute('w:type') || 'default').toLowerCase();
        const rId = ref.getAttributeNS(R_NS, 'id') || ref.getAttribute('r:id') || '';
        const target = relsMap.get(rId);
        if (fType === 'default') hasDefault = true;
        if (config.scope === 'default_only' && fType !== 'default') continue;
        if (target) targetsForSection.push(target);
      }

      // If this section had no default footer at all, create one automatically!
      if (!hasDefault) {
        const createdPath = await registerNewFooter(sectPr, 'default');
        targetsForSection.push(createdPath);
      }

      for (const footerPath of targetsForSection) {
        if (updatedFooterPaths.has(footerPath)) continue;
        updatedFooterPaths.add(footerPath);

        const footerFile = zip.file(footerPath);
        const fXml = footerFile
          ? this.parseXml(await footerFile.async('string'))
          : this.parseXml(this.createBlankFooterXml());
        const root = fXml.documentElement;

        const newParagraph = this.createFooterParagraph(fXml, footerText, config);

        if (config.mode === 'replace') {
          while (root.firstChild) {
            root.removeChild(root.firstChild);
          }
          root.appendChild(newParagraph);
        } else if (config.mode === 'prepend') {
          root.insertBefore(newParagraph, root.firstChild);
        } else {
          root.appendChild(newParagraph);
        }

        zip.file(footerPath, this.serializeXml(fXml));
      }
    }

    if (docDirty) zip.file('word/document.xml', this.serializeXml(docXml));
    if (relsDirty) zip.file(relsPath, this.serializeXml(relsXml));
    if (ctDirty && ctXml) zip.file(ctPath, this.serializeXml(ctXml));

    return await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  }

  /**
   * Generate a valid, non-empty PDF summary document with personalized footer across every section.
   * Uses high-DPI HTML Canvas overlay when Marathi/Devanagari characters are present.
   */
  static async generatePersonalizedPdf(
    templateInfo: DocxTemplateInfo,
    footerText: string,
    config: FooterConfig
  ): Promise<Uint8Array> {
    const pdfDoc = await PDFDocument.create();
    const sections = templateInfo.sections.length > 0 ? templateInfo.sections : [
      {
        sectionNumber: 1,
        hasTitlePg: false,
        pageWidthPt: 595,
        pageHeightPt: 842,
        orientation: 'Portrait' as const,
        footers: [],
      },
    ];

    const stdFont = await pdfDoc.embedFont(
      config.bold ? StandardFonts.HelveticaBold : StandardFonts.Helvetica
    );
    const stdFontItalic = await pdfDoc.embedFont(StandardFonts.HelveticaOblique);
    const stdFontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);

    const hasDevanagari = this.containsDevanagari(footerText);

    for (let i = 0; i < sections.length; i++) {
      const sec = sections[i];
      const width = Math.max(200, sec.pageWidthPt || 595);
      const height = Math.max(200, sec.pageHeightPt || 842);
      const page = pdfDoc.addPage([width, height]);
      const applyFooter = config.scope !== 'section_1_only' || i === 0;

      // Clean subtle header label
      page.drawText(`${templateInfo.fileName} — Section ${sec.sectionNumber} of ${sections.length}`, {
        x: 48,
        y: height - 48,
        size: 11,
        font: stdFont,
        color: rgb(0.25, 0.35, 0.45),
      });

      page.drawLine({
        start: { x: 48, y: height - 58 },
        end: { x: width - 48, y: height - 58 },
        thickness: 0.75,
        color: rgb(0.82, 0.86, 0.9),
      });

      // Body snippet (ASCII-safe for standard PDF fonts; Devanagari rendered cleanly via canvas below if needed)
      const snippet = (templateInfo.sectionPreviewSnippets[i] || '').trim();
      const lines = snippet ? snippet.split('\n').slice(0, 22) : [];
      const bodyHasDevanagari = lines.some((l) => this.containsDevanagari(l));

      if (!bodyHasDevanagari) {
        let cursorY = height - 86;
        for (const line of lines) {
          if (cursorY < 85) break;
          const safeLine = line.replace(/[^\x20-\x7E]/g, ' ').slice(0, 95);
          if (safeLine.trim()) {
            page.drawText(safeLine, {
              x: 48,
              y: cursorY,
              size: 9.5,
              font: stdFontRegular,
              color: rgb(0.3, 0.35, 0.42),
            });
          }
          cursorY -= 15;
        }
      } else if (typeof document !== 'undefined') {
        const scale = 2;
        const bodyCanvas = document.createElement('canvas');
        bodyCanvas.width = Math.round(width * scale);
        bodyCanvas.height = Math.round((height - 150) * scale);
        const bctx = bodyCanvas.getContext('2d');
        if (bctx) {
          bctx.scale(scale, scale);
          bctx.fillStyle = '#475569';
          bctx.font = `10px 'Baloo 2', 'Tiro Devanagari Marathi', sans-serif`;
          let cy = 18;
          for (const line of lines) {
            if (cy > height - 165) break;
            bctx.fillText(line.slice(0, 90), 48, cy);
            cy += 16;
          }
          const bUrl = bodyCanvas.toDataURL('image/png');
          const bBytes = await fetch(bUrl).then((r) => r.arrayBuffer());
          const bImg = await pdfDoc.embedPng(bBytes);
          page.drawImage(bImg, { x: 0, y: 72, width, height: height - 150 });
        }
      }

      if (lines.length === 0) {
        page.drawText(
          `Section ${sec.sectionNumber} (${sec.pageWidthPt} x ${sec.pageHeightPt} pt, ${sec.orientation})`,
          {
            x: 48,
            y: height - 92,
            size: 10,
            font: stdFontItalic,
            color: rgb(0.5, 0.56, 0.64),
          }
        );
      }

      // Draw personalized footer
      if (applyFooter && footerText.trim()) {
        if (config.topBorder) {
          page.drawLine({
            start: { x: 48, y: 54 },
            end: { x: width - 48, y: 54 },
            thickness: 0.75,
            color: rgb(0.75, 0.8, 0.86),
          });
        }

        const fontSize = Math.max(8, Math.min(28, config.fontSize || 10));
        if (hasDevanagari && typeof document !== 'undefined') {
          const scale = 2;
          const fCanvas = document.createElement('canvas');
          fCanvas.width = Math.round(width * scale);
          fCanvas.height = Math.round(60 * scale);
          const fctx = fCanvas.getContext('2d');
          if (fctx) {
            fctx.scale(scale, scale);
            const fontObj = getFontById(config.fontFamily || 'baloo_2');
            const styleStr = `${config.bold ? 'bold ' : ''}${config.italic ? 'italic ' : ''}`;
            fctx.font = `${styleStr}${fontSize}px ${fontObj.cssFamily}, 'Baloo 2', 'Tiro Devanagari Marathi', sans-serif`;
            fctx.fillStyle = config.fontColor || '#334155';
            fctx.textAlign = config.alignment || 'center';
            fctx.textBaseline = 'middle';
            const fx =
              config.alignment === 'left' ? 48 : config.alignment === 'right' ? width - 48 : width / 2;
            fctx.fillText(footerText, fx, 28);
            const fUrl = fCanvas.toDataURL('image/png');
            const fBytes = await fetch(fUrl).then((r) => r.arrayBuffer());
            const fImg = await pdfDoc.embedPng(fBytes);
            page.drawImage(fImg, { x: 0, y: 12, width, height: 60 });
          }
        } else {
          const footerFont = config.bold
            ? StandardFonts.HelveticaBold
            : config.italic
              ? StandardFonts.HelveticaOblique
              : StandardFonts.Helvetica;
          const embedded = await pdfDoc.embedFont(footerFont);
          const safeFooter = footerText.replace(/[^\x20-\x7E]/g, ' ');
          const textWidth = embedded.widthOfTextAtSize(safeFooter, fontSize);
          let fx = 48;
          if (config.alignment === 'center') fx = (width - textWidth) / 2;
          else if (config.alignment === 'right') fx = width - 48 - textWidth;

          let hex = (config.fontColor || '#334155').replace('#', '');
          if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
          const num = parseInt(hex, 16) || 0x334155;
          page.drawText(safeFooter, {
            x: Math.max(24, fx),
            y: 34,
            size: fontSize,
            font: embedded,
            color: rgb(((num >> 16) & 255) / 255, ((num >> 8) & 255) / 255, (num & 255) / 255),
          });
        }
      }
    }

    return await pdfDoc.save();
  }

  /**
   * Format timestamp folder name: Batch_YYYYMMDD_HHMMSS
   */
  static createBatchFolderName(): string {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `Batch_${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  }

  /**
   * Build CSV report text for batch success/failure logs
   */
  static buildLogCsv(logs: StudentBatchLogEntry[]): string {
    return Papa.unparse(
      logs.map((l) => ({
        Row: l.rowIndex + 1,
        'Roll Number': l.rollNumber,
        'Student Name': l.studentName,
        Class: l.className,
        Status: l.status,
        'DOCX File': l.docxFilename || '',
        'DOCX Size (KB)': l.docxSizeBytes ? (l.docxSizeBytes / 1024).toFixed(1) : '',
        'PDF File': l.pdfFilename || '',
        'PDF Size (KB)': l.pdfSizeBytes ? (l.pdfSizeBytes / 1024).toFixed(1) : '',
        'PDF Valid': l.pdfValid === undefined ? '' : l.pdfValid ? 'YES' : 'NO',
        Error: l.errorMessage || '',
        Timestamp: l.timestamp,
      }))
    );
  }

  /**
   * Run bulk generation for all students (or a retry subset), returning ZIP with separate batch folder
   */
  static async runBatch(
    masterBytes: ArrayBuffer,
    templateInfo: DocxTemplateInfo,
    rows: Array<{ rowIndex: number; data: Record<string, any> }>,
    mapping: StudentFieldMapping,
    config: FooterConfig,
    existingFiles: Map<string, { docx?: Uint8Array; pdf?: Uint8Array }> | undefined,
    existingLogs: StudentBatchLogEntry[] | undefined,
    onProgress?: (current: number, total: number, latest: StudentBatchLogEntry) => void
  ): Promise<DocxBatchResult> {
    const batchFolderName = this.createBatchFolderName();
    const usedNames = new Map<string, number>();
    const generatedFiles = new Map<string, { docx?: Uint8Array; pdf?: Uint8Array }>(
      existingFiles ? Array.from(existingFiles.entries()) : []
    );
    const logsMap = new Map<number, StudentBatchLogEntry>();
    if (existingLogs) {
      for (const l of existingLogs) logsMap.set(l.rowIndex, l);
    }

    // Reserve already-succeeded filenames during retry runs
    if (existingLogs) {
      for (const l of existingLogs) {
        if (l.status === 'SUCCESS' && l.baseFilename) {
          usedNames.set(l.baseFilename.toLowerCase(), 1);
        }
      }
    }

    if (onProgress) {
      await new Promise((r) => setTimeout(r, 40));
    }

    for (let idx = 0; idx < rows.length; idx++) {
      const { rowIndex, data } = rows[idx];
      const studentName = mapping.nameColumn ? String(data[mapping.nameColumn] ?? '').trim() : '';
      const rollNumber = mapping.rollNumberColumn ? String(data[mapping.rollNumberColumn] ?? '').trim() : '';
      const className = mapping.classColumn ? String(data[mapping.classColumn] ?? '').trim() : '';
      const baseFilename = this.buildBaseFilename(rollNumber, studentName, usedNames, rowIndex);
      const timestamp = new Date().toISOString();

      try {
        const footerText = this.renderFooterText(config.template, data, mapping);
        if (!footerText.trim()) {
          throw new Error('Rendered footer text is empty for this student.');
        }

        const entryFiles: { docx?: Uint8Array; pdf?: Uint8Array } = {};
        let docxFilename: string | undefined;
        let pdfFilename: string | undefined;
        let docxSizeBytes: number | undefined;
        let pdfSizeBytes: number | undefined;
        let pdfValid: boolean | undefined;

        if (config.generateDocx) {
          const docxBytes = await this.generatePersonalizedDocx(masterBytes, footerText, config);
          if (!docxBytes || docxBytes.byteLength < 100) {
            throw new Error('Generated DOCX file is empty.');
          }
          entryFiles.docx = docxBytes;
          docxFilename = `${baseFilename}.docx`;
          docxSizeBytes = docxBytes.byteLength;
        }

        if (config.generatePdf) {
          const pdfBytes = await this.generatePersonalizedPdf(templateInfo, footerText, config);
          pdfValid = this.isValidPdf(pdfBytes);
          if (!pdfValid) {
            throw new Error('Generated PDF failed validity/non-empty check.');
          }
          entryFiles.pdf = pdfBytes;
          pdfFilename = `${baseFilename}.pdf`;
          pdfSizeBytes = pdfBytes.byteLength;
        }

        generatedFiles.set(baseFilename, entryFiles);

        const logEntry: StudentBatchLogEntry = {
          rowIndex,
          studentName: studentName || `Student ${rowIndex + 1}`,
          rollNumber,
          className,
          baseFilename,
          docxFilename,
          pdfFilename,
          docxSizeBytes,
          pdfSizeBytes,
          pdfValid,
          status: 'SUCCESS',
          timestamp,
          rawRow: data,
        };
        logsMap.set(rowIndex, logEntry);

        if (onProgress) onProgress(idx + 1, rows.length, logEntry);
      } catch (err: any) {
        const logEntry: StudentBatchLogEntry = {
          rowIndex,
          studentName: studentName || `Student ${rowIndex + 1}`,
          rollNumber,
          className,
          baseFilename,
          status: 'FAILED',
          errorMessage: err?.message || 'Unknown error',
          timestamp,
          rawRow: data,
        };
        logsMap.set(rowIndex, logEntry);

        if (onProgress) onProgress(idx + 1, rows.length, logEntry);
      }

      // Yield to browser UI thread so progress stays responsive even for 500+ students
      if (idx % 2 === 0 || idx === rows.length - 1) {
        await new Promise((r) => setTimeout(r, 15));
      }
    }

    const logs = Array.from(logsMap.values()).sort((a, b) => a.rowIndex - b.rowIndex);
    const successCount = logs.filter((l) => l.status === 'SUCCESS').length;
    const failedCount = logs.filter((l) => l.status === 'FAILED').length;

    // Bundle into separate timestamped batch folder inside ZIP
    const zip = new JSZip();
    const rootFolder = zip.folder(batchFolderName)!;
    const docxFolder = config.generateDocx ? rootFolder.folder('docx') : null;
    const pdfFolder = config.generatePdf ? rootFolder.folder('pdf') : null;
    const logFolder = rootFolder.folder('logs')!;

    for (const [base, files] of generatedFiles.entries()) {
      if (docxFolder && files.docx) docxFolder.file(`${base}.docx`, files.docx);
      if (pdfFolder && files.pdf) pdfFolder.file(`${base}.pdf`, files.pdf);
    }

    logFolder.file('batch_report.csv', this.buildLogCsv(logs));

    const zipBlob = await zip.generateAsync({ type: 'blob' });

    return {
      batchFolderName,
      zipBlob,
      logs,
      successCount,
      failedCount,
      generatedFiles,
    };
  }

  /**
   * Download sample Student Excel (.xlsx) with Roll Number, Name (English & Marathi), and Class
   */
  static downloadSampleStudentExcel(filename = 'Student_Project_Template.xlsx') {
    const sampleData = [
      { 'Roll Number': '101', Name: 'Rahul Patil', Class: 'SY B.Sc CS', Email: 'rahul@example.com' },
      { 'Roll Number': '102', Name: 'Sneha More', Class: 'SY B.Sc CS', Email: 'sneha@example.com' },
      { 'Roll Number': '103', Name: 'संस्कार मंगेशराव शिरसाट', Class: 'TY B.Sc CS', Email: 'sanskar@example.com' },
    ];
    const ws = XLSX.utils.json_to_sheet(sampleData);
    ws['!cols'] = [{ wch: 14 }, { wch: 28 }, { wch: 16 }, { wch: 24 }];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Students');
    XLSX.writeFile(wb, filename);
  }

  /**
   * Download sample Student CSV (.csv)
   */
  static downloadSampleStudentCsv(filename = 'Student_Project_Template.csv') {
    const sampleData = [
      { 'Roll Number': '101', Name: 'Rahul Patil', Class: 'SY B.Sc CS', Email: 'rahul@example.com' },
      { 'Roll Number': '102', Name: 'Sneha More', Class: 'SY B.Sc CS', Email: 'sneha@example.com' },
      { 'Roll Number': '103', Name: 'संस्कार मंगेशराव शिरसाट', Class: 'TY B.Sc CS', Email: 'sanskar@example.com' },
    ];
    const csv = Papa.unparse(sampleData);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }
}
