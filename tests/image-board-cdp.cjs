const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const viewportWidth = Number(process.argv[2]) || 1280;
const heightArg = process.argv.find((arg) => arg.startsWith('--height='));
const viewportHeight = heightArg ? Number(heightArg.split('=')[1]) : 900;
const captureArg = process.argv.find((arg) => arg.startsWith('--capture-dir='));
const captureDir = captureArg ? captureArg.slice('--capture-dir='.length) : null;
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-image-board-'));
const pageUrl = pathToFileURL(path.join(__dirname, 'image-board-smoke.html')).href;
const child = spawn(chrome, [
  '--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions',
  '--remote-debugging-port=0', `--user-data-dir=${profile}`, `--window-size=${viewportWidth},${viewportHeight}`, pageUrl,
], { windowsHide: true, stdio: 'ignore' });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

(async () => {
  let ws;
  try {
    const portFile = path.join(profile, 'DevToolsActivePort');
    for (let i = 0; i < 100 && !fs.existsSync(portFile); i++) await sleep(100);
    if (!fs.existsSync(portFile)) throw new Error('Chrome debugging port did not start');
    const port = fs.readFileSync(portFile, 'utf8').split('\n')[0];
    const pages = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
    const page = pages.find((item) => item.type === 'page' && item.url.includes('image-board-smoke'));
    if (!page) throw new Error('Image Board smoke page did not open');

    ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
    let nextId = 0;
    const pending = new Map();
    ws.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      message.error ? entry.reject(new Error(message.error.message)) : entry.resolve(message.result);
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
    await send('Emulation.setDeviceMetricsOverride', {
      width: viewportWidth,
      height: viewportHeight,
      deviceScaleFactor: 1,
      mobile: false,
    });
    const evaluate = async (expression) => {
      const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    };
    const capture = async (name) => {
      if (!captureDir) return;
      fs.mkdirSync(captureDir, { recursive: true });
      const shot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(path.join(captureDir, `${name}.png`), Buffer.from(shot.data, 'base64'));
    };

    for (let i = 0; i < 50 && !(await evaluate('window.__smokeReady === true')); i++) await sleep(100);
    if (!(await evaluate('window.__smokeReady === true'))) throw new Error('Image Board did not become ready');

    const route = await evaluate(`(async () => {
      localStorage.removeItem('image-board-view');
      ImageBoard.setMode('grid');
      App.navigateToView('image-board');
      await new Promise((resolve) => setTimeout(resolve, 20));
      return {
        bodyView: document.body.dataset.view,
        boardHidden: document.getElementById('image-board-view').classList.contains('hidden'),
        filesHidden: document.getElementById('files-view-wrapper').classList.contains('hidden'),
        cardIds: [...document.querySelectorAll('#image-board-grid .image-board-card')].map((node) => node.dataset.fileId),
        gridRight: document.getElementById('image-board-grid').getBoundingClientRect().right,
        cardRights: [...document.querySelectorAll('#image-board-grid .image-board-card')].map((card) => card.getBoundingClientRect().right),
        gridActionsInPreview: [...document.querySelectorAll('#image-board-grid .image-board-card')].every((card) => {
          const preview = card.querySelector('.image-board-preview').getBoundingClientRect();
          const actions = card.querySelector('.image-board-card-actions').getBoundingClientRect();
          return actions.top >= preview.top && actions.bottom <= preview.bottom;
        }),
        viewport: document.documentElement.clientWidth,
      };
    })()`);
    if (route.bodyView !== 'image-board' || route.boardHidden || !route.filesHidden) throw new Error(`Navigation failed: ${JSON.stringify(route)}`);
    if (route.cardIds.join(',') !== 'newest-image,older-image') throw new Error(`Grid order/filter failed: ${route.cardIds.join(',')}`);
    if (route.cardRights.some((right) => right > Math.min(route.gridRight, route.viewport) + 1)) throw new Error(`Grid card clipping at ${viewportWidth}px: ${JSON.stringify(route)}`);
    await capture(`grid-${viewportWidth}`);

    const files = await evaluate(`(async () => {
      const rows = await App._loadFiles();
      Gallery.render(rows, 'grid');
      return [...document.querySelectorAll('#files-container .file-card[data-id]')].map((node) => node.dataset.id);
    })()`);
    if (files.join(',') !== 'document') throw new Error(`All Files still contains images: ${files.join(',')}`);

    const toggle = await evaluate(`(() => {
      document.getElementById('image-board-canvas-btn').click();
      return {
        stored: localStorage.getItem('image-board-view'),
        boardPressed: document.getElementById('image-board-canvas-btn').getAttribute('aria-pressed'),
        gridHidden: document.getElementById('image-board-grid').classList.contains('hidden'),
      };
    })()`);
    if (toggle.stored !== 'board' || toggle.boardPressed !== 'true' || !toggle.gridHidden) throw new Error(`View toggle failed: ${JSON.stringify(toggle)}`);

    await send('Page.reload', { ignoreCache: true });
    for (let i = 0; i < 50 && !(await evaluate('window.__smokeReady === true')); i++) await sleep(100);
    const restored = await evaluate(`({
      stored: localStorage.getItem('image-board-view'),
      boardPressed: document.getElementById('image-board-canvas-btn').getAttribute('aria-pressed'),
      gridHidden: document.getElementById('image-board-grid').classList.contains('hidden'),
    })`);
    if (restored.stored !== 'board' || restored.boardPressed !== 'true' || !restored.gridHidden) {
      throw new Error(`View preference did not restore: ${JSON.stringify(restored)}`);
    }
    await evaluate(`(async () => {
      App.navigateToView('image-board');
      await new Promise((resolve) => setTimeout(resolve, 20));
    })()`);
    const boardImageFit = await evaluate(`getComputedStyle(document.querySelector('.image-board-canvas-card img')).objectFit`);
    await capture(`board-${viewportWidth}`);

    if (viewportWidth >= 1000) {
      const hoverPoint = await evaluate(`(() => { const r = document.querySelector('.image-board-canvas-card').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: hoverPoint.x, y: hoverPoint.y });
      await sleep(200);
      const boardDownload = await evaluate(`(() => {
        const card = document.querySelector('.image-board-canvas-card');
        const button = card?.querySelector('.image-board-canvas-download');
        if (!button) return { exists: false };
        Gallery.downloadFile = (storagePath, filename) => { window.__boardDownload = { storagePath, filename }; };
        button.click();
        return { exists: true, opacity: getComputedStyle(button).opacity, call: window.__boardDownload };
      })()`);
      if (!boardDownload.exists || boardDownload.opacity !== '1' || !boardDownload.call?.filename) {
        throw new Error(`Desktop Board download action failed: ${JSON.stringify(boardDownload)}`);
      }
    } else {
      const touchPoint = await evaluate(`(() => {
        const card = document.querySelector('.image-board-canvas-card');
        const r = card.getBoundingClientRect();
        const x = r.x + r.width / 2;
        const y = r.y + r.height / 2;
        card.dispatchEvent(new PointerEvent('pointerdown', {
          bubbles: true,
          cancelable: true,
          pointerId: 1,
          pointerType: 'touch',
          isPrimary: true,
          button: 0,
          buttons: 1,
          clientX: x,
          clientY: y,
        }));
        return { x, y };
      })()`);
      await sleep(550);
      const longPress = await evaluate(`(() => {
        const menu = document.getElementById('image-board-context-menu');
        if (!menu) return { exists: false };
        Gallery.downloadFile = (storagePath, filename) => { window.__boardDownload = { storagePath, filename }; };
        const visible = !menu.classList.contains('hidden');
        document.getElementById('image-board-context-download')?.click();
        window.dispatchEvent(new PointerEvent('pointerup', {
          bubbles: true,
          pointerId: 1,
          pointerType: 'touch',
          isPrimary: true,
          button: 0,
          clientX: ${touchPoint.x},
          clientY: ${touchPoint.y},
        }));
        return { exists: true, visible, call: window.__boardDownload };
      })()`);
      if (!longPress.exists || !longPress.visible || !longPress.call?.filename) {
        throw new Error(`Mobile Board long-press download failed: ${JSON.stringify(longPress)}`);
      }
    }
    if (!route.gridActionsInPreview) throw new Error(`Grid actions still squeeze metadata: ${JSON.stringify(route)}`);

    const paste = await evaluate(`(() => {
      Upload.calls.length = 0;
      const imageItem = { kind: 'file', type: 'image/png', getAsFile: () => new Blob(['image'], { type: 'image/png' }) };
      const textItem = { kind: 'string', type: 'text/plain', getAsFile: () => null };
      let prevented = false;
      ImageBoard.handlePaste({ target: document.body, clipboardData: { items: [textItem, imageItem] }, preventDefault() { prevented = true; } });
      ImageBoard.handlePaste({ target: document.createElement('input'), clipboardData: { items: [imageItem] }, preventDefault() {} });
      ImageBoard.handlePaste({ target: document.body, clipboardData: { items: [textItem] }, preventDefault() {} });
      return { prevented, calls: Upload.calls };
    })()`);
    if (!paste.prevented || paste.calls.length !== 1 || paste.calls[0].options.folder !== 'root' || paste.calls[0].files[0].type !== 'image/png') {
      throw new Error(`Paste routing failed: ${JSON.stringify(paste)}`);
    }

    const copy = await evaluate(`({
      accept: document.getElementById('image-board-input').getAttribute('accept'),
      empty: document.getElementById('image-board-empty').textContent,
      width: document.documentElement.scrollWidth,
      viewport: document.documentElement.clientWidth,
      gridRight: document.getElementById('image-board-grid').getBoundingClientRect().right,
      cardRights: [...document.querySelectorAll('#image-board-grid .image-board-card')].map((card) => card.getBoundingClientRect().right),
    })`);
    if (copy.accept !== 'image/*' || !/paste/i.test(copy.empty) || !/add image/i.test(copy.empty)) throw new Error(`Add/empty copy failed: ${JSON.stringify(copy)}`);
    if (copy.width > copy.viewport + 1) throw new Error(`Horizontal overflow at ${viewportWidth}px: ${copy.width} > ${copy.viewport}`);
    const visibleGridRight = Math.min(copy.gridRight, copy.viewport);
    if (copy.cardRights.some((right) => right > visibleGridRight + 1)) throw new Error(`Grid card clipping at ${viewportWidth}px: ${JSON.stringify(copy)}`);

    if (viewportWidth >= 1000) {
      const initialBoard = await evaluate(`(() => ({
        cards: [...document.querySelectorAll('.image-board-canvas-card')].map((card) => card.dataset.fileId),
        newest: ImageBoard.layouts.get('newest-image'),
        initialUpserts: DB.upsertCalls,
      }))()`);
      if (initialBoard.cards.join(',') !== 'newest-image,older-image') throw new Error(`Board cards missing: ${JSON.stringify(initialBoard)}`);
      if (initialBoard.newest.x !== 300 || initialBoard.newest.width !== 320) throw new Error(`Saved geometry was not preserved: ${JSON.stringify(initialBoard.newest)}`);
      if (initialBoard.initialUpserts.length !== 1 || initialBoard.initialUpserts[0].length !== 1 || initialBoard.initialUpserts[0][0].file_id !== 'older-image') {
        throw new Error(`Initial layout upsert was not limited to missing rows: ${JSON.stringify(initialBoard.initialUpserts)}`);
      }

      const cardPoint = await evaluate(`(() => {
        const r = document.querySelector('[data-file-id="newest-image"].image-board-canvas-card').getBoundingClientRect();
        const x = r.x + r.width / 2;
        const y = r.y + r.height / 2;
        const hit = document.elementFromPoint(x, y);
        const style = getComputedStyle(document.querySelector('[data-file-id="newest-image"].image-board-canvas-card'));
        const viewportRect = document.getElementById('image-board-canvas-viewport').getBoundingClientRect();
        return { x, y, rect: { x: r.x, y: r.y, width: r.width, height: r.height }, viewportRect: { x: viewportRect.x, y: viewportRect.y, width: viewportRect.width, height: viewportRect.height }, hit: hit?.className || hit?.tagName || null, stack: document.elementsFromPoint(x, y).map((el) => el.className || el.tagName), pointerEvents: style.pointerEvents, display: style.display, visibility: style.visibility, mode: ImageBoard.mode };
      })()`);
      const callsBeforeDrag = await evaluate('DB.upsertCalls.length');
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: cardPoint.x, y: cardPoint.y, button: 'left', buttons: 1, clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: cardPoint.x + 40, y: cardPoint.y + 25, button: 'left', buttons: 1 });
      const callsDuringDrag = await evaluate('DB.upsertCalls.length');
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: cardPoint.x + 40, y: cardPoint.y + 25, button: 'left', buttons: 0, clickCount: 1 });
      await sleep(100);
      const dragged = await evaluate(`({ layout: ImageBoard.layouts.get('newest-image'), calls: DB.upsertCalls.length })`);
      if (callsDuringDrag !== callsBeforeDrag || dragged.calls !== callsBeforeDrag + 1 || dragged.layout.x !== 340 || dragged.layout.y !== 205) {
        throw new Error(`Drag persistence failed: ${JSON.stringify({ cardPoint, callsBeforeDrag, callsDuringDrag, dragged })}`);
      }

      const handlePoint = await evaluate(`(() => {
        const r = document.querySelector('[data-file-id="newest-image"] [data-corner="ne"]').getBoundingClientRect();
        const x = r.x + r.width / 2;
        const y = r.y + r.height / 2;
        const hit = document.elementFromPoint(x, y);
        return { x, y, rect: { x: r.x, y: r.y, width: r.width, height: r.height }, hit: hit?.className || hit?.tagName || null };
      })()`);
      const ratioBefore = dragged.layout.width / (dragged.layout.height - 28);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: handlePoint.x, y: handlePoint.y, button: 'left', buttons: 1, clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: handlePoint.x + 80, y: handlePoint.y - 20, button: 'left', buttons: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: handlePoint.x + 80, y: handlePoint.y - 20, button: 'left', buttons: 0, clickCount: 1 });
      await sleep(100);
      const resized = await evaluate(`ImageBoard.layouts.get('newest-image')`);
      if (Math.abs((resized.width / (resized.height - 28)) - ratioBefore) > 0.0001 || resized.width <= dragged.layout.width || resized.width < 120) {
        throw new Error(`Resize behavior failed: ${JSON.stringify({ handlePoint, resized })}`);
      }

      const beforeKeyboard = resized.x;
      await evaluate(`(() => {
        const card = document.querySelector('[data-file-id="newest-image"].image-board-canvas-card');
        card.focus();
        card.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      })()`);
      await sleep(220);
      const keyboard = await evaluate(`ImageBoard.layouts.get('newest-image')`);
      if (keyboard.x !== beforeKeyboard + 10) throw new Error(`Keyboard move failed: ${JSON.stringify(keyboard)}`);

      const persistedBeforeFailure = await evaluate(`({ ...ImageBoard.persistedLayouts.get('newest-image') })`);
      await evaluate('DB.failNextUpsert = true');
      const failPoint = await evaluate(`(() => { const r = document.querySelector('[data-file-id="newest-image"].image-board-canvas-card').getBoundingClientRect(); return { x: r.x + 30, y: r.y + 30 }; })()`);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: failPoint.x, y: failPoint.y, button: 'left', buttons: 1, clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: failPoint.x + 30, y: failPoint.y + 15, button: 'left', buttons: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: failPoint.x + 30, y: failPoint.y + 15, button: 'left', buttons: 0, clickCount: 1 });
      await sleep(120);
      const rollback = await evaluate(`({ layout: ImageBoard.layouts.get('newest-image'), toast: document.getElementById('toast-container').textContent })`);
      if (JSON.stringify(rollback.layout) !== JSON.stringify(persistedBeforeFailure) || !/could not save/i.test(rollback.toast)) {
        throw new Error(`Failed save did not roll back: ${JSON.stringify({ persistedBeforeFailure, rollback })}`);
      }

      const beforePan = await evaluate(`({ ...ImageBoard.pan })`);
      const viewportPoint = await evaluate(`(() => { const r = document.getElementById('image-board-canvas-viewport').getBoundingClientRect(); return { x: r.right - 80, y: r.top + 40 }; })()`);
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: viewportPoint.x, y: viewportPoint.y, button: 'left', buttons: 1, clickCount: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: viewportPoint.x + 25, y: viewportPoint.y + 20, button: 'left', buttons: 1 });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: viewportPoint.x + 25, y: viewportPoint.y + 20, button: 'left', buttons: 0, clickCount: 1 });
      const afterPan = await evaluate(`({ ...ImageBoard.pan })`);
      if (afterPan.x === beforePan.x && afterPan.y === beforePan.y) throw new Error(`Background pan failed: ${JSON.stringify({ beforePan, afterPan })}`);

      const beforeZoomGeometry = await evaluate(`({ ...ImageBoard.layouts.get('newest-image') })`);
      await evaluate(`document.getElementById('image-board-zoom-in').click()`);
      const zoomed = await evaluate(`({ zoom: ImageBoard.zoom, layout: ImageBoard.layouts.get('newest-image') })`);
      if (zoomed.zoom <= 1 || JSON.stringify(zoomed.layout) !== JSON.stringify(beforeZoomGeometry)) throw new Error(`Zoom changed stored geometry: ${JSON.stringify(zoomed)}`);

      const queued = await evaluate(`(() => {
        DB.deferSaves = true;
        DB.pendingSaves.length = 0;
        const base = { ...ImageBoard.layouts.get('newest-image') };
        const first = { ...base, x: base.x + 10 };
        const second = { ...base, x: base.x + 20 };
        ImageBoard.layouts.set('newest-image', first);
        window.__firstSave = ImageBoard._persistLayouts(['newest-image']);
        ImageBoard.layouts.set('newest-image', second);
        window.__secondSave = ImageBoard._persistLayouts(['newest-image']);
        return { pending: DB.pendingSaves.length, first, second };
      })()`);
      if (queued.pending !== 1) throw new Error(`Same-card saves were not serialized: ${JSON.stringify(queued)}`);
      const afterFirstSave = await evaluate(`(async () => {
        const pending = DB.pendingSaves[0];
        pending.resolve(pending.rows);
        await new Promise((resolve) => setTimeout(resolve, 0));
        return { pending: DB.pendingSaves.length, persisted: ImageBoard.persistedLayouts.get('newest-image') };
      })()`);
      if (afterFirstSave.pending !== 2 || afterFirstSave.persisted.x !== queued.first.x) throw new Error(`Second save did not wait for the first: ${JSON.stringify(afterFirstSave)}`);
      const afterSecondFailure = await evaluate(`(async () => {
        DB.pendingSaves[1].reject(new Error('second save failed'));
        await Promise.all([window.__firstSave, window.__secondSave]);
        DB.deferSaves = false;
        return { layout: ImageBoard.layouts.get('newest-image'), persisted: ImageBoard.persistedLayouts.get('newest-image') };
      })()`);
      if (afterSecondFailure.layout.x !== queued.first.x || afterSecondFailure.persisted.x !== queued.first.x) {
        throw new Error(`Failed latest save did not restore the last completed save: ${JSON.stringify(afterSecondFailure)}`);
      }
      if (boardImageFit !== 'contain') throw new Error(`Board images are cropped: object-fit=${boardImageFit}`);

      const loadFailure = await evaluate(`(async () => {
        ImageBoard.setMode('grid');
        ImageBoard._boardLoaded = false;
        DB.failLayoutLoad = true;
        ImageBoard.setMode('board');
        await new Promise((resolve) => setTimeout(resolve, 40));
        return { mode: ImageBoard.mode, toast: document.getElementById('toast-container').textContent };
      })()`);
      if (loadFailure.mode !== 'grid' || !/could not load board layout/i.test(loadFailure.toast)) {
        throw new Error(`Layout load failure did not preserve Grid: ${JSON.stringify(loadFailure)}`);
      }
    }

    process.stdout.write(`PASS Image Board grid/paste smoke at ${viewportWidth}px\n`);
    await send('Browser.close');
  } finally {
    if (ws?.readyState === WebSocket.OPEN) ws.close();
    if (child.exitCode === null) {
      child.kill();
      await Promise.race([new Promise((resolve) => child.once('exit', resolve)), sleep(2000)]);
    }
    const tempRoot = path.resolve(os.tmpdir());
    const resolvedProfile = path.resolve(profile);
    if (path.dirname(resolvedProfile) === tempRoot && path.basename(resolvedProfile).startsWith('codex-image-board-')) {
      try { fs.rmSync(resolvedProfile, { recursive: true, force: true }); } catch { /* Chrome may still be releasing its profile. */ }
    }
  }
})().catch((error) => { console.error(error.message); process.exitCode = 1; });
