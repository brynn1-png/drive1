/**
 * Image Board grid, clipboard paste, and view coordination.
 * Spatial board interactions are kept in this module so both views share one
 * image collection and one persistence boundary.
 */
const ImageBoard = {
  files: [],
  mode: 'grid',
  layouts: new Map(),
  persistedLayouts: new Map(),
  pan: { x: 0, y: 0 },
  zoom: 1,
  _initialized: false,
  _boardLoaded: false,
  _boardPromise: null,
  _zIndex: 1,
  _keyboardTimers: new Map(),
  _saveChains: new Map(),
  _saveVersions: new Map(),
  _contextFile: null,

  init() {
    if (this._initialized) return;
    this._initialized = true;
    this.mode = localStorage.getItem('image-board-view') === 'board' ? 'board' : 'grid';

    document.getElementById('image-board-grid-btn').addEventListener('click', () => this.setMode('grid'));
    document.getElementById('image-board-canvas-btn').addEventListener('click', () => this.setMode('board'));
    document.getElementById('image-board-zoom-out')?.addEventListener('click', () => this.setZoom(this.zoom - 0.25));
    document.getElementById('image-board-zoom-reset')?.addEventListener('click', () => this.setZoom(1));
    document.getElementById('image-board-zoom-in')?.addEventListener('click', () => this.setZoom(this.zoom + 0.25));
    document.getElementById('image-board-canvas-viewport')?.addEventListener('pointerdown', (event) => this._startPan(event));
    document.getElementById('image-board-context-download')?.addEventListener('click', () => {
      if (this._contextFile) Gallery.downloadFile(this._contextFile.storage_path, this._contextFile.filename);
      this._hideContextMenu();
    });
    document.addEventListener('pointerdown', (event) => {
      if (!event.target.closest('#image-board-context-menu')) this._hideContextMenu();
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') this._hideContextMenu();
    });

    const input = document.getElementById('image-board-input');
    input.addEventListener('change', () => {
      const files = Array.from(input.files || []).filter((file) => IMAGE_TYPES.includes(file.type));
      if (files.length) Upload.enqueue(files, { folder: 'root' });
      input.value = '';
    });
    const label = document.getElementById('image-board-add-label');
    if (label) {
      label.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          input.click();
        }
      });
    }

    document.addEventListener('paste', (event) => this.handlePaste(event));
    this.setMode(this.mode);
  },

  async load() {
    const loading = document.getElementById('image-board-loading');
    loading.classList.remove('hidden');
    try {
      this.files = await DB.getImageFiles();
      this.files.sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      this._boardLoaded = false;
      this.render();
      if (this.mode === 'board') await this._ensureBoard();
    } catch (error) {
      console.error(error);
      Toast.show('Could not load Image Board. Check your connection and try again.', 'error');
    } finally {
      loading.classList.add('hidden');
    }
  },

  render() {
    const grid = document.getElementById('image-board-grid');
    const empty = document.getElementById('image-board-empty');
    const count = document.getElementById('image-board-count');
    grid.innerHTML = '';
    count.textContent = `${this.files.length} ${this.files.length === 1 ? 'image' : 'images'}`;
    empty.classList.toggle('hidden', this.files.length !== 0);

    for (const file of this.files) {
      const card = document.createElement('article');
      card.className = 'image-board-card';
      card.dataset.fileId = file.id;
      card.setAttribute('role', 'listitem');

      const preview = document.createElement('button');
      preview.type = 'button';
      preview.className = 'image-board-preview';
      preview.setAttribute('aria-label', `Preview image: ${file.filename}`);
      const image = document.createElement('img');
      image.src = Storage.getPublicUrl(file.storage_path);
      image.alt = file.filename;
      image.loading = 'lazy';
      preview.appendChild(image);
      preview.addEventListener('click', () => Gallery.openImage(image.src, file.filename));

      const info = document.createElement('div');
      info.className = 'image-board-card-info';
      const name = document.createElement('span');
      name.className = 'image-board-card-name';
      name.title = file.filename;
      name.textContent = file.filename;
      const date = document.createElement('time');
      date.dateTime = file.created_at;
      date.textContent = new Date(file.created_at).toLocaleDateString();
      info.append(name, date);

      const actions = document.createElement('div');
      actions.className = 'image-board-card-actions';
      const download = document.createElement('button');
      download.type = 'button';
      download.className = 'action-btn';
      download.textContent = '↓';
      download.title = 'Download';
      download.setAttribute('aria-label', `Download ${file.filename}`);
      download.addEventListener('click', () => Gallery.downloadFile(file.storage_path, file.filename));
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'action-btn danger';
      remove.textContent = '×';
      remove.title = 'Delete';
      remove.setAttribute('aria-label', `Delete ${file.filename}`);
      remove.addEventListener('click', () => App.deleteFile(file));
      actions.append(download, remove);

      card.append(preview, info, actions);
      grid.appendChild(card);
    }
    if (this._boardLoaded) this._renderBoard();
  },

  setMode(mode) {
    this.mode = mode === 'board' ? 'board' : 'grid';
    localStorage.setItem('image-board-view', this.mode);
    const isGrid = this.mode === 'grid';
    const gridButton = document.getElementById('image-board-grid-btn');
    const boardButton = document.getElementById('image-board-canvas-btn');
    gridButton.classList.toggle('active', isGrid);
    boardButton.classList.toggle('active', !isGrid);
    gridButton.setAttribute('aria-pressed', String(isGrid));
    boardButton.setAttribute('aria-pressed', String(!isGrid));
    document.getElementById('image-board-grid').classList.toggle('hidden', !isGrid);
    const viewport = document.getElementById('image-board-canvas-viewport');
    (viewport || document.getElementById('image-board-canvas')).classList.toggle('hidden', isGrid);
    if (!isGrid && this.files.length) void this._ensureBoard();
  },

  async _ensureBoard() {
    if (this._boardLoaded) {
      this._renderBoard();
      return true;
    }
    if (this._boardPromise) return this._boardPromise;
    this._boardPromise = this._loadBoard();
    try {
      return await this._boardPromise;
    } finally {
      this._boardPromise = null;
    }
  },

  async _loadBoard() {
    try {
      const saved = await DB.getImageBoardLayouts();
      const savedIds = new Set(saved.map((layout) => layout.file_id));
      const placementFiles = await Promise.all(this.files.map(async (file) => {
        if (savedIds.has(file.id)) return file;
        const size = await this._loadCardSize(file);
        return { ...file, board_width: size.width, board_height: size.height };
      }));
      const placed = ImageBoardCore.placeMissingLayouts(placementFiles, saved, {
        columns: 5,
        startX: 48,
        startY: 48,
        width: 240,
        height: 208,
        gapX: 32,
        gapY: 32,
      });
      this.layouts = new Map(placed.layouts.map((layout) => [layout.file_id, this._geometry(layout)]));
      if (placed.missing.length) await DB.upsertImageBoardLayouts(placed.missing);
      this.persistedLayouts = new Map([...this.layouts].map(([id, layout]) => [id, { ...layout }]));
      this._boardLoaded = true;
      this._renderBoard();
      return true;
    } catch (error) {
      console.error(error);
      this._boardLoaded = false;
      this.mode = 'grid';
      localStorage.setItem('image-board-view', 'grid');
      this._syncModeControls();
      Toast.show('Could not load Board layout. Grid view is still available.', 'error');
      return false;
    }
  },

  _geometry(layout) {
    return {
      file_id: layout.file_id,
      x: Number(layout.x),
      y: Number(layout.y),
      width: Number(layout.width),
      height: Number(layout.height),
    };
  },

  _loadCardSize(file) {
    return new Promise((resolve) => {
      const fallback = () => resolve(ImageBoardCore.cardSizeForImage(4, 3));
      const image = new Image();
      const timeout = setTimeout(fallback, 1500);
      image.onload = () => {
        clearTimeout(timeout);
        resolve(ImageBoardCore.cardSizeForImage(image.naturalWidth, image.naturalHeight));
      };
      image.onerror = () => {
        clearTimeout(timeout);
        fallback();
      };
      image.src = Storage.getPublicUrl(file.storage_path);
    });
  },

  _syncModeControls() {
    const isGrid = this.mode === 'grid';
    const gridButton = document.getElementById('image-board-grid-btn');
    const boardButton = document.getElementById('image-board-canvas-btn');
    gridButton.classList.toggle('active', isGrid);
    boardButton.classList.toggle('active', !isGrid);
    gridButton.setAttribute('aria-pressed', String(isGrid));
    boardButton.setAttribute('aria-pressed', String(!isGrid));
    document.getElementById('image-board-grid').classList.toggle('hidden', !isGrid);
    const viewport = document.getElementById('image-board-canvas-viewport');
    (viewport || document.getElementById('image-board-canvas')).classList.toggle('hidden', isGrid);
  },

  _renderBoard() {
    const canvas = document.getElementById('image-board-canvas');
    canvas.innerHTML = '';
    for (const file of this.files) {
      const layout = this.layouts.get(file.id);
      if (!layout) continue;
      const card = document.createElement('div');
      card.className = 'image-board-canvas-card';
      card.dataset.fileId = file.id;
      card.tabIndex = 0;
      card.setAttribute('aria-label', `${file.filename}. Use arrow keys to move; Shift plus arrow keys to resize.`);
      this._applyCardGeometry(card, layout);

      const image = document.createElement('img');
      image.src = Storage.getPublicUrl(file.storage_path);
      image.alt = file.filename;
      image.draggable = false;
      const caption = document.createElement('span');
      caption.textContent = file.filename;
      const download = document.createElement('button');
      download.type = 'button';
      download.className = 'image-board-canvas-download';
      download.title = 'Download';
      download.setAttribute('aria-label', `Download ${file.filename}`);
      download.textContent = '↓';
      download.addEventListener('pointerdown', (event) => event.stopPropagation());
      download.addEventListener('click', (event) => {
        event.stopPropagation();
        Gallery.downloadFile(file.storage_path, file.filename);
      });
      card.append(image, caption, download);
      for (const corner of ['nw', 'ne', 'sw', 'se']) {
        const handle = document.createElement('span');
        handle.className = `image-board-resize-handle handle-${corner}`;
        handle.dataset.corner = corner;
        handle.setAttribute('aria-hidden', 'true');
        card.appendChild(handle);
      }
      card.addEventListener('pointerdown', (event) => this._startCardInteraction(event, file.id));
      card.addEventListener('contextmenu', (event) => event.preventDefault());
      card.addEventListener('keydown', (event) => this._handleCardKeydown(event, file.id));
      card.addEventListener('focus', () => this._bringToFront(card));
      canvas.appendChild(card);
    }
    this._applyCanvasTransform();
  },

  _applyCardGeometry(card, layout) {
    card.style.left = `${layout.x}px`;
    card.style.top = `${layout.y}px`;
    card.style.width = `${layout.width}px`;
    card.style.height = `${layout.height}px`;
  },

  _startCardInteraction(event, fileId) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const card = event.currentTarget;
    const corner = event.target.closest('[data-corner]')?.dataset.corner || null;
    const start = { ...this.layouts.get(fileId) };
    const startX = event.clientX;
    const startY = event.clientY;
    const isTouch = event.pointerType === 'touch';
    let moved = false;
    let longPressed = false;
    let longPressTimer = null;
    this._bringToFront(card);
    card.focus({ preventScroll: true });

    if (isTouch && !corner) {
      longPressTimer = setTimeout(() => {
        longPressed = true;
        const file = this.files.find((item) => item.id === fileId);
        if (file) this._showContextMenu(file, startX, startY);
      }, 450);
    }

    const move = (moveEvent) => {
      const screenDx = moveEvent.clientX - startX;
      const screenDy = moveEvent.clientY - startY;
      if (!moved && Math.hypot(screenDx, screenDy) < (isTouch ? 8 : 1)) return;
      moved = true;
      clearTimeout(longPressTimer);
      if (longPressed) return;
      const dx = (moveEvent.clientX - startX) / this.zoom;
      const dy = (moveEvent.clientY - startY) / this.zoom;
      const changed = corner
        ? ImageBoardCore.resizeGeometry(start, dx, dy, corner, 120, 28)
        : ImageBoardCore.moveGeometry(start, dx, dy);
      const layout = { file_id: fileId, ...changed };
      this.layouts.set(fileId, layout);
      this._applyCardGeometry(card, layout);
    };
    const end = () => {
      clearTimeout(longPressTimer);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (moved && !longPressed) void this._persistLayouts([fileId]);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end, { once: true });
    window.addEventListener('pointercancel', end, { once: true });
  },

  _showContextMenu(file, clientX, clientY) {
    const menu = document.getElementById('image-board-context-menu');
    if (!menu) return;
    this._contextFile = file;
    menu.classList.remove('hidden');
    const left = Math.max(8, Math.min(clientX, window.innerWidth - 170));
    const top = Math.max(8, Math.min(clientY, window.innerHeight - 60));
    menu.style.left = `${left}px`;
    menu.style.top = `${top}px`;
    document.getElementById('image-board-context-download')?.focus({ preventScroll: true });
  },

  _hideContextMenu() {
    const menu = document.getElementById('image-board-context-menu');
    if (!menu || menu.classList.contains('hidden')) return;
    menu.classList.add('hidden');
    this._contextFile = null;
  },

  _handleCardKeydown(event, fileId) {
    const deltas = {
      ArrowLeft: [-10, 0],
      ArrowRight: [10, 0],
      ArrowUp: [0, -10],
      ArrowDown: [0, 10],
    };
    if (!deltas[event.key]) return;
    event.preventDefault();
    const [dx, dy] = deltas[event.key];
    const start = this.layouts.get(fileId);
    const changed = event.shiftKey
      ? ImageBoardCore.resizeGeometry(start, dx, dy, 'se', 120, 28)
      : ImageBoardCore.moveGeometry(start, dx, dy);
    const layout = { file_id: fileId, ...changed };
    this.layouts.set(fileId, layout);
    const card = document.querySelector(`.image-board-canvas-card[data-file-id="${CSS.escape(fileId)}"]`);
    if (card) {
      this._applyCardGeometry(card, layout);
      this._bringToFront(card);
    }
    clearTimeout(this._keyboardTimers.get(fileId));
    this._keyboardTimers.set(fileId, setTimeout(() => {
      this._keyboardTimers.delete(fileId);
      void this._persistLayouts([fileId]);
    }, 150));
  },

  async _persistLayouts(fileIds) {
    await Promise.all(fileIds.map((fileId) => this._queueLayoutSave(fileId)));
  },

  _queueLayoutSave(fileId) {
    const layout = this.layouts.get(fileId);
    if (!layout) return Promise.resolve();
    const row = { ...layout };
    const version = (this._saveVersions.get(fileId) || 0) + 1;
    this._saveVersions.set(fileId, version);

    const run = async () => {
      try {
        await DB.upsertImageBoardLayouts([row]);
        this.persistedLayouts.set(fileId, { ...row });
      } catch (error) {
        console.error(error);
        if (this._saveVersions.get(fileId) === version) {
          const persisted = this.persistedLayouts.get(fileId);
          if (persisted) this.layouts.set(fileId, { ...persisted });
          this._renderBoard();
          Toast.show('Could not save Board layout. Your last saved arrangement was restored.', 'error');
        }
      }
    };

    const previous = this._saveChains.get(fileId);
    const task = previous ? previous.then(run, run) : run();
    this._saveChains.set(fileId, task);
    void task.finally(() => {
      if (this._saveChains.get(fileId) === task) this._saveChains.delete(fileId);
    });
    return task;
  },

  _bringToFront(card) {
    card.style.zIndex = String(++this._zIndex);
  },

  _startPan(event) {
    if (event.button !== 0 || event.target.closest('.image-board-canvas-card')) return;
    event.preventDefault();
    const startX = event.clientX;
    const startY = event.clientY;
    const startPan = { ...this.pan };
    const move = (moveEvent) => {
      this.pan = {
        x: startPan.x + moveEvent.clientX - startX,
        y: startPan.y + moveEvent.clientY - startY,
      };
      this._applyCanvasTransform();
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end, { once: true });
    window.addEventListener('pointercancel', end, { once: true });
  },

  setZoom(value) {
    this.zoom = Math.max(0.5, Math.min(2, value));
    this._applyCanvasTransform();
  },

  _applyCanvasTransform() {
    const canvas = document.getElementById('image-board-canvas');
    canvas.style.transform = `translate(${this.pan.x}px, ${this.pan.y}px) scale(${this.zoom})`;
    const reset = document.getElementById('image-board-zoom-reset');
    if (reset) reset.textContent = `${Math.round(this.zoom * 100)}%`;
  },

  handlePaste(event) {
    if (App.state.currentView !== 'image-board' || ImageBoardCore.isEditableTarget(event.target)) return;
    const result = ImageBoardCore.clipboardImageFiles(event.clipboardData?.items || [], {
      allowedTypes: IMAGE_TYPES,
      maxBytes: MAX_FILE_SIZE_BYTES,
      date: new Date(),
    });
    if (!result.files.length && !result.rejected.length) return;
    event.preventDefault();
    if (result.rejected.length) Toast.show('One or more pasted images exceed the 50 MB limit.', 'error');
    if (result.files.length) Upload.enqueue(result.files, { folder: 'root' });
  },
};
