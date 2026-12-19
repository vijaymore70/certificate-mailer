import * as pdfjsLib from 'pdfjs-dist';
// Bundle the worker via Vite's ?url import so it works offline & under GitHub Pages subpaths
// @ts-ignore - Vite ?url import returns string path
import pdfjsWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorkerUrl;

export interface RenderedPdfPage {
  dataUrl: string;
  width: number;
  height: number;
  pageCount: number;
}

/**
 * Render a single page of a PDF buffer directly to a pixel-exact PNG data URL
 * (zero browser iframe padding/margins, exact CropBox & rotation matching pdf-lib).
 */
export async function renderPdfPageToDataUrl(
  pdfBytes: ArrayBuffer,
  pageNumber = 1,
  maxPixelWidth = 1400
): Promise<RenderedPdfPage> {
  // Always slice the buffer so PDF.js worker transfer never detaches caller's ArrayBuffer
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(pdfBytes.slice(0)),
    isEvalSupported: false,
  });

  const pdfDoc = await loadingTask.promise;
  try {
    const safePage = Math.max(1, Math.min(pdfDoc.numPages, pageNumber));
    const page = await pdfDoc.getPage(safePage);

    // Compute natural viewport at scale 1 (honors CropBox & Rotation automatically)
    const baseViewport = page.getViewport({ scale: 1 });
    const scale = Math.min(2.5, Math.max(1, maxPixelWidth / (baseViewport.width || 1)));
    const viewport = page.getViewport({ scale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Could not acquire 2D canvas context for PDF preview.');
    }

    // Solid white background matching printed/exported PDF page
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({
      canvasContext: ctx,
      viewport,
    }).promise;

    const dataUrl = canvas.toDataURL('image/png');
    return {
      dataUrl,
      width: baseViewport.width,
      height: baseViewport.height,
      pageCount: pdfDoc.numPages,
    };
  } finally {
    try {
      await pdfDoc.destroy();
    } catch {
      // ignore cleanup errors
    }
  }
}
