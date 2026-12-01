const test = require('node:test');
const assert = require('node:assert/strict');
const ImageBoardCore = require('../js/image-board-core.js');

const allowedTypes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/svg+xml', 'image/bmp'];

test('editable targets keep ownership of paste events', () => {
  assert.equal(ImageBoardCore.isEditableTarget({ tagName: 'INPUT' }), true);
  assert.equal(ImageBoardCore.isEditableTarget({ tagName: 'textarea' }), true);
  assert.equal(ImageBoardCore.isEditableTarget({ tagName: 'DIV', isContentEditable: true }), true);
  assert.equal(ImageBoardCore.isEditableTarget({ tagName: 'BUTTON' }), false);
  assert.equal(ImageBoardCore.isEditableTarget(null), false);
});

test('clipboard filtering returns only allowed image file items', () => {
  const png = { kind: 'file', type: 'image/png', id: 'png' };
  const text = { kind: 'string', type: 'text/plain', id: 'text' };
  const pdf = { kind: 'file', type: 'application/pdf', id: 'pdf' };
  const webp = { kind: 'file', type: 'image/webp', id: 'webp' };

  assert.deepEqual(ImageBoardCore.imageClipboardItems([text, png, pdf, webp], allowedTypes), [png, webp]);
});

test('pasted filenames are deterministic and use the MIME extension', () => {
  const when = new Date('2026-12-02T14:35:22Z');
  assert.equal(ImageBoardCore.pastedFilename('image/png', when, 0), 'pasted-2026-12-02-143522.png');
  assert.equal(ImageBoardCore.pastedFilename('image/png', when, 2), 'pasted-2026-12-02-143522-2.png');

  const expected = {
    'image/jpeg': 'jpg',
    'image/gif': 'gif',
    'image/webp': 'webp',
    'image/svg+xml': 'svg',
    'image/bmp': 'bmp',
  };
  for (const [mime, extension] of Object.entries(expected)) {
    assert.equal(ImageBoardCore.pastedFilename(mime, when, 0), `pasted-2026-12-02-143522.${extension}`);
  }
});

test('default placement preserves saved rows and deterministically separates missing images', () => {
  const files = [{ id: 'newest' }, { id: 'saved' }, { id: 'oldest' }];
  const saved = [{ file_id: 'saved', x: 811, y: 413, width: 310, height: 155, updated_at: 'kept' }];
  const options = { columns: 2, startX: 20, startY: 30, width: 200, height: 100, gapX: 10, gapY: 20 };

  const first = ImageBoardCore.placeMissingLayouts(files, saved, options);
  const second = ImageBoardCore.placeMissingLayouts(files, saved, options);

  assert.deepEqual(first, second);
  assert.deepEqual(first.layouts.find((layout) => layout.file_id === 'saved'), saved[0]);
  assert.deepEqual(first.missing, [
    { file_id: 'newest', x: 20, y: 30, width: 200, height: 100 },
    { file_id: 'oldest', x: 230, y: 30, width: 200, height: 100 },
  ]);
  const rectangles = first.missing.map(({ x, y, width, height }) => `${x}:${y}:${width}:${height}`);
  assert.equal(new Set(rectangles).size, rectangles.length);
});

test('default placement skips grid slots occupied by saved cards', () => {
  const files = [{ id: 'saved' }, { id: 'new' }];
  const saved = [{ file_id: 'saved', x: 20, y: 30, width: 200, height: 100 }];
  const result = ImageBoardCore.placeMissingLayouts(files, saved, {
    columns: 2,
    startX: 20,
    startY: 30,
    width: 200,
    height: 100,
    gapX: 10,
    gapY: 20,
  });

  assert.deepEqual(result.missing, [
    { file_id: 'new', x: 230, y: 30, width: 200, height: 100 },
  ]);
});

test('card sizing preserves source image aspect and includes a fixed caption', () => {
  assert.deepEqual(
    ImageBoardCore.cardSizeForImage(4000, 1000, { maxWidth: 240, maxImageHeight: 320, minWidth: 120, captionHeight: 28 }),
    { width: 240, height: 88 },
  );
  assert.deepEqual(
    ImageBoardCore.cardSizeForImage(1000, 4000, { maxWidth: 240, maxImageHeight: 320, minWidth: 120, captionHeight: 28 }),
    { width: 120, height: 508 },
  );

  const portrait = { x: 10, y: 20, width: 120, height: 508 };
  const resized = ImageBoardCore.resizeGeometry(portrait, 60, 0, 'se', 120, 28);
  assert.equal(resized.width / (resized.height - 28), 0.25);
});

test('movement adds canvas deltas without changing dimensions', () => {
  assert.deepEqual(
    ImageBoardCore.moveGeometry({ x: 10, y: 20, width: 200, height: 100 }, 35, -8),
    { x: 45, y: 12, width: 200, height: 100 },
  );
});

test('corner resize preserves aspect ratio, opposite anchor, and minimum width', () => {
  const start = { x: 100, y: 80, width: 240, height: 120 };
  const cases = {
    se: { result: ImageBoardCore.resizeGeometry(start, 60, 10, 'se', 120), anchorX: 100, anchorY: 80 },
    sw: { result: ImageBoardCore.resizeGeometry(start, -60, 10, 'sw', 120), anchorX: 340, anchorY: 80 },
    ne: { result: ImageBoardCore.resizeGeometry(start, 60, -10, 'ne', 120), anchorX: 100, anchorY: 200 },
    nw: { result: ImageBoardCore.resizeGeometry(start, -60, -10, 'nw', 120), anchorX: 340, anchorY: 200 },
  };

  for (const [corner, { result, anchorX, anchorY }] of Object.entries(cases)) {
    assert.equal(result.width / result.height, 2, `${corner} keeps aspect ratio`);
    assert.ok(result.width >= 120, `${corner} respects minimum width`);
    const anchoredX = corner.includes('w') ? result.x + result.width : result.x;
    const anchoredY = corner.includes('n') ? result.y + result.height : result.y;
    assert.equal(anchoredX, anchorX, `${corner} keeps opposite horizontal edge`);
    assert.equal(anchoredY, anchorY, `${corner} keeps opposite vertical edge`);
  }

  const minimum = ImageBoardCore.resizeGeometry(start, -1000, -1000, 'se', 120);
  assert.deepEqual(minimum, { x: 100, y: 80, width: 120, height: 60 });
});

test('clipboard image conversion creates uniquely named files and rejects oversized items', () => {
  class FakeFile {
    constructor(parts, name, options) {
      this.name = name;
      this.type = options.type;
      this.size = parts[0].size;
      this.source = parts[0];
    }
  }
  const item = (type, size) => ({
    kind: 'file',
    type,
    getAsFile: () => ({ type, size }),
  });
  const result = ImageBoardCore.clipboardImageFiles([
    item('text/plain', 4),
    item('image/png', 100),
    item('image/jpeg', 200),
    item('image/webp', 501),
  ], {
    allowedTypes,
    maxBytes: 500,
    date: new Date('2026-12-02T14:35:22Z'),
    FileCtor: FakeFile,
  });

  assert.deepEqual(result.files.map(({ name, type, size }) => ({ name, type, size })), [
    { name: 'pasted-2026-12-02-143522.png', type: 'image/png', size: 100 },
    { name: 'pasted-2026-12-02-143522-1.jpg', type: 'image/jpeg', size: 200 },
  ]);
  assert.deepEqual(result.rejected.map(({ type, size }) => ({ type, size })), [
    { type: 'image/webp', size: 501 },
  ]);
});
