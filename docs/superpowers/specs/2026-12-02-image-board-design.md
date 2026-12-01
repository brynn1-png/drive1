# Image Board Design

Date: 2026-12-02
Status: Approved

## Intent

Add a persistent personal Image Board to MyDrive so the user can copy an image from another source, paste it into the app, and trust that it will remain available. The page combines a chronological image grid with a freeform spatial board. Both views represent the same image collection.

The Image Board becomes the only browsing home for images. The existing Files page remains the home for documents and other non-image files.

## Goals

- Add an **Image Board** destination to the existing sidebar.
- Automatically show every existing image in the new page without copying or moving its stored object.
- Save images pasted from the clipboard while the Image Board page is focused.
- Allow image uploads from the Image Board in addition to paste.
- Provide a Grid/Board toggle over one shared image collection.
- Show images newest-first in Grid view.
- Let the user move and resize image cards in Board view.
- Persist Board positions and dimensions across sessions and devices.
- Remove images from the regular Files interface without deleting or duplicating them.
- Preserve the app's current authentication, storage, visual themes, and responsive behavior.

## Non-goals

- Multiple or named boards.
- Tags, captions, notes, links, task columns, or collaboration.
- Image editing, cropping, rotation, annotation, or format conversion.
- Clipboard history or silent clipboard monitoring. Browsers only expose pasted content during an explicit paste action while the page is focused.
- Migrating image objects to a different bucket or storage path.
- Changing file sharing behavior.

## Anti-goals

- Do not duplicate existing images to populate the board.
- Do not risk deleting existing images during rollout.
- Do not create a second, independent image record that can fall out of sync with `files`.
- Do not add a drag/resize dependency for behavior that Pointer Events and CSS can provide directly.
- Do not make image layout depend on browser-local storage; it must follow the authenticated user across devices.

## Existing constraints

- MyDrive is a vanilla HTML/CSS/JavaScript single-page app with no build step.
- The browser talks directly to Supabase. Authorization must be enforced with Row Level Security, not only in JavaScript.
- Image objects already live in the public Supabase Storage `drive` bucket and their metadata already lives in `public.files`.
- Current image MIME types are defined by `IMAGE_TYPES` in `js/config.js`.
- SQL migrations are applied manually in the Supabase SQL Editor.
- The existing upload flow is Storage -> `files` row -> application refresh.
- The existing delete flow removes both the Storage object and `files` row. Board layout data must not outlive the file.

## Approaches considered

### 1. Reuse `files` and store Board layout separately — selected

Keep every image in the existing `files` table and Storage location. Add a small one-to-one layout table keyed by `file_id`. Filter image MIME types out of the Files page and display them in Image Board instead.

This avoids image migration and duplication, keeps generic file data generic, and isolates the optional spatial layout state.

### 2. Add Board coordinates to `files`

This saves a join but adds nullable image-only fields to every document and other file record. It couples the general file model to a single presentation mode.

### 3. Create a separate image asset system

This creates a clean image-only domain but requires migrating or duplicating current file rows and introduces avoidable data-loss and synchronization risks.

## User experience

### Navigation

- Add an **Image Board** sidebar item next to All Files.
- Add an `image-board` application view using the same view-routing pattern as Notes, Tasks, Share, and Settings.
- Keep All Files as the default entry view unless the user explicitly navigates to Image Board.

### Collection ownership

- An image is any `files` row whose `file_type` is included in `IMAGE_TYPES`.
- Image Board queries images across all folders. Existing folder values and storage paths remain unchanged but are not shown as Board organization.
- All Files filters those MIME types out at render/query time.
- If an image is uploaded through the general Files uploader, the upload succeeds normally, disappears from All Files on refresh, and is available in Image Board. The success message should say it was added to Image Board.
- Shared images continue to appear through the existing Share experience; they do not enter the owner's personal Board layout in this first version.

### Pasting

- Listen for `paste` only while `image-board` is the active app view.
- Ignore paste events originating inside editable controls so normal text pasting is never intercepted.
- Read all clipboard items with an allowed image MIME type. If none exist, do nothing.
- Convert each clipboard image blob to a `File` and send it through the existing upload pipeline.
- Generate a readable unique filename such as `pasted-2026-12-02-143522.png`, with a numeric suffix if several images arrive in the same second.
- Store pasted images in the existing `root` folder and current Storage bucket.
- Show the existing progress UI and success/error toasts.
- A failed Storage upload must not create a `files` row. A failed metadata insert must use the upload pipeline's existing cleanup/error behavior or be explicitly cleaned up so orphaned objects are not silently created.

### Grid view

- Grid is the default Image Board mode on first use.
- Show all personal images newest-first using responsive thumbnail cards.
- Reuse the existing image preview/lightbox, download, and confirmed-delete behavior where practical.
- Deleting an image deletes the underlying file everywhere. The confirmation copy must make that clear.
- The empty state explains both ways to begin: paste an image or use Add Image.
- The Add Image picker accepts image MIME types only.

### Board view

- The Grid/Board toggle changes presentation only; it never creates a copy.
- Board uses one large pannable canvas with a subtle dot grid.
- Images can be dragged by their card body.
- Images can be resized from visible corner handles.
- Resizing preserves the image's aspect ratio by default so images are not distorted. This is a builder call because the user asked for resizing but did not ask for stretching.
- Apply a small minimum card size so controls remain usable; do not impose an arbitrary maximum smaller than the canvas.
- Newly added or legacy images without layout rows receive non-overlapping default positions, then their initial geometry is persisted in a batch when Board view loads.
- Save position and size when a drag or resize interaction ends. Avoid a database write on every pointer movement.
- If saving fails, restore the last persisted geometry and show an error toast; do not imply that an unsaved layout is permanent.
- Provide simple zoom out, reset, and zoom in controls matching the approved mockup. Background dragging pans the canvas. Zoom is presentation state and may remain local to the current session; card geometry is stored in unscaled canvas coordinates.
- Pointer interactions must work with mouse, pen, and touch. A focused card also supports arrow-key movement; Shift+arrow resizes it, providing a keyboard fallback.
- When cards overlap, the interacted card comes visually to the front for the current session. Persistent manual z-order is not part of the first version.

### View preference

- Remember the last-used Grid/Board mode in `localStorage` as a display preference.
- Image data and Board geometry remain in Supabase; losing local storage must not lose images or their layout.

## Data design

Add migration `011_image_board_layouts.sql` and mirror it in `schema.sql`:

```sql
create table if not exists image_board_layouts (
  file_id uuid primary key references files(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  x double precision not null,
  y double precision not null,
  width double precision not null,
  height double precision not null,
  updated_at timestamptz not null default now(),
  check (width > 0),
  check (height > 0)
);

create index if not exists idx_image_board_layouts_user_id
  on image_board_layouts(user_id);

alter table image_board_layouts enable row level security;
```

RLS policies allow authenticated users to select, insert, update, and delete only rows where `auth.uid() = user_id`. Insert/update validation must additionally ensure the referenced file belongs to that user, using a security-definer ownership helper or an equivalent non-recursive policy pattern. The client must always include the authenticated `user_id` when upserting layouts.

Deletion needs no separate client cleanup because `file_id ... on delete cascade` removes its layout row when the `files` row is deleted.

## Code boundaries

- `index.html`: sidebar item, Image Board view shell, toggle, paste guidance, Add Image control, canvas, empty/loading states, and script include.
- `css/style.css`: responsive grid, canvas, cards, handles, drag/resize states, and theme-compatible controls.
- `js/app.js`: route registration, active-view toggling, and filtering images out of All Files.
- `js/image-board.js`: page state, image loading/rendering, paste handling, grid/board switching, default layout, pan/zoom, drag/resize, debounced or interaction-end persistence, and reuse of image actions.
- `js/upload.js`: expose or minimally extend the existing queue so the Image Board can submit clipboard-created `File` objects and refresh the correct active view. Keep one upload pipeline.
- `js/db.js`: image query plus layout read/upsert methods.
- `js/gallery.js`: reuse preview/action helpers where safe, or move only the minimal shared helpers needed by both views. Do not broadly refactor the gallery.
- `schema.sql` and `supabase/migrations/011_image_board_layouts.sql`: schema and RLS.
- `SYSTEM_OVERVIEW.md`: document the new feature and migration requirement.

## Error and data-safety behavior

- Validate pasted and picked items against `IMAGE_TYPES` and the existing 50 MB limit before uploading.
- Do not intercept non-image clipboard content.
- Upload failures retain the current collection and show a plain-language error.
- Layout load failure leaves Grid usable and shows an error when Board is selected.
- Confirm permanent deletion and state that the image is removed from both Grid and Board.
- Existing images require no destructive migration; enabling the feature is additive until the Files filter is applied.

## Verification

- Existing images across multiple folders appear in Image Board and no longer appear in All Files.
- Documents and other non-image files continue to appear and behave normally in All Files.
- Pasting PNG, JPEG, GIF, WebP, SVG, and BMP images while Image Board is active uploads them; non-image paste is ignored.
- Paste inside an editable control is not intercepted.
- Add Image rejects non-images and respects the 50 MB limit.
- Grid ordering is newest-first.
- Grid/Board toggling never duplicates records.
- Dragged and resized geometry survives reload and sign-in on another device.
- Failed layout saves do not pretend to persist.
- Deleting an image removes its Storage object, `files` row, and cascading layout row.
- Two authenticated users cannot read or modify each other's Board layouts.
- Mouse, touch, and keyboard interactions cover move/resize basics.
- Desktop and mobile layouts remain usable in all supported themes/palettes.

## Builder calls recorded for review

- Preserve aspect ratio during corner resizing.
- Keep Grid as the first-use default and store only the view preference locally.
- Keep zoom level and temporary front-to-back order session-local.
- Exclude shared images from the personal Board in this first version.
- Use no new frontend dependency.

