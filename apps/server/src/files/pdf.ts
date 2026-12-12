import { PDFDocument, StandardFonts, degrees, rgb, type PDFFont, type PDFPage } from "pdf-lib";

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const MARGIN = 54;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2;

const TEXT_COLOR = rgb(0.15, 0.16, 0.2);
const HEADING_COLOR = rgb(0.1, 0.12, 0.18);
const MUTED_COLOR = rgb(0.45, 0.47, 0.52);

/**
 * Standard PDF fonts only support WinAnsi characters. Replace common "smart" characters
 * and strip anything else (emoji, CJK) so pdf-lib never throws while encoding text.
 */
export function sanitizePdfText(font: PDFFont, text: string): string {
  const normalized = text
    .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u2033]/g, '"')
    .replace(/[\u2013\u2014\u2212]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/[\u00A0\u2007\u202F]/g, " ")
    .replace(/\t/g, "    ");
  const supported = new Set(font.getCharacterSet());
  let out = "";
  for (const ch of normalized) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === "\n" || supported.has(code)) out += ch;
    else out += "?";
  }
  return out;
}

function wrapByWidth(text: string, font: PDFFont, size: number, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (font.widthOfTextAtSize(candidate, size) <= maxWidth) {
      current = candidate;
      continue;
    }
    if (current) lines.push(current);
    // Hard-break very long words (URLs etc.)
    let rest = word;
    while (font.widthOfTextAtSize(rest, size) > maxWidth && rest.length > 1) {
      let cut = rest.length - 1;
      while (cut > 1 && font.widthOfTextAtSize(rest.slice(0, cut), size) > maxWidth) cut--;
      lines.push(rest.slice(0, cut));
      rest = rest.slice(cut);
    }
    current = rest;
  }
  if (current) lines.push(current);
  return lines;
}

type Block =
  | { kind: "heading"; level: 1 | 2 | 3; text: string }
  | { kind: "bullet"; text: string; marker: string }
  | { kind: "paragraph"; text: string }
  | { kind: "rule" };

/** Light markdown: "# ", "## ", "### " headings, "- " / "* " / "1. " lists, "---" rules. */
function parseBlocks(paragraphs: string[]): Block[] {
  const blocks: Block[] = [];
  for (const raw of paragraphs) {
    const lines = raw.replace(/\r\n/g, "\n").split("\n");
    let buffer: string[] = [];
    const flush = () => {
      const text = buffer.join(" ").trim();
      if (text) blocks.push({ kind: "paragraph", text });
      buffer = [];
    };
    for (const line of lines) {
      const trimmed = line.trim();
      const heading = /^(#{1,3})\s+(.*)$/.exec(trimmed);
      const bullet = /^[-*\u2022]\s+(.*)$/.exec(trimmed);
      const numbered = /^(\d+[.)])\s+(.*)$/.exec(trimmed);
      if (!trimmed) {
        flush();
      } else if (/^(-{3,}|_{3,}|\*{3,})$/.test(trimmed)) {
        flush();
        blocks.push({ kind: "rule" });
      } else if (heading) {
        flush();
        blocks.push({
          kind: "heading",
          level: Math.min(3, heading[1]!.length) as 1 | 2 | 3,
          text: heading[2]!.replace(/\*\*/g, ""),
        });
      } else if (bullet) {
        flush();
        blocks.push({ kind: "bullet", marker: "\u2022", text: bullet[1]!.replace(/\*\*/g, "") });
      } else if (numbered) {
        flush();
        blocks.push({ kind: "bullet", marker: numbered[1]!, text: numbered[2]!.replace(/\*\*/g, "") });
      } else {
        buffer.push(trimmed.replace(/\*\*/g, ""));
      }
    }
    flush();
  }
  return blocks;
}

async function drawDocument(pdf: PDFDocument, title: string | null, paragraphs: string[]) {
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  let page: PDFPage = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
  let y = PAGE_HEIGHT - MARGIN;

  const ensureSpace = (needed: number) => {
    if (y - needed < MARGIN) {
      page = pdf.addPage([PAGE_WIDTH, PAGE_HEIGHT]);
      y = PAGE_HEIGHT - MARGIN;
    }
  };

  const drawLines = (
    text: string,
    opts: { f: PDFFont; size: number; color: ReturnType<typeof rgb>; indent?: number; gapAfter: number },
  ) => {
    const indent = opts.indent ?? 0;
    const lineHeight = opts.size * 1.45;
    const safe = sanitizePdfText(opts.f, text);
    for (const line of wrapByWidth(safe, opts.f, opts.size, CONTENT_WIDTH - indent)) {
      ensureSpace(lineHeight);
      page.drawText(line, { x: MARGIN + indent, y: y - opts.size, size: opts.size, font: opts.f, color: opts.color });
      y -= lineHeight;
    }
    y -= opts.gapAfter;
  };

  if (title) {
    drawLines(title, { f: bold, size: 20, color: HEADING_COLOR, gapAfter: 4 });
    ensureSpace(14);
    page.drawLine({
      start: { x: MARGIN, y: y - 2 },
      end: { x: PAGE_WIDTH - MARGIN, y: y - 2 },
      thickness: 0.8,
      color: rgb(0.85, 0.86, 0.9),
    });
    y -= 18;
  }

  for (const block of parseBlocks(paragraphs)) {
    if (block.kind === "heading") {
      const size = block.level === 1 ? 16 : block.level === 2 ? 13.5 : 12;
      y -= 4;
      drawLines(block.text, { f: bold, size, color: HEADING_COLOR, gapAfter: 4 });
    } else if (block.kind === "bullet") {
      const size = 11;
      ensureSpace(size * 1.45);
      const marker = sanitizePdfText(font, block.marker);
      page.drawText(marker, { x: MARGIN + 6, y: y - size, size, font, color: MUTED_COLOR });
      drawLines(block.text, { f: font, size, color: TEXT_COLOR, indent: 22, gapAfter: 3 });
    } else if (block.kind === "rule") {
      ensureSpace(14);
      page.drawLine({
        start: { x: MARGIN, y: y - 6 },
        end: { x: PAGE_WIDTH - MARGIN, y: y - 6 },
        thickness: 0.6,
        color: rgb(0.85, 0.86, 0.9),
      });
      y -= 16;
    } else {
      drawLines(block.text, { f: font, size: 11, color: TEXT_COLOR, gapAfter: 8 });
    }
  }
}

function addPageNumbers(pdf: PDFDocument, font: PDFFont) {
  const pages = pdf.getPages();
  pages.forEach((p, i) => {
    const label = `${i + 1} / ${pages.length}`;
    const width = font.widthOfTextAtSize(label, 9);
    p.drawText(label, { x: (p.getWidth() - width) / 2, y: 26, size: 9, font, color: MUTED_COLOR });
  });
}

export async function createPdfBuffer(title: string, paragraphs: string[]): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(title);
  pdf.setCreator("Personal Browser Agent");
  await drawDocument(pdf, title, paragraphs);
  addPageNumbers(pdf, await pdf.embedFont(StandardFonts.Helvetica));
  return Buffer.from(await pdf.save());
}

export async function appendPdfPage(existing: Buffer, paragraphs: string[]): Promise<Buffer> {
  const pdf = await PDFDocument.load(existing, { ignoreEncryption: true });
  await drawDocument(pdf, null, paragraphs);
  return Buffer.from(await pdf.save());
}

export async function stampPdfText(params: {
  existing: Buffer;
  text: string;
  pageIndex?: number;
  x?: number;
  y?: number;
  fontSize?: number;
}): Promise<Buffer> {
  const pdf = await PDFDocument.load(params.existing, { ignoreEncryption: true });
  const pages = pdf.getPages();
  const page = pages[params.pageIndex ?? 0] ?? pages[0];
  if (!page) {
    throw new Error("PDF has no pages to stamp.");
  }
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText(sanitizePdfText(font, params.text.slice(0, 240)), {
    x: params.x ?? MARGIN,
    y: params.y ?? 36,
    size: params.fontSize ?? 12,
    font,
    color: TEXT_COLOR,
  });
  return Buffer.from(await pdf.save());
}

export async function mergePdfBuffers(buffers: Buffer[]): Promise<Buffer> {
  const out = await PDFDocument.create();
  for (const buf of buffers) {
    const src = await PDFDocument.load(buf, { ignoreEncryption: true });
    const copied = await out.copyPages(src, src.getPageIndices());
    for (const page of copied) out.addPage(page);
  }
  return Buffer.from(await out.save());
}

function normalizePageIndices(pages: number[], total: number): number[] {
  const set = new Set<number>();
  for (const p of pages) {
    if (Number.isInteger(p) && p >= 0 && p < total) set.add(p);
  }
  return [...set].sort((a, b) => a - b);
}

/** Keep only the listed 0-based pages, in the order given. */
export async function extractPdfPages(existing: Buffer, pages: number[]): Promise<Buffer> {
  const src = await PDFDocument.load(existing, { ignoreEncryption: true });
  const valid = pages.filter((p) => Number.isInteger(p) && p >= 0 && p < src.getPageCount());
  if (valid.length === 0) throw new Error(`No valid pages. The PDF has ${src.getPageCount()} pages (0-based).`);
  const out = await PDFDocument.create();
  const copied = await out.copyPages(src, valid);
  for (const page of copied) out.addPage(page);
  return Buffer.from(await out.save());
}

export async function removePdfPages(existing: Buffer, pages: number[]): Promise<Buffer> {
  const pdf = await PDFDocument.load(existing, { ignoreEncryption: true });
  const indices = normalizePageIndices(pages, pdf.getPageCount());
  if (indices.length === 0) throw new Error(`No valid pages. The PDF has ${pdf.getPageCount()} pages (0-based).`);
  if (indices.length >= pdf.getPageCount()) throw new Error("Cannot remove every page from a PDF.");
  for (const idx of indices.reverse()) pdf.removePage(idx);
  return Buffer.from(await pdf.save());
}

export async function rotatePdfPages(existing: Buffer, pages: number[] | undefined, angle: number): Promise<Buffer> {
  if (![90, 180, 270, -90].includes(angle)) throw new Error("Rotation must be 90, 180, or 270 degrees.");
  const pdf = await PDFDocument.load(existing, { ignoreEncryption: true });
  const all = pdf.getPages();
  const targets = pages && pages.length > 0 ? normalizePageIndices(pages, all.length) : all.map((_, i) => i);
  for (const idx of targets) {
    const page = all[idx]!;
    page.setRotation(degrees((page.getRotation().angle + angle + 360) % 360));
  }
  return Buffer.from(await pdf.save());
}

export interface PdfFormField {
  name: string;
  type: string;
  value: string | boolean | null;
  options?: string[];
}

export async function listPdfFormFields(existing: Buffer): Promise<PdfFormField[]> {
  try {
    const pdf = await PDFDocument.load(existing, { ignoreEncryption: true });
    return pdf
      .getForm()
      .getFields()
      .map((field) => {
        const type = field.constructor.name.replace(/^PDF/, "");
        const f = field as unknown as {
          getText?: () => string | undefined;
          isChecked?: () => boolean;
          getSelected?: () => string[] | string | undefined;
          getOptions?: () => string[];
        };
        let value: string | boolean | null = null;
        if (f.getText) value = f.getText() ?? "";
        else if (f.isChecked) value = f.isChecked();
        else if (f.getSelected) {
          const sel = f.getSelected();
          value = Array.isArray(sel) ? sel.join(", ") : (sel ?? null);
        }
        return {
          name: field.getName(),
          type,
          value,
          ...(f.getOptions ? { options: f.getOptions() } : {}),
        };
      });
  } catch {
    return [];
  }
}

/** Fill AcroForm fields by name. Text fields take strings, checkboxes take "true"/"false", dropdowns/radios take an option. */
export async function fillPdfForm(
  existing: Buffer,
  values: Record<string, string>,
  flatten = false,
): Promise<{ buffer: Buffer; filled: string[]; missing: string[] }> {
  const pdf = await PDFDocument.load(existing, { ignoreEncryption: true });
  const form = pdf.getForm();
  const fields = new Map(form.getFields().map((f) => [f.getName(), f]));
  if (fields.size === 0) throw new Error("This PDF has no fillable form fields. Use stamp_text instead.");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const filled: string[] = [];
  const missing: string[] = [];

  for (const [name, raw] of Object.entries(values)) {
    const field = fields.get(name);
    if (!field) {
      missing.push(name);
      continue;
    }
    const f = field as unknown as {
      setText?: (v: string) => void;
      check?: () => void;
      uncheck?: () => void;
      select?: (v: string) => void;
    };
    if (f.setText) f.setText(sanitizePdfText(font, raw));
    else if (f.check && f.uncheck) (/^(true|yes|1|on|x|checked)$/i.test(raw.trim()) ? f.check() : f.uncheck());
    else if (f.select) f.select(raw);
    else {
      missing.push(name);
      continue;
    }
    filled.push(name);
  }

  form.updateFieldAppearances(font);
  if (flatten) form.flatten();
  return { buffer: Buffer.from(await pdf.save()), filled, missing };
}

export async function getPdfPageCount(existing: Buffer): Promise<number | null> {
  try {
    const pdf = await PDFDocument.load(existing, { ignoreEncryption: true });
    return pdf.getPageCount();
  } catch {
    return null;
  }
}

export function ensurePdfName(name: string): string {
  const trimmed = name.trim() || "document";
  return trimmed.toLowerCase().endsWith(".pdf") ? trimmed : `${trimmed}.pdf`;
}
