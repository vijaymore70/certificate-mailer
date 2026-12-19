import React, { useState, useEffect } from 'react';
import {
  FileText,
  FileSpreadsheet,
  FileUp,
  Download,
  Check,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Eye,
  Settings2,
  ChevronLeft,
  ChevronRight,
  RotateCcw,
  FolderArchive,
  AlignLeft,
  AlignCenter,
  AlignRight,
  Bold,
  Italic,
  Layers,
  Info,
  XCircle,
  Maximize2,
  X,
} from 'lucide-react';
import { ParserService, ParseResult } from '../services/parserService';
import {
  DocxFooterService,
  DocxTemplateInfo,
  DocxSectionPreview,
  FooterConfig,
  StudentFieldMapping,
  DocxBatchResult,
  StudentBatchLogEntry,
} from '../services/docxFooterService';
import { CERTIFICATE_FONTS, getFontById } from '../utils/certificateFonts';

export const DocxFooterGeneratorPage: React.FC = () => {
  // Master DOCX state
  const [docxFile, setDocxFile] = useState<File | null>(null);
  const [docxBytes, setDocxBytes] = useState<ArrayBuffer | null>(null);
  const [templateInfo, setTemplateInfo] = useState<DocxTemplateInfo | null>(null);
  const [previewSectionIdx, setPreviewSectionIdx] = useState<number>(0);

  // Student Excel/CSV state
  const [dataFile, setDataFile] = useState<File | null>(null);
  const [parsedData, setParsedData] = useState<ParseResult | null>(null);
  const [selectedRowIndex, setSelectedRowIndex] = useState<number>(0);

  // Field mapping
  const [mapping, setMapping] = useState<StudentFieldMapping>({
    nameColumn: '',
    rollNumberColumn: '',
    classColumn: '',
  });

  // Footer designer config
  const [footerConfig, setFooterConfig] = useState<FooterConfig>({
    template: 'Name: {{Name}}  |  Roll No: {{Roll Number}}  |  Class: {{Class}}',
    fontFamily: 'baloo_2',
    fontSize: 10,
    fontColor: '#334155',
    bold: false,
    italic: false,
    alignment: 'center',
    mode: 'replace',
    scope: 'all',
    topBorder: true,
    spacingAfterPt: 2,
    generateDocx: true,
    generatePdf: true,
  });

  // Batch generation state
  const [isGenerating, setIsGenerating] = useState<boolean>(false);
  const [progress, setProgress] = useState<{ current: number; total: number; latest?: StudentBatchLogEntry }>({
    current: 0,
    total: 0,
  });
  const [batchResult, setBatchResult] = useState<DocxBatchResult | null>(null);
  const [logFilter, setLogFilter] = useState<'ALL' | 'SUCCESS' | 'FAILED'>('ALL');
  const [showFullPreviewModal, setShowFullPreviewModal] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [statusMsg, setStatusMsg] = useState<string>('');

  // Revoke extracted DOCX media object URLs on template change/unmount
  useEffect(() => {
    return () => {
      if (templateInfo?.mediaUrls?.length) {
        for (const url of templateInfo.mediaUrls) {
          URL.revokeObjectURL(url);
        }
      }
    };
  }, [templateInfo]);

  // Upload Master DOCX
  const handleDocxUpload = async (file: File) => {
    try {
      setErrorMsg('');
      setStatusMsg('');
      if (!file.name.toLowerCase().endsWith('.docx')) {
        throw new Error('Please upload a valid Microsoft Word (.docx) file.');
      }
      const buffer = await file.arrayBuffer();
      const info = await DocxFooterService.inspectDocx(file, buffer);
      setDocxFile(file);
      setDocxBytes(buffer);
      setTemplateInfo(info);
      setPreviewSectionIdx(0);
      setBatchResult(null);
      setStatusMsg(
        `Loaded "${file.name}" — ${info.sectionCount} section${info.sectionCount > 1 ? 's' : ''}, ${info.footerCount} footer XML${info.footerCount !== 1 ? 's' : ''}, ${info.imageCount} image${info.imageCount !== 1 ? 's' : ''}, ${info.tableCount} table${info.tableCount !== 1 ? 's' : ''}.`
      );
    } catch (err: any) {
      setErrorMsg(`Failed to read DOCX template: ${err.message}`);
    }
  };

  // Upload Student Excel / CSV
  const handleDataUpload = async (file: File) => {
    try {
      setErrorMsg('');
      setStatusMsg('');
      const result = await ParserService.parseFile(file);
      if (!result.rawRows || result.rawRows.length === 0) {
        throw new Error('No student rows found in the uploaded file.');
      }
      setDataFile(file);
      setParsedData(result);
      setSelectedRowIndex(0);
      setBatchResult(null);

      // Auto-map Name, Roll Number, Class
      const findHeader = (keywords: string[]) =>
        result.headers.find((h) =>
          keywords.some((kw) => h.toLowerCase().includes(kw))
        ) || '';

      const autoName =
        result.suggestedMapping.name ||
        findHeader(['student name', 'full name', 'name']) ||
        result.headers[0] ||
        '';
      const autoRoll =
        findHeader(['roll no', 'roll number', 'roll_no', 'rollnum', 'roll', 'reg', 'id']) || '';
      const autoClass = findHeader(['class', 'std', 'standard', 'div', 'division', 'batch', 'course']) || '';

      setMapping({
        nameColumn: autoName,
        rollNumberColumn: autoRoll,
        classColumn: autoClass,
      });
      setStatusMsg(`Imported ${result.rawRows.length} student records from "${file.name}".`);
    } catch (err: any) {
      setErrorMsg(`Failed to parse student file: ${err.message}`);
    }
  };

  // Insert placeholder chip into footer template
  const insertPlaceholder = (token: string) => {
    setFooterConfig((prev) => ({
      ...prev,
      template: prev.template ? `${prev.template} ${token}` : token,
    }));
  };

  // Run bulk generation (all students or failed retry subset)
  const executeBatch = async (onlyFailed = false) => {
    if (!docxBytes || !templateInfo) {
      setErrorMsg('Please upload a master .docx project file first.');
      return;
    }
    if (!parsedData || parsedData.rawRows.length === 0) {
      setErrorMsg('Please upload an Excel or CSV student list first.');
      return;
    }
    if (!footerConfig.generateDocx && !footerConfig.generatePdf) {
      setErrorMsg('Select at least one output format (DOCX or PDF).');
      return;
    }

    const rowsToProcess = onlyFailed && batchResult
      ? batchResult.logs
          .filter((l) => l.status === 'FAILED')
          .map((l) => ({ rowIndex: l.rowIndex, data: l.rawRow }))
      : parsedData.rawRows.map((data, rowIndex) => ({ rowIndex, data }));

    if (rowsToProcess.length === 0) {
      setStatusMsg('No failed students to retry.');
      return;
    }

    try {
      setIsGenerating(true);
      setErrorMsg('');
      setStatusMsg('');
      setProgress({ current: 0, total: rowsToProcess.length });

      const result = await DocxFooterService.runBatch(
        docxBytes,
        templateInfo,
        rowsToProcess,
        mapping,
        footerConfig,
        onlyFailed ? batchResult?.generatedFiles : undefined,
        onlyFailed ? batchResult?.logs : undefined,
        (current, total, latest) => {
          setProgress({ current, total, latest });
        }
      );

      setBatchResult(result);
      setStatusMsg(
        `Batch complete (${result.batchFolderName}): ${result.successCount} succeeded, ${result.failedCount} failed.`
      );
    } catch (err: any) {
      setErrorMsg(`Batch generation error: ${err.message}`);
    } finally {
      setIsGenerating(false);
    }
  };

  // Download Batch ZIP
  const handleDownloadZip = () => {
    if (!batchResult) return;
    const url = URL.createObjectURL(batchResult.zipBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${batchResult.batchFolderName}.zip`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  // Download Log CSV
  const handleDownloadLogCsv = () => {
    if (!batchResult) return;
    const csv = DocxFooterService.buildLogCsv(batchResult.logs);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${batchResult.batchFolderName}_report.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const currentRow = parsedData?.rawRows[selectedRowIndex] || {};
  const previewFooterText =
    parsedData && parsedData.rawRows.length > 0
      ? DocxFooterService.renderFooterText(footerConfig.template, currentRow, mapping)
      : DocxFooterService.renderFooterText(
          footerConfig.template,
          { Name: 'Rahul Patil / संस्कार शिरसाट', 'Roll Number': '101', Class: 'SY B.Sc CS' },
          { nameColumn: 'Name', rollNumberColumn: 'Roll Number', classColumn: 'Class' }
        );

  const previewFont = getFontById(footerConfig.fontFamily);
  const progressPercentage =
    progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0;

  const filteredLogs = batchResult
    ? batchResult.logs.filter((l) => (logFilter === 'ALL' ? true : l.status === logFilter))
    : [];

  const activeSection = templateInfo?.sections[previewSectionIdx] || null;
  const activePreviewSection: DocxSectionPreview | null =
    templateInfo?.previewSections?.[previewSectionIdx] || null;

  // Helper to render a full rich DOCX section (headings, styles, images, tables, page breaks, header, live footer)
  const renderSectionSheet = (secPreview: DocxSectionPreview | null, sectionIndex: number, isFullModal = false) => {
    const secMeta = templateInfo?.sections[sectionIndex] || null;
    const widthPt = secPreview?.widthPt || secMeta?.pageWidthPt || 595;
    const heightPt = secPreview?.heightPt || secMeta?.pageHeightPt || 842;
    const orientation = secPreview?.orientation || secMeta?.orientation || 'Portrait';
    const isLandscape = orientation === 'Landscape';
    const existingFooterText = secPreview?.existingFooterText || '';
    const applyPersonalizedFooter = footerConfig.scope !== 'section_1_only' || sectionIndex === 0;

    return (
      <div
        key={`sec-sheet-${sectionIndex}`}
        className={`w-full ${isFullModal ? (isLandscape ? 'max-w-5xl' : 'max-w-3xl') : isLandscape ? 'max-w-2xl' : 'max-w-xl'} mx-auto min-h-[420px] bg-white rounded-md shadow-2xl flex flex-col justify-between p-6 sm:p-8 text-slate-800 border border-slate-300`}
      >
        <div>
          {/* Real DOCX Header / Section Metadata Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-400 border-b border-slate-200 pb-2 mb-4">
            <span className="truncate font-medium">
              {secPreview?.headerText ? secPreview.headerText : docxFile ? docxFile.name : 'Master_Project_Document.docx'}
            </span>
            <span className="shrink-0">
              Section {sectionIndex + 1} • {orientation} ({widthPt}×{heightPt} pt)
            </span>
          </div>

          {/* Full Original Body Content */}
          {secPreview && secPreview.blocks.length > 0 ? (
            <div className="space-y-1.5 text-slate-800">
              {secPreview.blocks.map((block, bIdx) => {
                if (block.kind === 'pagebreak') {
                  return (
                    <div
                      key={`pb-${bIdx}`}
                      className="my-5 flex items-center gap-2 text-[10px] text-slate-400 uppercase tracking-wider select-none"
                    >
                      <div className="flex-1 border-t border-dashed border-slate-300" />
                      <span>Page Break</span>
                      <div className="flex-1 border-t border-dashed border-slate-300" />
                    </div>
                  );
                }

                if (block.kind === 'table') {
                  return (
                    <div key={`tbl-${bIdx}`} className="my-3 overflow-x-auto">
                      <table className="w-full border-collapse border border-slate-300 text-[11px]">
                        <tbody>
                          {block.rows.map((row, rIdx) => (
                            <tr key={`tr-${rIdx}`} className={rIdx === 0 ? 'bg-slate-100 font-semibold' : ''}>
                              {row.map((cell, cIdx) => (
                                <td
                                  key={`td-${cIdx}`}
                                  className="border border-slate-300 px-2 py-1.5 align-top text-slate-700"
                                >
                                  {cell.imageUrls && cell.imageUrls.length > 0 && (
                                    <div className="flex flex-wrap gap-1 mb-1">
                                      {cell.imageUrls.map((url, imIdx) => (
                                        <img
                                          key={imIdx}
                                          src={url}
                                          alt="Document asset"
                                          className="max-h-20 max-w-[140px] object-contain rounded"
                                        />
                                      ))}
                                    </div>
                                  )}
                                  {cell.text}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  );
                }

                // Paragraph block with inline runs, images, styles, alignment
                const hasContent = block.runs.some((r) => r.text.trim().length > 0 || !!r.imageUrl);
                if (!hasContent) {
                  return <div key={`p-${bIdx}`} className="h-2" />;
                }

                return (
                  <p
                    key={`p-${bIdx}`}
                    style={{
                      textAlign: block.align,
                      marginBottom: `${block.spacingAfterPx ?? 6}px`,
                    }}
                    className={`leading-relaxed break-words ${
                      block.isHeading
                        ? block.headingLevel === 1
                          ? 'text-lg font-bold text-slate-900 mt-2'
                          : 'text-sm font-bold text-slate-900 mt-1.5'
                        : 'text-[12px]'
                    }`}
                  >
                    {block.runs.map((run, rIdx) => {
                      if (run.imageUrl) {
                        return (
                          <img
                            key={`im-${rIdx}`}
                            src={run.imageUrl}
                            alt="Embedded DOCX graphic"
                            style={{ maxWidth: run.imageWidthPx ? `${run.imageWidthPx}px` : '100%' }}
                            className="inline-block max-h-[360px] w-auto object-contain my-1 rounded"
                          />
                        );
                      }
                      return (
                        <span
                          key={`rn-${rIdx}`}
                          style={{
                            fontWeight: run.bold ? 'bold' : undefined,
                            fontStyle: run.italic ? 'italic' : undefined,
                            textDecoration: run.underline ? 'underline' : undefined,
                            color: run.color || undefined,
                            fontSize: run.sizePt ? `${Math.max(9, Math.min(28, run.sizePt))}px` : undefined,
                            fontFamily: run.fontFamily || undefined,
                            whiteSpace: 'pre-wrap',
                          }}
                        >
                          {run.text}
                        </span>
                      );
                    })}
                  </p>
                );
              })}
            </div>
          ) : (
            <div className="space-y-2.5 opacity-50 mt-6">
              <div className="h-3 bg-slate-200 rounded w-3/4" />
              <div className="h-2.5 bg-slate-200 rounded w-full" />
              <div className="h-2.5 bg-slate-200 rounded w-11/12" />
              <div className="h-2.5 bg-slate-200 rounded w-4/5" />
              <div className="h-16 bg-slate-100 border border-dashed border-slate-300 rounded mt-4 flex items-center justify-center text-[11px] text-slate-400">
                Upload a master .docx to preview its full original content here
              </div>
            </div>
          )}
        </div>

        {/* Footer Live Preview (Respects Replace / Append / Prepend & Scope) */}
        <div className={`mt-8 pt-2 ${footerConfig.topBorder ? 'border-t border-slate-300' : ''}`}>
          {!applyPersonalizedFooter ? (
            <div className="text-[11px] text-slate-400 italic text-center">
              {existingFooterText || '(Unchanged — Section 1 Only mode selected)'}
            </div>
          ) : (
            <div className="space-y-1">
              {footerConfig.mode === 'append' && existingFooterText && (
                <div className="text-[10px] text-slate-500 text-center">{existingFooterText}</div>
              )}
              <div
                style={{
                  textAlign: footerConfig.alignment,
                  fontFamily: previewFont.cssFamily,
                  fontSize: `${Math.max(10, footerConfig.fontSize)}px`,
                  color: footerConfig.fontColor,
                  fontWeight: footerConfig.bold ? 'bold' : 'normal',
                  fontStyle: footerConfig.italic ? 'italic' : 'normal',
                }}
              >
                {previewFooterText || 'Footer text preview...'}
              </div>
              {footerConfig.mode === 'prepend' && existingFooterText && (
                <div className="text-[10px] text-slate-500 text-center">{existingFooterText}</div>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-6 pb-12">
      {/* Step 1: Upload Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* Master DOCX Upload Card */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 flex flex-col justify-between hover:border-slate-700 transition-all shadow-lg">
          <div>
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-lg bg-blue-500/10 text-blue-400">
                  <FileText className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="font-semibold text-slate-200">1. Master Word Document (.docx)</h2>
                  <p className="text-xs text-slate-400">Multi-section project with original formatting</p>
                </div>
              </div>
              {docxFile && (
                <span className="px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 flex items-center gap-1">
                  <Check className="h-3.5 w-3.5" /> Ready
                </span>
              )}
            </div>

            {!docxFile ? (
              <label className="border-2 border-dashed border-slate-800 hover:border-blue-500/50 rounded-xl p-8 flex flex-col items-center justify-center cursor-pointer transition-all bg-slate-950/40 hover:bg-slate-950/80 group text-center">
                <FileUp className="h-10 w-10 text-slate-500 group-hover:text-blue-400 transition-colors mb-3" />
                <span className="text-sm font-medium text-slate-300 group-hover:text-blue-300">
                  Click or drag master .docx file here
                </span>
                <span className="text-xs text-slate-500 mt-1">
                  Original file is never modified or overwritten
                </span>
                <input
                  type="file"
                  accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  onChange={(e) => e.target.files?.[0] && handleDocxUpload(e.target.files[0])}
                  className="hidden"
                />
              </label>
            ) : (
              <div className="space-y-3">
                <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-3 truncate">
                    <div className="p-2 rounded-lg bg-slate-800 text-blue-300 shrink-0">
                      <FileText className="h-5 w-5" />
                    </div>
                    <div className="truncate">
                      <p className="text-sm font-medium text-slate-200 truncate">{docxFile.name}</p>
                      <p className="text-xs text-slate-500">
                        {(docxFile.size / 1024).toFixed(1)} KB • {templateInfo?.sectionCount || 1} Sections •{' '}
                        {templateInfo?.footerCount || 0} Footers
                      </p>
                    </div>
                  </div>
                  <label className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 font-medium cursor-pointer transition-colors shrink-0">
                    Change
                    <input
                      type="file"
                      accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                      onChange={(e) => e.target.files?.[0] && handleDocxUpload(e.target.files[0])}
                      className="hidden"
                    />
                  </label>
                </div>

                {/* Detected Document Structure Badges */}
                {templateInfo && (
                  <div className="grid grid-cols-4 gap-2 text-center text-[11px]">
                    <div className="bg-slate-950/70 border border-slate-800 rounded-lg py-1.5">
                      <span className="block font-bold text-cyan-400">{templateInfo.sectionCount}</span>
                      <span className="text-slate-500">Sections</span>
                    </div>
                    <div className="bg-slate-950/70 border border-slate-800 rounded-lg py-1.5">
                      <span className="block font-bold text-blue-400">{templateInfo.footerCount}</span>
                      <span className="text-slate-500">Footers</span>
                    </div>
                    <div className="bg-slate-950/70 border border-slate-800 rounded-lg py-1.5">
                      <span className="block font-bold text-emerald-400">{templateInfo.tableCount}</span>
                      <span className="text-slate-500">Tables</span>
                    </div>
                    <div className="bg-slate-950/70 border border-slate-800 rounded-lg py-1.5">
                      <span className="block font-bold text-amber-400">{templateInfo.imageCount}</span>
                      <span className="text-slate-500">Images</span>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Student Excel/CSV Upload Card */}
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 flex flex-col justify-between hover:border-slate-700 transition-all shadow-lg">
          <div>
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-lg bg-emerald-500/10 text-emerald-400">
                  <FileSpreadsheet className="h-5 w-5" />
                </div>
                <div>
                  <h2 className="font-semibold text-slate-200">2. Student List (Excel / CSV)</h2>
                  <p className="text-xs text-slate-400">Supports 500+ students (English &amp; Marathi)</p>
                </div>
              </div>
              {dataFile && (
                <span className="px-2.5 py-1 rounded-full text-xs font-medium bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 flex items-center gap-1">
                  <Check className="h-3.5 w-3.5" /> Loaded
                </span>
              )}
            </div>

            {/* Sample Download Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3 bg-slate-950/60 p-2.5 rounded-xl border border-slate-800/80">
              <span className="text-xs text-slate-400 font-medium">Sample Format:</span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => DocxFooterService.downloadSampleStudentExcel()}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 text-xs font-medium border border-emerald-500/20 transition-all"
                >
                  <Download className="h-3.5 w-3.5" /> Sample Excel (.xlsx)
                </button>
                <button
                  type="button"
                  onClick={() => DocxFooterService.downloadSampleStudentCsv()}
                  className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium border border-slate-700 transition-all"
                >
                  <Download className="h-3.5 w-3.5" /> CSV (.csv)
                </button>
              </div>
            </div>

            {!dataFile ? (
              <label className="border-2 border-dashed border-slate-800 hover:border-emerald-500/50 rounded-xl p-8 flex flex-col items-center justify-center cursor-pointer transition-all bg-slate-950/40 hover:bg-slate-950/80 group text-center">
                <FileSpreadsheet className="h-10 w-10 text-slate-500 group-hover:text-emerald-400 transition-colors mb-3" />
                <span className="text-sm font-medium text-slate-300 group-hover:text-emerald-300">
                  Click or drag Excel or CSV student list here
                </span>
                <span className="text-xs text-slate-500 mt-1">Columns: Roll Number, Name, Class, etc.</span>
                <input
                  type="file"
                  accept=".xlsx, .xls, .csv"
                  onChange={(e) => e.target.files?.[0] && handleDataUpload(e.target.files[0])}
                  className="hidden"
                />
              </label>
            ) : (
              <div className="space-y-3">
                <div className="bg-slate-950 p-4 rounded-xl border border-slate-800 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-3 truncate">
                    <div className="p-2 rounded-lg bg-slate-800 text-emerald-300 shrink-0">
                      <FileSpreadsheet className="h-5 w-5" />
                    </div>
                    <div className="truncate">
                      <p className="text-sm font-medium text-slate-200 truncate">{dataFile.name}</p>
                      <p className="text-xs text-slate-500">
                        {parsedData?.rawRows.length || 0} Students • {parsedData?.headers.length || 0} Columns
                      </p>
                    </div>
                  </div>
                  <label className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-xs text-slate-300 font-medium cursor-pointer transition-colors shrink-0">
                    Change
                    <input
                      type="file"
                      accept=".xlsx, .xls, .csv"
                      onChange={(e) => e.target.files?.[0] && handleDataUpload(e.target.files[0])}
                      className="hidden"
                    />
                  </label>
                </div>

                {/* Field Mapping */}
                {parsedData && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                    <div>
                      <label className="text-slate-400 block mb-1">Student Name:</label>
                      <select
                        value={mapping.nameColumn}
                        onChange={(e) => setMapping((prev) => ({ ...prev, nameColumn: e.target.value }))}
                        className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-200 focus:border-cyan-500 focus:outline-none"
                      >
                        <option value="">(None)</option>
                        {parsedData.headers.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="text-slate-400 block mb-1">Roll Number:</label>
                      <select
                        value={mapping.rollNumberColumn}
                        onChange={(e) =>
                          setMapping((prev) => ({ ...prev, rollNumberColumn: e.target.value }))
                        }
                        className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-200 focus:border-cyan-500 focus:outline-none"
                      >
                        <option value="">(None)</option>
                        {parsedData.headers.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="text-slate-400 block mb-1">Class / Division:</label>
                      <select
                        value={mapping.classColumn}
                        onChange={(e) => setMapping((prev) => ({ ...prev, classColumn: e.target.value }))}
                        className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-200 focus:border-cyan-500 focus:outline-none"
                      >
                        <option value="">(None)</option>
                        {parsedData.headers.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Banner & Generate Trigger */}
      <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 sm:p-8 relative overflow-hidden shadow-xl">
        <div className="absolute top-0 right-0 w-96 h-96 bg-gradient-to-bl from-blue-500/10 via-cyan-500/5 to-transparent rounded-full blur-3xl pointer-events-none" />
        <div className="relative z-10 flex flex-col lg:flex-row lg:items-center justify-between gap-6">
          <div>
            <div className="flex items-center gap-3 mb-2">
              <span className="p-2 rounded-xl bg-blue-500/10 text-blue-400 border border-blue-500/20">
                <Layers className="h-6 w-6" />
              </span>
              <h1 className="text-2xl sm:text-3xl font-bold text-slate-100 tracking-tight">
                DOCX Project Footer Personalizer
              </h1>
            </div>
            <p className="text-slate-400 text-sm max-w-2xl leading-relaxed">
              Personalize one master Word <code className="text-cyan-300">.docx</code> project for every student by inserting their Roll Number, Name, and Class into every section footer — preserving images, tables, headers, margins, and Marathi/English Unicode filenames (<code className="text-cyan-300">RollNumber_StudentName.pdf</code>).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <button
              onClick={() => executeBatch(false)}
              disabled={isGenerating || !docxFile || !parsedData}
              className="flex items-center gap-2 px-5 py-3 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 text-white font-semibold shadow-lg shadow-cyan-900/30 transition-all disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {isGenerating ? (
                <>
                  <Loader2 className="h-5 w-5 animate-spin" />
                  <span>
                    Generating... {progressPercentage}% ({progress.current}/{progress.total})
                  </span>
                </>
              ) : (
                <>
                  <FolderArchive className="h-5 w-5" />
                  <span>
                    Generate Batch ({parsedData?.rawRows.length || 0} Students)
                  </span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* Browser Processing Note */}
      <div className="p-3.5 rounded-xl bg-blue-500/5 border border-blue-500/20 text-blue-300/90 flex items-start gap-3 text-xs">
        <Info className="h-4 w-4 shrink-0 mt-0.5 text-blue-400" />
        <span>
          <strong>100% Local &amp; Private:</strong> Files are processed directly in your browser (no cloud uploads). Generated <strong>.docx</strong> files preserve exact Word XML, images, tables, headers, margins, and all section footers. For native Microsoft Word COM (<code className="text-blue-200">pywin32</code>) pixel-exact Word-to-PDF conversion, open the generated <code className="text-blue-200">.docx</code> folder in Word locally.
        </span>
      </div>

      {/* Notifications */}
      {errorMsg && (
        <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-400 flex items-center gap-3 text-sm">
          <AlertCircle className="h-5 w-5 shrink-0" />
          <span>{errorMsg}</span>
        </div>
      )}

      {statusMsg && !errorMsg && (
        <div className="p-4 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 flex items-center gap-3 text-sm">
          <CheckCircle2 className="h-5 w-5 shrink-0" />
          <span>{statusMsg}</span>
        </div>
      )}

      {/* Progress Bar Card */}
      {isGenerating && (
        <div className="bg-slate-900 border border-cyan-500/40 rounded-2xl p-6 shadow-2xl space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <div className="p-2 rounded-xl bg-cyan-500/20 text-cyan-400 border border-cyan-500/30">
                <Loader2 className="h-6 w-6 animate-spin" />
              </div>
              <div>
                <h3 className="font-bold text-slate-100 text-base">Generating Personalized Documents...</h3>
                <p className="text-xs text-slate-400">
                  Processing {progress.current} of {progress.total}
                  {progress.latest ? ` • Latest: ${progress.latest.baseFilename}` : ''}
                </p>
              </div>
            </div>
            <span className="text-2xl font-black text-transparent bg-clip-text bg-gradient-to-r from-cyan-400 to-blue-400">
              {progressPercentage}%
            </span>
          </div>
          <div className="w-full bg-slate-950 rounded-full h-3.5 overflow-hidden p-0.5 border border-slate-800">
            <div
              className="bg-gradient-to-r from-cyan-500 via-blue-500 to-indigo-500 h-full rounded-full transition-all duration-300 shadow-md shadow-cyan-500/50"
              style={{ width: `${progressPercentage}%` }}
            />
          </div>
        </div>
      )}

      {/* Batch Complete Action Banner */}
      {batchResult && !isGenerating && (
        <div className="bg-gradient-to-r from-cyan-950/60 to-slate-900 border border-cyan-500/30 rounded-2xl p-6 flex flex-col sm:flex-row items-center justify-between gap-4 shadow-xl">
          <div className="flex items-center gap-3">
            <div className="p-3 rounded-xl bg-cyan-500/20 text-cyan-400 border border-cyan-500/30">
              <CheckCircle2 className="h-6 w-6" />
            </div>
            <div>
              <h3 className="font-bold text-slate-100 text-lg">
                Batch Folder: {batchResult.batchFolderName}
              </h3>
              <p className="text-slate-400 text-xs">
                <span className="text-emerald-400 font-semibold">{batchResult.successCount} Succeeded</span>
                {' • '}
                <span className={batchResult.failedCount > 0 ? 'text-rose-400 font-semibold' : 'text-slate-400'}>
                  {batchResult.failedCount} Failed
                </span>
                {' • '}Organized into <code className="text-cyan-300">docx/</code>,{' '}
                <code className="text-cyan-300">pdf/</code> &amp; <code className="text-cyan-300">logs/</code>.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
            {batchResult.failedCount > 0 && (
              <button
                onClick={() => executeBatch(true)}
                className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 font-semibold border border-amber-500/30 transition-all text-sm"
              >
                <RotateCcw className="h-4 w-4" />
                Retry Failed ({batchResult.failedCount})
              </button>
            )}
            <button
              onClick={handleDownloadLogCsv}
              className="flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium border border-slate-700 transition-all text-sm"
            >
              <Download className="h-4 w-4" />
              Log CSV
            </button>
            <button
              onClick={handleDownloadZip}
              className="flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-semibold transition-all shadow-md text-sm"
            >
              <Download className="h-4 w-4" />
              Download Batch ZIP
            </button>
          </div>
        </div>
      )}

      {/* Designer & Live Sample Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Footer Designer (5 Cols) */}
        <div className="lg:col-span-5 bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-slate-800">
            <Settings2 className="h-4 w-4 text-cyan-400" />
            <h2 className="font-semibold text-slate-200">Footer Designer</h2>
          </div>

          {/* Footer Text Template */}
          <div className="text-xs space-y-2">
            <label className="text-slate-400 block">Footer Text Template:</label>
            <textarea
              rows={2}
              value={footerConfig.template}
              onChange={(e) => setFooterConfig((prev) => ({ ...prev, template: e.target.value }))}
              placeholder="Name: {{Name}} | Roll No: {{Roll Number}} | Class: {{Class}}"
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-slate-200 focus:border-cyan-500 focus:outline-none resize-none"
            />
            <div className="flex flex-wrap gap-1.5">
              {(parsedData?.headers && parsedData.headers.length > 0
                ? parsedData.headers
                : ['Name', 'Roll Number', 'Class']
              ).map((col) => (
                <button
                  key={col}
                  type="button"
                  onClick={() => insertPlaceholder(`{{${col}}}`)}
                  className="px-2 py-0.5 rounded bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-300 border border-cyan-500/20 text-[11px] transition-colors"
                >
                  + {`{{${col}}}`}
                </button>
              ))}
            </div>
          </div>

          {/* Font Family */}
          <div className="text-xs">
            <label className="text-slate-400 block mb-1">Footer Font (English &amp; Marathi):</label>
            <select
              value={footerConfig.fontFamily}
              onChange={(e) => setFooterConfig((prev) => ({ ...prev, fontFamily: e.target.value }))}
              className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-2 text-slate-200 focus:border-cyan-500 focus:outline-none"
            >
              <optgroup label="Marathi & Devanagari">
                {CERTIFICATE_FONTS.filter((f) => f.category === 'marathi').map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Clean Sans-Serif & Serif">
                {CERTIFICATE_FONTS.filter((f) => f.category !== 'marathi').map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>

          {/* Size & Color */}
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <label className="text-slate-400 block mb-1">Font Size (pt):</label>
              <input
                type="number"
                min={6}
                max={32}
                value={footerConfig.fontSize}
                onChange={(e) =>
                  setFooterConfig((prev) => ({
                    ...prev,
                    fontSize: Math.max(6, Math.min(32, parseInt(e.target.value, 10) || 10)),
                  }))
                }
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-3 py-1.5 text-slate-200 focus:border-cyan-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="text-slate-400 block mb-1">Font Color:</label>
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={footerConfig.fontColor}
                  onChange={(e) =>
                    setFooterConfig((prev) => ({ ...prev, fontColor: e.target.value }))
                  }
                  className="h-8 w-10 bg-transparent rounded cursor-pointer"
                />
                <input
                  type="text"
                  value={footerConfig.fontColor}
                  onChange={(e) =>
                    setFooterConfig((prev) => ({ ...prev, fontColor: e.target.value }))
                  }
                  className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2 py-1 text-slate-200 focus:border-cyan-500 focus:outline-none uppercase"
                />
              </div>
            </div>
          </div>

          {/* Alignment & Style */}
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <label className="text-slate-400 block mb-1">Alignment:</label>
              <div className="flex rounded-lg overflow-hidden border border-slate-800 bg-slate-950">
                {(
                  [
                    { id: 'left', icon: AlignLeft },
                    { id: 'center', icon: AlignCenter },
                    { id: 'right', icon: AlignRight },
                  ] as const
                ).map((item) => {
                  const Icon = item.icon;
                  const active = footerConfig.alignment === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setFooterConfig((prev) => ({ ...prev, alignment: item.id }))}
                      className={`flex-1 py-1.5 flex items-center justify-center transition-colors ${
                        active
                          ? 'bg-cyan-500 text-slate-950'
                          : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800'
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                    </button>
                  );
                })}
              </div>
            </div>

            <div>
              <label className="text-slate-400 block mb-1">Style:</label>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setFooterConfig((prev) => ({ ...prev, bold: !prev.bold }))}
                  className={`flex-1 py-1.5 rounded-lg border flex items-center justify-center gap-1 transition-colors ${
                    footerConfig.bold
                      ? 'bg-cyan-500/20 border-cyan-500 text-cyan-300'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Bold className="h-3.5 w-3.5" /> Bold
                </button>
                <button
                  type="button"
                  onClick={() => setFooterConfig((prev) => ({ ...prev, italic: !prev.italic }))}
                  className={`flex-1 py-1.5 rounded-lg border flex items-center justify-center gap-1 transition-colors ${
                    footerConfig.italic
                      ? 'bg-cyan-500/20 border-cyan-500 text-cyan-300'
                      : 'bg-slate-950 border-slate-800 text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Italic className="h-3.5 w-3.5" /> Italic
                </button>
              </div>
            </div>
          </div>

          {/* Insert Mode & Section Scope */}
          <div className="grid grid-cols-2 gap-3 text-xs">
            <div>
              <label className="text-slate-400 block mb-1">Footer Mode:</label>
              <select
                value={footerConfig.mode}
                onChange={(e) =>
                  setFooterConfig((prev) => ({ ...prev, mode: e.target.value as any }))
                }
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-200 focus:border-cyan-500 focus:outline-none"
              >
                <option value="replace">Replace Footer</option>
                <option value="append">Append Below Existing</option>
                <option value="prepend">Prepend Above Existing</option>
              </select>
            </div>
            <div>
              <label className="text-slate-400 block mb-1">Target Sections:</label>
              <select
                value={footerConfig.scope}
                onChange={(e) =>
                  setFooterConfig((prev) => ({ ...prev, scope: e.target.value as any }))
                }
                className="w-full bg-slate-950 border border-slate-800 rounded-lg px-2.5 py-1.5 text-slate-200 focus:border-cyan-500 focus:outline-none"
              >
                <option value="all">All Sections &amp; Footers</option>
                <option value="default_only">Default Footers Only</option>
                <option value="section_1_only">Section 1 Only</option>
              </select>
            </div>
          </div>

          {/* Options Checkboxes */}
          <div className="pt-2 border-t border-slate-800 flex flex-wrap gap-4 text-xs text-slate-300">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={footerConfig.topBorder}
                onChange={(e) =>
                  setFooterConfig((prev) => ({ ...prev, topBorder: e.target.checked }))
                }
                className="accent-cyan-500"
              />
              Divider Line
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={footerConfig.generateDocx}
                onChange={(e) =>
                  setFooterConfig((prev) => ({ ...prev, generateDocx: e.target.checked }))
                }
                className="accent-cyan-500"
              />
              Output .DOCX
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={footerConfig.generatePdf}
                onChange={(e) =>
                  setFooterConfig((prev) => ({ ...prev, generatePdf: e.target.checked }))
                }
                className="accent-cyan-500"
              />
              Output .PDF
            </label>
          </div>
        </div>

        {/* Live Sample Document Preview (7 Cols) */}
        <div className="lg:col-span-7 bg-slate-900 border border-slate-800 rounded-2xl p-6 flex flex-col">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-4 mb-4 border-b border-slate-800">
            <div className="flex items-center gap-2">
              <Eye className="h-5 w-5 text-cyan-400" />
              <h2 className="font-semibold text-slate-200">Sample Personalized Preview</h2>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {templateInfo && templateInfo.sectionCount > 1 && (
                <div className="flex items-center gap-1.5 bg-slate-950 border border-blue-500/30 rounded-xl px-2.5 py-1 text-xs text-slate-300">
                  <button
                    onClick={() => setPreviewSectionIdx((p) => Math.max(0, p - 1))}
                    disabled={previewSectionIdx === 0}
                    className="hover:text-cyan-400 disabled:opacity-30"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <span className="text-blue-300 font-medium">
                    Sec {previewSectionIdx + 1}/{templateInfo.sectionCount}
                  </span>
                  <button
                    onClick={() =>
                      setPreviewSectionIdx((p) => Math.min(templateInfo.sectionCount - 1, p + 1))
                    }
                    disabled={previewSectionIdx === templateInfo.sectionCount - 1}
                    className="hover:text-cyan-400 disabled:opacity-30"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}

              {parsedData && parsedData.rawRows.length > 0 && (
                <div className="flex items-center gap-1.5 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1 text-xs text-slate-300">
                  <button
                    onClick={() => setSelectedRowIndex((p) => Math.max(0, p - 1))}
                    disabled={selectedRowIndex === 0}
                    className="hover:text-cyan-400 disabled:opacity-30"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <span className="font-medium text-slate-200">
                    Student {selectedRowIndex + 1}/{parsedData.rawRows.length}
                  </span>
                  <button
                    onClick={() =>
                      setSelectedRowIndex((p) => Math.min(parsedData.rawRows.length - 1, p + 1))
                    }
                    disabled={selectedRowIndex === parsedData.rawRows.length - 1}
                    className="hover:text-cyan-400 disabled:opacity-30"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}

              {docxFile && (
                <button
                  type="button"
                  onClick={() => setShowFullPreviewModal(true)}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-300 border border-cyan-500/20 text-xs font-medium transition-colors"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                  <span>Full Preview</span>
                </button>
              )}
            </div>
          </div>

          {/* Full Scrollable Original Paper Sheet Preview */}
          <div className="flex-1 bg-slate-950 border border-slate-800/80 rounded-xl p-4 overflow-y-auto max-h-[600px]">
            {renderSectionSheet(activePreviewSection, previewSectionIdx, false)}
          </div>

          {/* Existing Section Footer Details */}
          {activeSection && activeSection.footers.length > 0 && (
            <div className="mt-3 text-[11px] text-slate-400 bg-slate-950/60 border border-slate-800 rounded-lg px-3 py-2">
              <strong className="text-slate-300">Section {activeSection.sectionNumber} Footers Detected:</strong>{' '}
              {activeSection.footers
                .map((f) => `${f.type} (${f.target.replace('word/', '')})`)
                .join(', ')}
            </div>
          )}
        </div>
      </div>

      {/* Processing Log Table */}
      {batchResult && (
        <div className="bg-slate-900 border border-slate-800 rounded-2xl p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="font-semibold text-slate-200">
              Batch Processing Log ({batchResult.logs.length} Students)
            </h2>
            <div className="flex items-center gap-1.5 text-xs">
              {(['ALL', 'SUCCESS', 'FAILED'] as const).map((tab) => (
                <button
                  key={tab}
                  onClick={() => setLogFilter(tab)}
                  className={`px-3 py-1 rounded-lg font-medium transition-colors ${
                    logFilter === tab
                      ? 'bg-cyan-500 text-slate-950'
                      : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  {tab === 'ALL'
                    ? `All (${batchResult.logs.length})`
                    : tab === 'SUCCESS'
                      ? `Success (${batchResult.successCount})`
                      : `Failed (${batchResult.failedCount})`}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-800 max-h-[380px]">
            <table className="w-full text-xs text-left text-slate-300">
              <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] sticky top-0">
                <tr>
                  <th className="px-3 py-2.5">#</th>
                  <th className="px-3 py-2.5">Roll No</th>
                  <th className="px-3 py-2.5">Student Name</th>
                  <th className="px-3 py-2.5">Class</th>
                  <th className="px-3 py-2.5">Output File</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5">Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {filteredLogs.map((log) => (
                  <tr key={log.rowIndex} className="hover:bg-slate-800/40">
                    <td className="px-3 py-2 text-slate-500">{log.rowIndex + 1}</td>
                    <td className="px-3 py-2 font-mono text-slate-300">{log.rollNumber || '-'}</td>
                    <td className="px-3 py-2 font-medium text-slate-200">{log.studentName}</td>
                    <td className="px-3 py-2 text-slate-400">{log.className || '-'}</td>
                    <td className="px-3 py-2 font-mono text-[11px] text-cyan-300">
                      {log.baseFilename}
                    </td>
                    <td className="px-3 py-2">
                      {log.status === 'SUCCESS' ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                          <CheckCircle2 className="h-3 w-3" /> OK
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-500/10 text-rose-400 border border-rose-500/20">
                          <XCircle className="h-3 w-3" /> Failed
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2 text-slate-400">
                      {log.status === 'SUCCESS' ? (
                        <span>
                          {log.docxSizeBytes ? `DOCX ${(log.docxSizeBytes / 1024).toFixed(1)}KB` : ''}
                          {log.docxSizeBytes && log.pdfSizeBytes ? ' • ' : ''}
                          {log.pdfSizeBytes
                            ? `PDF ${(log.pdfSizeBytes / 1024).toFixed(1)}KB ${log.pdfValid ? '✓' : '✗'}`
                            : ''}
                        </span>
                      ) : (
                        <span className="text-rose-400">{log.errorMessage}</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {/* Full Screen Original Document Preview Modal (All Sections) */}
      {showFullPreviewModal && templateInfo && (
        <div
          className="fixed inset-0 z-[100] bg-slate-950/90 backdrop-blur-sm flex flex-col p-3 sm:p-6"
          onClick={() => setShowFullPreviewModal(false)}
        >
          <div
            className="flex flex-wrap items-center justify-between gap-3 bg-slate-900 border border-slate-700 rounded-t-2xl px-4 sm:px-6 py-3"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <h3 className="font-bold text-slate-100 text-sm sm:text-base flex items-center gap-2">
                <FileText className="h-4 w-4 text-cyan-400" />
                Full Original Document Preview — {docxFile?.name}
              </h3>
              <p className="text-[11px] text-slate-400">
                Showing all {templateInfo.sectionCount} section{templateInfo.sectionCount > 1 ? 's' : ''} with live personalized footer
              </p>
            </div>

            <div className="flex items-center gap-2">
              {parsedData && parsedData.rawRows.length > 0 && (
                <div className="flex items-center gap-1.5 bg-slate-950 border border-slate-800 rounded-xl px-2.5 py-1 text-xs text-slate-300">
                  <button
                    onClick={() => setSelectedRowIndex((p) => Math.max(0, p - 1))}
                    disabled={selectedRowIndex === 0}
                    className="hover:text-cyan-400 disabled:opacity-30"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <span className="font-medium text-slate-200">
                    Student {selectedRowIndex + 1}/{parsedData.rawRows.length}
                  </span>
                  <button
                    onClick={() =>
                      setSelectedRowIndex((p) => Math.min(parsedData.rawRows.length - 1, p + 1))
                    }
                    disabled={selectedRowIndex === parsedData.rawRows.length - 1}
                    className="hover:text-cyan-400 disabled:opacity-30"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}

              <button
                onClick={() => setShowFullPreviewModal(false)}
                className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors"
                title="Close Full Preview"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          <div
            className="flex-1 bg-slate-950/95 border-x border-b border-slate-700 rounded-b-2xl p-4 sm:p-8 overflow-y-auto space-y-6"
            onClick={(e) => e.stopPropagation()}
          >
            {(templateInfo.previewSections && templateInfo.previewSections.length > 0
              ? templateInfo.previewSections
              : [null]
            ).map((secPreview, idx) => renderSectionSheet(secPreview, idx, true))}
          </div>
        </div>
      )}
    </div>
  );
};

export default DocxFooterGeneratorPage;
