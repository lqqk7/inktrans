export interface PdfRawTextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  hasEOL?: boolean;
}

export interface PdfParagraph {
  id: string;
  text: string;
  /** Normalized top ratio (0..1) relative to page height for click-to-highlight alignment */
  topRatio: number;
  /** Approximate font size to distinguish headings from body paragraphs */
  isHeading: boolean;
}

interface TextLine {
  y: number;
  minX: number;
  maxX: number;
  height: number;
  text: string;
}

/**
 * Reconstructs natural readable paragraphs from raw pdf.js `getTextContent().items`
 * by clustering items into horizontal lines, merging consecutive lines with
 * compatible spacing/columns, and repairing hyphenated English line breaks.
 */
export function mergePdfTextItemsToParagraphs(
  items: readonly PdfRawTextItem[],
  pageHeight: number,
  pageIndex: number,
): PdfParagraph[] {
  const valid = items.filter((it) => it.str && it.str.trim().length > 0);
  if (valid.length === 0) return [];

  // 1. Group items into lines (PDF coordinates: y increases upward)
  const sorted = [...valid].sort((a, b) => {
    const yDiff = b.y - a.y;
    const tol = Math.max(a.height, b.height, 8) * 0.45;
    if (Math.abs(yDiff) > tol) return yDiff;
    return a.x - b.x;
  });

  const lines: TextLine[] = [];
  for (const item of sorted) {
    const h = Math.max(6, Math.abs(item.height) || 11);
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - item.y) <= Math.max(last.height, h) * 0.48) {
      const gap = item.x - last.maxX;
      // Wide horizontal gap likely indicates separate column; keep a space or flush
      const needSpace =
        gap > h * 0.18 &&
        !last.text.endsWith(' ') &&
        !item.str.startsWith(' ') &&
        !/[\u4e00-\u9fff]$/.test(last.text);
      last.text += (needSpace ? ' ' : '') + item.str;
      last.maxX = Math.max(last.maxX, item.x + Math.max(0, item.width));
      last.minX = Math.min(last.minX, item.x);
      last.height = Math.max(last.height, h);
    } else {
      lines.push({
        y: item.y,
        minX: item.x,
        maxX: item.x + Math.max(0, item.width),
        height: h,
        text: item.str,
      });
    }
  }

  // Median line height helps separate headings and paragraph breaks
  const heights = lines.map((l) => l.height).sort((a, b) => a - b);
  const medianH = heights[Math.floor(heights.length / 2)] || 11;

  // 2. Merge adjacent lines into natural paragraphs
  const paragraphs: PdfParagraph[] = [];
  let curLines: TextLine[] = [];

  const flush = () => {
    if (curLines.length === 0) return;
    let combined = '';
    for (let i = 0; i < curLines.length; i++) {
      const seg = curLines[i].text.replace(/\s+/g, ' ').trim();
      if (!seg) continue;
      if (!combined) {
        combined = seg;
      } else if (/[A-Za-z]-$/.test(combined) && /^[a-z]/.test(seg)) {
        // Rejoin hyphenated English word across lines
        combined = combined.slice(0, -1) + seg;
      } else if (/[\u4e00-\u9fff\u3040-\u30ff]$/.test(combined) && /^[\u4e00-\u9fff\u3040-\u30ff]/.test(seg)) {
        combined += seg;
      } else {
        combined += ` ${seg}`;
      }
    }
    const text = combined.trim();
    const avgH = curLines.reduce((s, l) => s + l.height, 0) / curLines.length;
    const firstY = curLines[0].y;
    curLines = [];

    // Filter out isolated page numbers or pure symbols
    if (text.length < 3 || /^\d{1,4}$/.test(text)) return;

    const topRatio =
      pageHeight > 0 ? Math.min(1, Math.max(0, 1 - firstY / pageHeight)) : 0;

    paragraphs.push({
      id: `p${pageIndex}_${paragraphs.length}`,
      text,
      topRatio,
      isHeading: avgH >= medianH * 1.22 && text.length < 180,
    });
  };

  for (const line of lines) {
    const prev = curLines[curLines.length - 1];
    if (!prev) {
      curLines.push(line);
      continue;
    }

    const verticalGap = prev.y - line.y;
    const lineH = Math.max(prev.height, line.height);
    const largeGap = verticalGap > lineH * 1.68;
    const fontJump = Math.abs(line.height - prev.height) > medianH * 0.28;
    const prevEndedSentence = /[.?!。？！:：]$/.test(prev.text.trim());
    const newIndent = line.minX - prev.minX > lineH * 1.4 && prevEndedSentence;
    const bulletStart = /^(?:[-•·▪●]|\d+[.)]|\(\d+\))\s+/.test(line.text.trim());

    if (largeGap || fontJump || newIndent || bulletStart) {
      flush();
    }
    curLines.push(line);
  }
  flush();

  return paragraphs;
}
