/**
 * js/upload.js
 * -------------
 * Handles file input clicks, drag-and-drop, progress UI, and
 * the full upload pipeline: Storage → DB → refresh.
 */

const Upload = {
  /** Queue of files waiting to be uploaded (used for sequential upload) */
  _queue: [],
  _isUploading: false,
  /** Batch counters, for the "X of Y files" progress indicator */
  _batchTotal: 0,
  _batchDone: 0,

  /* ------------------------------------------------------------------ */
  /*  Initialization                                                      */
  /* ------------------------------------------------------------------ */

  init() {
    // File input (button click)
    const fileInput = document.getElementById('file-input');
    for (const uploadLabel of [document.getElementById('upload-label'), document.getElementById('files-empty-upload')]) {
      uploadLabel.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          fileInput.click();
        }
      });
    }
    fileInput.addEventListener('change', (e) => {
      if (e.target.files.length > 0) {
        this.enqueue(Array.from(e.target.files));
        fileInput.value = ''; // reset so same file can be re-uploaded
      }
    });

    // Drag & drop — overlay the entire main area
    const main = document.querySelector('.main-content');
    const overlay = document.getElementById('drop-zone-overlay');

    let dragCounter = 0;

    main.addEventListener('dragenter', (e) => {
      e.preventDefault();
      dragCounter++;
      overlay.classList.remove('hidden');
    });

    main.addEventListener('dragleave', () => {
      dragCounter--;
      if (dragCounter <= 0) {
        dragCounter = 0;
        overlay.classList.add('hidden');
      }
    });

    main.addEventListener('dragover', (e) => { e.preventDefault(); });

    main.addEventListener('drop', (e) => {
      e.preventDefault();
      dragCounter = 0;
      overlay.classList.add('hidden');

      const files = Array.from(e.dataTransfer.files);
      if (files.length > 0) this.enqueue(files);
    });
  },

  /* ------------------------------------------------------------------ */
  /*  Queue management                                                    */
  /* ------------------------------------------------------------------ */

  enqueue(files, { folder = App.state.currentFolder } = {}) {
    this._queue.push(...files.map((file) => ({ file, folder })));
    this._batchTotal += files.length;
    if (!this._isUploading) this._processQueue();
  },

  async _processQueue() {
    if (this._queue.length === 0) {
      this._isUploading = false;
      this._batchTotal = 0;
      this._batchDone = 0;
      this._hideProgress();
      return;
    }

    this._isUploading = true;
    const { file, folder } = this._queue.shift();
    await this._uploadOne(file, folder);
    this._batchDone++;
    this._processQueue(); // process next
  },

  /* ------------------------------------------------------------------ */
  /*  Single file upload                                                  */
  /* ------------------------------------------------------------------ */

  async _uploadOne(file, folder) {
    // Validate size
    if (file.size > MAX_FILE_SIZE_BYTES) {
      Toast.show(`"${file.name}" exceeds the 50 MB limit.`, 'error');
      return;
    }

    const storagePath = Storage.buildStoragePath(folder, file.name);
    let stored = false;
    let recorded = false;

    // Show progress overlay
    this._showProgress(file.name, 0);

    try {
      // 1. Upload to Supabase Storage
      await Storage.uploadFile(storagePath, file, (percent) => {
        this._showProgress(file.name, percent);
      });
      stored = true;

      // 2. Save metadata to database
      await DB.insertFile({
        filename:     file.name,
        storage_path: storagePath,
        size:         file.size,
        file_type:    file.type || 'application/octet-stream',
        folder:       folder,
      });
      recorded = true;

      const destination = IMAGE_TYPES.includes(file.type) ? ' and added to Image Board' : '';
      Toast.show(`"${file.name}" uploaded successfully${destination}.`, 'success');

      // 3. Refresh the file list
      await App.refreshActiveView();

    } catch (err) {
      if (stored && !recorded) {
        try {
          await Storage.deleteFile(storagePath);
        } catch (cleanupError) {
          console.error('Failed to clean up uploaded object after metadata error:', cleanupError);
        }
      }
      console.error(err);
      Toast.show(`Failed to upload "${file.name}": ${friendlyError(err)}`, 'error');
    }
    // Progress overlay is hidden by _processQueue() once the whole batch
    // drains — hiding it per-file here would race with the next file's
    // _showProgress() call and make batch uploads look like they're
    // resetting/looping.
  },

  /* ------------------------------------------------------------------ */
  /*  Progress overlay                                                    */
  /* ------------------------------------------------------------------ */

  _showProgress(filename, percent) {
    const overlay    = document.getElementById('upload-overlay');
    const nameEl     = document.getElementById('upload-filename');
    const countEl    = document.getElementById('upload-count');
    const percentEl  = document.getElementById('upload-percent');
    const bar        = document.getElementById('progress-bar');

    nameEl.textContent = filename.length > 40
      ? filename.slice(0, 37) + '...'
      : filename;

    if (this._batchTotal > 1) {
      countEl.textContent = `File ${this._batchDone + 1} of ${this._batchTotal}`;
      countEl.classList.remove('hidden');
    } else {
      countEl.classList.add('hidden');
    }

    percentEl.textContent = `${percent}%`;
    bar.style.width = `${percent}%`;
    overlay.classList.remove('hidden');
  },

  _hideProgress() {
    // Brief delay so user sees 100%
    setTimeout(() => {
      document.getElementById('upload-overlay').classList.add('hidden');
      document.getElementById('progress-bar').style.width = '0%';
    }, 500);
  },
};
