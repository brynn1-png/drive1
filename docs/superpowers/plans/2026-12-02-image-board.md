# Image Board Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a persistent Image Board page that owns all personal images, accepts clipboard paste, and presents the same collection as either a newest-first grid or a movable, resizable spatial board.

**Architecture:** Existing `files` rows and Supabase Storage objects remain the single source of truth for images. A new one-to-one `image_board_layouts` table stores only spatial geometry; a focused `ImageBoard` browser module renders both views, while pure geometry/clipboard helpers live in a small UMD module that Node can test without a browser.

**Tech Stack:** Vanilla HTML/CSS/JavaScript, Supabase Postgres/RLS/Storage, Node built-in test runner, Chrome DevTools Protocol smoke checks; no new dependency or build step.

**Spec:** `docs/superpowers/specs/2026-12-02-image-board-design.md`

## Global Constraints

- Existing image objects and `files` rows must not be copied, moved, or destructively migrated.
- `IMAGE_TYPES` and `MAX_FILE_SIZE_BYTES` remain the authoritative image-type and upload-size limits.
- Clipboard handling runs only while Image Board is active and never intercepts paste in an editable control.
- Board geometry is stored in Supabase and protected by Row Level Security; `localStorage` may store only the Grid/Board display preference.
- Resizing preserves aspect ratio and enforces a small usable minimum size.
- Shared images remain in the Share experience and do not enter the personal Board.
- No new frontend dependency or server component.
- Migration `011_image_board_layouts.sql` must remain safe to paste into Supabase SQL Editor manually.

## Review Focus

- Clipboard containing text plus an image: upload only allowed image items and leave text pasting untouched inside editable controls; covered by Task 3 tests.
- Existing images with missing or partial layout rows: generate stable non-overlapping geometry without overwriting saved rows; covered by Task 2 tests.
- Fast repeated drag/resize gestures followed by a failed save: persist once per completed interaction and restore the last saved geometry; covered by Task 5 tests.
- An image uploaded from All Files, including a shared image merged there: filter it from Files and make owned images visible in Image Board on navigation; covered by Task 4 smoke checks.
- Layout access from a different authenticated user: RLS must reject reading or writing another user's geometry; covered by Task 1 schema assertions and manual Supabase verification.

---

## File map

- Create `js/image-board-core.js`: pure filename, clipboard filtering, default-placement, move, and aspect-ratio resize helpers; UMD export for browser and Node tests.
- Create `js/image-board.js`: Image Board state, data loading, rendering, paste wiring, Grid/Board preference, canvas pan/zoom, drag/resize, and layout persistence.
- Create `supabase/migrations/011_image_board_layouts.sql`: table, constraints, indexes, and RLS policies.
- Create `tests/image-board-core.test.js`: pure helper coverage.
- Create `tests/image-board-schema.test.js`: migration/schema contract checks.
- Create `tests/image-board-smoke.html`: isolated DOM fixture with mocked DB, Storage, Upload, App, Toast, and Confirm globals.
- Create `tests/image-board-cdp.cjs`: desktop/mobile interaction smoke checks against the fixture.
- Modify `schema.sql`: mirror the new table, index, RLS enablement, and policies.
- Modify `js/db.js`: owned-image query and layout read/upsert methods.
- Modify `js/upload.js`: expose one queue entry point that accepts an explicit folder and refreshes the active image view without duplicating the upload pipeline.
- Modify `js/app.js`: route Image Board, filter images out of Files, and refresh the active view after uploads/deletes.
- Modify `js/gallery.js`: expose only the existing lightbox/download helpers Image Board needs; do not refactor unrelated rendering.
- Modify `index.html`: sidebar destination, Image Board markup, image-only picker, and script order.
- Modify `css/style.css`: responsive grid, board canvas, cards, handles, pan/zoom states, and mobile behavior.
- Modify `SYSTEM_OVERVIEW.md`: feature, module, table, and manual migration notes.

---

### Task 1: Secure layout persistence

**Files:**
- Create: `supabase/migrations/011_image_board_layouts.sql`
- Create: `tests/image-board-schema.test.js`
- Modify: `schema.sql`
- Modify: `js/db.js`

**Interfaces:**
- Consumes: `Auth.getUserId()`, global `supabaseClient`, existing `public.is_file_owner(uuid)` from migration 009.
- Produces: `DB.getImageFiles() -> Promise<Array<FileRow>>`, `DB.getImageBoardLayouts() -> Promise<Array<LayoutRow>>`, and `DB.upsertImageBoardLayouts(layouts: Array<{file_id,x,y,width,height}>) -> Promise<Array<LayoutRow>>`.

- [ ] **Step 1: Write the failing schema contract test**

In `tests/image-board-schema.test.js`, assert that both the migration and `schema.sql` define `image_board_layouts`, a primary-key `file_id` with `on delete cascade`, positive width/height checks, RLS enablement, and select/insert/update/delete policies scoped to `auth.uid()`; assert that insert/update policy text invokes `public.is_file_owner(file_id)`.

- [ ] **Step 2: Run the schema test and confirm it fails**

Run: `node --test tests/image-board-schema.test.js`

Expected: FAIL because migration 011 and the mirrored schema section do not exist.

- [ ] **Step 3: Add the migration and mirrored schema**

Create the exact `image_board_layouts` columns from the approved design. Use `public.is_file_owner(file_id)` in insert/update `with check` expressions in addition to `user_id = auth.uid()`. Make every statement safe for a one-time ordered migration and keep `schema.sql` semantically identical.

- [ ] **Step 4: Add the three DB methods**

Implement these signatures in the Files section of `js/db.js`:

```js
async getImageFiles()
async getImageBoardLayouts()
async upsertImageBoardLayouts(layouts)
```

`getImageFiles()` selects only the authenticated user's rows whose `file_type` is in `IMAGE_TYPES`, newest-first. `upsertImageBoardLayouts()` adds the current `user_id`, upserts on `file_id`, and returns the saved rows; an empty input returns `[]` without a request.

- [ ] **Step 5: Run the schema contract test**

Run: `node --test tests/image-board-schema.test.js`

Expected: PASS.

- [ ] **Step 6: Commit the persistence slice**

```bash
git add supabase/migrations/011_image_board_layouts.sql schema.sql js/db.js tests/image-board-schema.test.js
git commit -m "feat: add secure image board layouts"
```

---

### Task 2: Pure Image Board behavior

**Files:**
- Create: `js/image-board-core.js`
- Create: `tests/image-board-core.test.js`

**Interfaces:**
- Consumes: plain file/layout/clipboard-like objects; no DOM or Supabase globals.
- Produces: global/CommonJS `ImageBoardCore` with `isEditableTarget(target)`, `imageClipboardItems(items, allowedTypes)`, `pastedFilename(mimeType, date, ordinal)`, `placeMissingLayouts(files, savedLayouts, options)`, `moveGeometry(start, dx, dy)`, and `resizeGeometry(start, dx, dy, corner, minSize)`.

- [ ] **Step 1: Write failing tests for clipboard and filename behavior**

In `tests/image-board-core.test.js`, assert:

- contenteditable, `INPUT`, and `TEXTAREA` targets are editable;
- only allowed image clipboard items are returned when text and images coexist;
- `image/png` at `2026-12-02T14:35:22` produces `pasted-2026-12-02-143522.png`;
- ordinal `2` produces the deterministic suffix `-2` before the extension;
- JPEG, GIF, WebP, SVG, and BMP map to their expected extensions.

- [ ] **Step 2: Write failing tests for placement and geometry**

Assert that `placeMissingLayouts` preserves saved rows byte-for-byte, gives every missing file a unique non-overlapping default rectangle, and is deterministic for the same newest-first file order. Assert that movement adds deltas in canvas coordinates, and each corner resize preserves the starting aspect ratio while never going below the chosen `120` pixel minimum width.

- [ ] **Step 3: Run the core tests and confirm they fail**

Run: `node --test tests/image-board-core.test.js`

Expected: FAIL because `js/image-board-core.js` does not exist.

- [ ] **Step 4: Implement the UMD helper surface**

Implement only the signatures in the Interfaces block. Default placement uses a simple fixed-column cascade/grid in canvas coordinates; do not add collision solving for user-positioned cards. Resize calculations return `{x,y,width,height}` and use the opposite corner as the anchor.

- [ ] **Step 5: Run the core tests**

Run: `node --test tests/image-board-core.test.js`

Expected: PASS.

- [ ] **Step 6: Commit the pure behavior slice**

```bash
git add js/image-board-core.js tests/image-board-core.test.js
git commit -m "feat: add image board geometry helpers"
```

---

### Task 3: One upload path for picker and clipboard images

**Files:**
- Modify: `js/upload.js`
- Modify: `js/app.js`
- Modify: `tests/image-board-core.test.js`

**Interfaces:**
- Consumes: `ImageBoardCore.imageClipboardItems`, `ImageBoardCore.pastedFilename`, existing `Storage.uploadFile`, `DB.insertFile`, and App refresh functions.
- Produces: `Upload.enqueue(files: File[], options?: {folder?: string})`; `App.refreshActiveView() -> Promise<void>`.

- [ ] **Step 1: Add failing clipboard conversion tests**

Extend `tests/image-board-core.test.js` with clipboard-item stubs proving that one pasted image becomes one file descriptor with its original MIME type and generated name, several images receive unique ordinal names, disallowed types are ignored, and an image over `MAX_FILE_SIZE_BYTES` is rejected before queueing.

- [ ] **Step 2: Run the focused tests and confirm the new assertions fail**

Run: `node --test tests/image-board-core.test.js`

Expected: FAIL on the newly specified conversion/validation behavior.

- [ ] **Step 3: Expose the upload queue without duplicating it**

Change queue entries from bare files to `{file, folder}`. Implement `Upload.enqueue(files, {folder = App.state.currentFolder} = {})`, update existing file-input/drop callers to use it, and pass the queued folder into `_uploadOne(file, folder)`. Preserve sequential uploads, the 50 MB validation, progress, and existing error copy.

If Storage succeeds but `DB.insertFile` fails, delete the just-uploaded Storage object before surfacing the error so clipboard uploads cannot leave silent orphan objects. Preserve the original database error if cleanup also fails, and log the cleanup failure separately.

- [ ] **Step 4: Refresh the correct active view**

Implement `App.refreshActiveView()` so Files calls the existing `refresh()` and Image Board calls `ImageBoard.load()`. After an upload, call it instead of assuming the Files view is visible. When the inserted MIME type is in `IMAGE_TYPES`, success copy says the image was added to Image Board.

- [ ] **Step 5: Implement clipboard conversion helpers and run tests**

Add the minimal helper required by Step 1 to `ImageBoardCore`, then run:

`node --test tests/image-board-core.test.js`

Expected: PASS.

- [ ] **Step 6: Commit the shared upload slice**

```bash
git add js/upload.js js/app.js js/image-board-core.js tests/image-board-core.test.js
git commit -m "feat: accept clipboard images through upload queue"
```

---

### Task 4: Image Board navigation, grid, and paste UX

**Files:**
- Create: `js/image-board.js`
- Create: `tests/image-board-smoke.html`
- Create: `tests/image-board-cdp.cjs`
- Modify: `index.html`
- Modify: `css/style.css`
- Modify: `js/app.js`
- Modify: `js/gallery.js`

**Interfaces:**
- Consumes: `DB.getImageFiles()`, `Upload.enqueue(files, {folder: 'root'})`, `Storage.getPublicUrl(path)`, `Gallery.openImage(url, alt)`, `App.deleteFile(file)`, and `ImageBoardCore` helpers.
- Produces: global `ImageBoard` with `init()`, `load()`, `render()`, `setMode(mode)`, and `handlePaste(event)`; `Gallery.openImage(url, alt)` and `Gallery.downloadFile(storagePath, filename)` as public forms of the current private helpers.

- [ ] **Step 1: Create a failing browser smoke fixture**

Build `tests/image-board-smoke.html` with representative image and document rows plus mocked globals. In `tests/image-board-cdp.cjs`, assert at 1280px and 390px that:

- the Image Board nav item opens the correct view and closes the others;
- Grid is the first-use default and cards are newest-first;
- all owned image cards render while a document and shared image never do;
- All Files renders the document but no owned or shared image;
- the view toggle stores `image-board-view=board` and restores it after reload;
- paste on the active page calls `Upload.enqueue` with root-folder image files;
- paste in an editable control and non-image paste do not call it;
- Add Image has an `accept="image/*"` constraint;
- the empty state mentions both paste and Add Image.

- [ ] **Step 2: Run the smoke check and confirm it fails**

Run: `node tests/image-board-cdp.cjs 1280`

Expected: FAIL because the page/module does not exist.

- [ ] **Step 3: Add navigation and the Image Board shell**

Add the sidebar button, `#image-board-view`, Grid/Board toggle, paste guidance, image-only file input, loading/empty states, grid container, and board canvas to `index.html`. Load `image-board-core.js` before `image-board.js`, and both before `app.js`.

- [ ] **Step 4: Route and filter collections**

Add `image-board` to `App.state.currentView` documentation and `navigateToView`. Initialize `ImageBoard` once during app startup and load it on navigation. Filter every `IMAGE_TYPES` row from the Files result after shared-file merging, without removing shared images from the Share experience.

- [ ] **Step 5: Implement Grid and paste behavior**

Implement the ImageBoard public interface. Render owned images newest-first, reuse public lightbox/download/delete actions, wire Add Image to `Upload.enqueue(..., {folder: 'root'})`, and install one paste listener that exits unless Image Board is active and the event target is not editable.

- [ ] **Step 6: Add responsive/themed styling**

Use existing color variables and control patterns. Grid cards must remain usable at 390px; the top controls may wrap but must not overflow. Hide the global FAB/FAB menu while Image Board is active because the page has its own Add Image action.

- [ ] **Step 7: Run desktop and mobile smoke checks**

Run:

```bash
node tests/image-board-cdp.cjs 1280
node tests/image-board-cdp.cjs 390
node --test tests/*.test.js
```

Expected: all PASS.

- [ ] **Step 8: Commit the browsable Image Board slice**

```bash
git add index.html css/style.css js/app.js js/gallery.js js/image-board.js tests/image-board-smoke.html tests/image-board-cdp.cjs
git commit -m "feat: add image board grid and paste flow"
```

---

### Task 5: Movable, resizable, persistent Board canvas

**Files:**
- Modify: `js/image-board.js`
- Modify: `css/style.css`
- Modify: `tests/image-board-smoke.html`
- Modify: `tests/image-board-cdp.cjs`
- Modify: `tests/image-board-core.test.js`

**Interfaces:**
- Consumes: `DB.getImageBoardLayouts()`, `DB.upsertImageBoardLayouts(layouts)`, `ImageBoardCore.placeMissingLayouts`, `moveGeometry`, and `resizeGeometry`.
- Produces: Board cards with stored `{file_id,x,y,width,height}`, pointer/keyboard move-resize behavior, session-local pan/zoom and z-order, and interaction-end persistence with rollback.

- [ ] **Step 1: Extend the smoke test with failing Board assertions**

Assert that entering Board:

- preserves existing saved geometry and batch-upserts only missing layouts;
- pointer drag changes `x/y` and calls one layout upsert on pointer-up, not on pointer-move;
- corner resize changes dimensions with the same aspect ratio and respects 120px minimum width;
- arrow keys move a focused card and Shift+arrow resizes it;
- a rejected upsert restores prior geometry and emits an error toast;
- a rejected layout load leaves Grid usable and shows an error only when Board is selected;
- background drag pans without moving cards;
- zoom controls change presentation scale but saved geometry remains unscaled.

- [ ] **Step 2: Run the Board smoke check and confirm it fails**

Run: `node tests/image-board-cdp.cjs 1280`

Expected: FAIL on the new Board assertions.

- [ ] **Step 3: Load and initialize geometry**

On first Board render, combine image rows with saved layouts via `placeMissingLayouts`. Batch-upsert only generated rows, keep the last persisted geometry map separate from live geometry, and render cards in canvas coordinates.

- [ ] **Step 4: Implement drag, resize, and keyboard fallback**

Use Pointer Events with pointer capture. Card-body drag uses `moveGeometry`; four visible corner handles use `resizeGeometry`; pointer movement updates only local DOM/state. Arrow keys move by 10 canvas pixels and Shift+arrow resizes by 10 pixels through the same helpers.

- [ ] **Step 5: Persist at interaction boundaries with rollback**

On pointer-up, call `DB.upsertImageBoardLayouts` once for changed cards. Debounce consecutive keyboard adjustments for 150ms and then make one upsert. Replace the persisted snapshot on success; restore it and re-render on failure before showing a toast.

- [ ] **Step 6: Implement session-local canvas navigation**

Background pointer dragging adjusts pan; zoom-out/reset/zoom-in controls clamp presentation zoom to a documented `0.5`–`2` range. Apply scale only in rendering/input coordinate conversion, never in stored geometry. Bring the interacted card to the front in memory without persisting z-order.

- [ ] **Step 7: Run helper, desktop, and mobile checks**

Run:

```bash
node --test tests/image-board-core.test.js
node tests/image-board-cdp.cjs 1280
node tests/image-board-cdp.cjs 390
```

Expected: all PASS.

- [ ] **Step 8: Commit the spatial Board slice**

```bash
git add js/image-board.js css/style.css tests/image-board-smoke.html tests/image-board-cdp.cjs tests/image-board-core.test.js
git commit -m "feat: persist movable image board layout"
```

---

### Task 6: Documentation and end-to-end verification

**Files:**
- Modify: `SYSTEM_OVERVIEW.md`
- Modify: `docs/superpowers/specs/2026-12-02-image-board-design.md` only if implementation exposes an approved-design mismatch.

**Interfaces:**
- Consumes: the completed feature and migration 011.
- Produces: current system documentation and a verified handoff.

- [ ] **Step 1: Update the system overview**

Document `js/image-board-core.js`, `js/image-board.js`, `image_board_layouts`, Image Board ownership of image browsing, clipboard limitations, and the requirement to run migration 011 manually.

- [ ] **Step 2: Run all automated checks**

Run:

```bash
node --test tests/*.test.js
node tests/image-board-cdp.cjs 1280
node tests/image-board-cdp.cjs 390
```

Expected: all PASS with no uncaught browser exceptions.

- [ ] **Step 3: Perform a connected Supabase smoke check**

After migration 011 is applied in the target Supabase project, verify with two accounts that each user sees only their own layouts. With the primary account, verify an existing image, a pasted PNG, drag, resize, reload, view switch, download, and confirmed delete. Confirm a non-image file remains in All Files.

- [ ] **Step 4: Inspect responsive visuals**

Capture or inspect Image Board at 1440x1000 and 390x844 in both Grid and Board modes. Confirm no toolbar overflow, resize handles remain reachable, and all configured palettes/themes retain readable contrast.

- [ ] **Step 5: Commit the documentation and verification state**

```bash
git add SYSTEM_OVERVIEW.md
git commit -m "docs: document image board setup"
```

