/**
 * Pure helpers for Image Board. Kept DOM-free so geometry and clipboard
 * behavior can be verified with Node's built-in test runner.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.ImageBoardCore = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  const MIME_EXTENSIONS = {
    'image/jpeg': 'jpg',
    'image/png': 'png',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/svg+xml': 'svg',
    'image/bmp': 'bmp',
  };

  function isEditableTarget(target) {
    if (!target) return false;
    const tagName = String(target.tagName || '').toUpperCase();
    return Boolean(target.isContentEditable || tagName === 'INPUT' || tagName === 'TEXTAREA');
  }

  function imageClipboardItems(items, allowedTypes) {
    const allowed = new Set(allowedTypes || []);
    return Array.from(items || []).filter((item) => item.kind === 'file' && allowed.has(item.type));
  }

  function pastedFilename(mimeType, date, ordinal = 0) {
    const extension = MIME_EXTENSIONS[mimeType] || 'png';
    const iso = new Date(date).toISOString();
    const stamp = `${iso.slice(0, 10)}-${iso.slice(11, 19).replace(/:/g, '')}`;
    const suffix = ordinal > 0 ? `-${ordinal}` : '';
    return `pasted-${stamp}${suffix}.${extension}`;
  }

  function clipboardImageFiles(items, options = {}) {
    const {
      allowedTypes = [],
      maxBytes = Infinity,
      date = new Date(),
    } = options;
    const FileCtor = options.FileCtor || (typeof File !== 'undefined' ? File : null);
    if (!FileCtor) throw new Error('File constructor is unavailable');

    const files = [];
    const rejected = [];
    for (const item of imageClipboardItems(items, allowedTypes)) {
      const blob = item.getAsFile?.();
      if (!blob) continue;
      if (blob.size > maxBytes) {
        rejected.push(blob);
        continue;
      }
      files.push(new FileCtor(
        [blob],
        pastedFilename(blob.type || item.type, date, files.length),
        { type: blob.type || item.type },
      ));
    }
    return { files, rejected };
  }

  function placeMissingLayouts(files, savedLayouts, options = {}) {
    const {
      columns = 4,
      startX = 48,
      startY = 48,
      width = 240,
      height = 180,
      gapX = 32,
      gapY = 32,
    } = options;
    const savedById = new Map((savedLayouts || []).map((layout) => [layout.file_id, layout]));
    const occupied = (savedLayouts || []).map(({ x, y, width: savedWidth, height: savedHeight }) => ({
      x,
      y,
      width: savedWidth,
      height: savedHeight,
    }));
    const missing = [];
    let slotIndex = 0;
    const layouts = (files || []).map((file) => {
      const saved = savedById.get(file.id);
      if (saved) return saved;
      const cardWidth = file.board_width || width;
      const cardHeight = file.board_height || height;
      let layout;
      do {
        layout = {
          file_id: file.id,
          x: startX + (slotIndex % columns) * (width + gapX),
          y: startY + Math.floor(slotIndex / columns) * (height + gapY),
          width: cardWidth,
          height: cardHeight,
        };
        slotIndex++;
      } while (occupied.some((rectangle) => rectanglesOverlap(layout, rectangle)));
      missing.push(layout);
      occupied.push(layout);
      return layout;
    });
    return { layouts, missing };
  }

  function rectanglesOverlap(a, b) {
    return a.x < b.x + b.width
      && a.x + a.width > b.x
      && a.y < b.y + b.height
      && a.y + a.height > b.y;
  }

  function cardSizeForImage(naturalWidth, naturalHeight, options = {}) {
    const {
      maxWidth = 240,
      maxImageHeight = 320,
      minWidth = 120,
      captionHeight = 28,
    } = options;
    const safeWidth = Math.max(1, Number(naturalWidth) || 1);
    const safeHeight = Math.max(1, Number(naturalHeight) || 1);
    let scale = Math.min(maxWidth / safeWidth, maxImageHeight / safeHeight);
    let width = safeWidth * scale;
    let imageHeight = safeHeight * scale;
    if (width < minWidth) {
      scale = minWidth / safeWidth;
      width = minWidth;
      imageHeight = safeHeight * scale;
    }
    return {
      width: Math.round(width),
      height: Math.round(imageHeight + captionHeight),
    };
  }

  function moveGeometry(start, dx, dy) {
    return {
      x: start.x + dx,
      y: start.y + dy,
      width: start.width,
      height: start.height,
    };
  }

  function resizeGeometry(start, dx, dy, corner, minSize = 120, captionHeight = 0) {
    const west = corner.includes('w');
    const north = corner.includes('n');
    const horizontalScale = (west ? -dx : dx) / start.width;
    const imageHeight = Math.max(1, start.height - captionHeight);
    const verticalScale = (north ? -dy : dy) / imageHeight;
    const scaleDelta = Math.abs(horizontalScale) >= Math.abs(verticalScale)
      ? horizontalScale
      : verticalScale;
    const width = Math.max(minSize, start.width * (1 + scaleDelta));
    const height = width / (start.width / imageHeight) + captionHeight;
    return {
      x: west ? start.x + start.width - width : start.x,
      y: north ? start.y + start.height - height : start.y,
      width,
      height,
    };
  }

  return {
    isEditableTarget,
    imageClipboardItems,
    clipboardImageFiles,
    pastedFilename,
    cardSizeForImage,
    placeMissingLayouts,
    moveGeometry,
    resizeGeometry,
  };
});
