/* global chrome, WebCaptureUtils */
(() => {
  const state = {
    captureDataUrl: null,
    captureFilename: 'capture.png',
    images: [],
    selectMode: false,
    settings: {
      autoDownload: true,
      highRes: true
    }
  };

  const refs = {
    tabs: [...document.querySelectorAll('.tab')],
    panels: {
      screenshot: document.getElementById('screenshot-panel'),
      images: document.getElementById('images-panel'),
      settings: document.getElementById('settings-panel')
    },
    captureBtn: document.getElementById('capture-btn'),
    downloadShotBtn: document.getElementById('download-shot-btn'),
    copyShotBtn: document.getElementById('copy-shot-btn'),
    captureStatus: document.getElementById('capture-status'),
    captureProgress: document.getElementById('capture-progress'),
    scanImagesBtn: document.getElementById('scan-images-btn'),
    imageStatus: document.getElementById('image-status'),
    imageGrid: document.getElementById('image-grid'),
    filter: document.getElementById('filter'),
    downloadAllBtn: document.getElementById('download-all-btn'),
    toggleSelectBtn: document.getElementById('toggle-select-btn'),
    autoDownload: document.getElementById('auto-download'),
    highRes: document.getElementById('high-res')
  };

  async function getActiveTab() {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error('No active tab.');
    return tab;
  }

  async function sendToContent(message) {
    const tab = await getActiveTab();
    return chrome.tabs.sendMessage(tab.id, message);
  }

  function setCaptureStatus(text) {
    refs.captureStatus.textContent = text;
  }

  function setImageStatus(text) {
    refs.imageStatus.textContent = text;
  }

  function setProgress(value) {
    refs.captureProgress.style.width = `${Math.max(0, Math.min(100, value))}%`;
  }

  async function saveSettings() {
    await chrome.storage.sync.set({ wcpSettings: state.settings });
  }

  async function loadSettings() {
    const res = await chrome.storage.sync.get('wcpSettings');
    if (res?.wcpSettings) {
      state.settings = { ...state.settings, ...res.wcpSettings };
    }
    refs.autoDownload.checked = state.settings.autoDownload;
    refs.highRes.checked = state.settings.highRes;
  }

  async function captureFullPage() {
    refs.captureBtn.disabled = true;
    setProgress(0);
    setCaptureStatus('Capturing page...');

    try {
      const response = await chrome.runtime.sendMessage({ type: 'CAPTURE_FULL_PAGE' });
      if (!response?.ok) throw new Error(response?.error || 'Capture failed');

      state.captureDataUrl = response.dataUrl;
      state.captureFilename = response.filename || 'capture.png';

      refs.downloadShotBtn.disabled = false;
      refs.copyShotBtn.disabled = false;
      setProgress(100);
      setCaptureStatus('Capture complete.');

      if (state.settings.autoDownload) {
        await downloadCapture();
      }
    } catch (error) {
      setCaptureStatus(`Error: ${error.message}`);
    } finally {
      refs.captureBtn.disabled = false;
    }
  }

  async function downloadCapture() {
    if (!state.captureDataUrl) return;
    const response = await chrome.runtime.sendMessage({
      type: 'DOWNLOAD_DATA_URL',
      dataUrl: state.captureDataUrl,
      filename: state.captureFilename
    });
    if (!response?.ok) {
      setCaptureStatus(`Download failed: ${response?.error || 'Unknown error'}`);
      return;
    }
    setCaptureStatus('Screenshot downloaded.');
  }

  async function copyCaptureToClipboard() {
    if (!state.captureDataUrl) return;
    const blob = await (await fetch(state.captureDataUrl)).blob();
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    setCaptureStatus('Copied to clipboard.');
  }

  function applyFilter(items) {
    const threshold = refs.filter.value;
    if (threshold === 'all') return items;
    const min = Number(threshold);
    return items.filter((item) => Math.max(item.width || 0, item.height || 0) >= min);
  }

  function renderImageGrid() {
    const filtered = applyFilter(state.images);
    refs.imageGrid.innerHTML = '';

    filtered.forEach((item, idx) => {
      const el = document.createElement('article');
      el.className = 'thumb';
      el.innerHTML = `
        <img src="${item.url}" alt="img-${idx}" loading="lazy" />
        <div class="thumb-info">
          <div>${item.width || '?'} × ${item.height || '?'}</div>
          <button class="btn" data-download="${idx}">Download</button>
        </div>
      `;
      refs.imageGrid.appendChild(el);
    });

    refs.downloadAllBtn.disabled = filtered.length === 0;
    setImageStatus(`Found ${state.images.length} images (${filtered.length} shown).`);
  }

  async function scanImages() {
    refs.scanImagesBtn.disabled = true;
    setImageStatus('Scanning page images...');

    try {
      const response = await sendToContent({ type: 'SCAN_IMAGES' });
      if (!response?.ok) throw new Error(response?.error || 'Scan failed');
      state.images = response.images
        .map((item) => ({
          ...item,
          url: state.settings.highRes ? WebCaptureUtils.guessFullSizeUrl(item.url) : item.url
        }))
        .filter((item) => !!item.url);
      renderImageGrid();
    } catch (error) {
      setImageStatus(`Error: ${error.message}`);
    } finally {
      refs.scanImagesBtn.disabled = false;
    }
  }

  async function downloadSingleImage(index) {
    const filtered = applyFilter(state.images);
    const item = filtered[index];
    if (!item) return;
    const response = await chrome.runtime.sendMessage({
      type: 'DOWNLOAD_IMAGE_URL',
      url: item.url,
      index: index + 1
    });
    if (!response?.ok) {
      setImageStatus(`Download failed: ${response?.error || 'Unknown'}`);
      return;
    }
    setImageStatus('Image downloaded.');
  }

  async function downloadAllImages() {
    const filtered = applyFilter(state.images);
    if (!filtered.length) return;

    setImageStatus(`Downloading ${filtered.length} images...`);
    for (let i = 0; i < filtered.length; i += 1) {
      await chrome.runtime.sendMessage({
        type: 'DOWNLOAD_IMAGE_URL',
        url: filtered[i].url,
        index: i + 1
      });
    }
    setImageStatus(`Downloaded ${filtered.length} images.`);
  }

  async function toggleSelectMode() {
    state.selectMode = !state.selectMode;
    try {
      const response = await sendToContent({ type: 'SET_SELECT_MODE', enabled: state.selectMode });
      if (!response?.ok) throw new Error('Failed to toggle mode.');
      refs.toggleSelectBtn.textContent = state.selectMode ? 'Exit Select Mode' : 'Image Select Mode';
      setImageStatus(state.selectMode ? 'Select mode enabled. Click image on page.' : 'Select mode disabled.');
    } catch (error) {
      state.selectMode = false;
      setImageStatus(error.message);
    }
  }

  function switchTab(tabName) {
    refs.tabs.forEach((tab) => tab.classList.toggle('active', tab.dataset.tab === tabName));
    Object.entries(refs.panels).forEach(([name, panel]) => {
      panel.classList.toggle('active', name === tabName);
    });
  }

  function bindEvents() {
    refs.tabs.forEach((tab) => tab.addEventListener('click', () => switchTab(tab.dataset.tab)));
    refs.captureBtn.addEventListener('click', captureFullPage);
    refs.downloadShotBtn.addEventListener('click', downloadCapture);
    refs.copyShotBtn.addEventListener('click', copyCaptureToClipboard);

    refs.scanImagesBtn.addEventListener('click', scanImages);
    refs.downloadAllBtn.addEventListener('click', downloadAllImages);
    refs.filter.addEventListener('change', renderImageGrid);
    refs.toggleSelectBtn.addEventListener('click', toggleSelectMode);

    refs.imageGrid.addEventListener('click', (event) => {
      const btn = event.target.closest('button[data-download]');
      if (!btn) return;
      downloadSingleImage(Number(btn.dataset.download));
    });

    refs.autoDownload.addEventListener('change', async () => {
      state.settings.autoDownload = refs.autoDownload.checked;
      await saveSettings();
    });

    refs.highRes.addEventListener('change', async () => {
      state.settings.highRes = refs.highRes.checked;
      await saveSettings();
    });

    chrome.runtime.onMessage.addListener((message) => {
      if (message.type === 'CAPTURE_PROGRESS') {
        setProgress(message.progress || 0);
      }
    });
  }

  (async function init() {
    bindEvents();
    await loadSettings();
  })();
})();
