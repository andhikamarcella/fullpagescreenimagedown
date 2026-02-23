/* global chrome, WebCaptureUtils */
(() => {
  let selectMode = false;
  let hoverEl = null;

  const SELECT_CLASS = 'wcp-image-hover';
  const SELECT_STYLE_ID = 'wcp-select-style';

  function ensureSelectStyles() {
    if (document.getElementById(SELECT_STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = SELECT_STYLE_ID;
    style.textContent = `
      .${SELECT_CLASS} {
        outline: 3px solid #5db2ff !important;
        box-shadow: 0 0 0 9999px rgba(0, 0, 0, 0.28) inset !important;
        cursor: crosshair !important;
        transition: outline .15s ease;
      }
      html.wcp-select-enabled, html.wcp-select-enabled * {
        cursor: crosshair !important;
      }
    `;
    document.documentElement.appendChild(style);
  }

  function handleMouseOver(event) {
    if (!selectMode) return;
    const img = event.target.closest('img');
    if (!img) return;
    if (hoverEl && hoverEl !== img) hoverEl.classList.remove(SELECT_CLASS);
    hoverEl = img;
    hoverEl.classList.add(SELECT_CLASS);
  }

  function handleClick(event) {
    if (!selectMode) return;
    const img = event.target.closest('img');
    if (!img) return;

    event.preventDefault();
    event.stopPropagation();

    const url = pickBestImageUrl(img);
    if (!url) return;

    chrome.runtime.sendMessage({
      type: 'DOWNLOAD_IMAGE_FROM_CLICK',
      imageUrl: WebCaptureUtils.guessFullSizeUrl(url),
      referer: location.href
    });
  }

  function enableSelectMode() {
    selectMode = true;
    ensureSelectStyles();
    document.documentElement.classList.add('wcp-select-enabled');
    document.addEventListener('mouseover', handleMouseOver, true);
    document.addEventListener('click', handleClick, true);
  }

  function disableSelectMode() {
    selectMode = false;
    if (hoverEl) hoverEl.classList.remove(SELECT_CLASS);
    hoverEl = null;
    document.documentElement.classList.remove('wcp-select-enabled');
    document.removeEventListener('mouseover', handleMouseOver, true);
    document.removeEventListener('click', handleClick, true);
  }

  function pickBestImageUrl(img) {
    const attrs = ['data-original', 'data-src', 'data-lazy', 'data-url', 'src'];
    for (const attr of attrs) {
      const raw = img.getAttribute(attr);
      const normalized = WebCaptureUtils.normalizeImageUrl(raw, location.href);
      if (normalized) return normalized;
    }

    if (img.srcset) {
      const srcsetUrl = WebCaptureUtils.pickLargestFromSrcSet(img.srcset, location.href);
      if (srcsetUrl) return srcsetUrl;
    }

    return null;
  }

  function getPageDimensions() {
    const body = document.body;
    const html = document.documentElement;
    const totalHeight = Math.max(
      body ? body.scrollHeight : 0,
      body ? body.offsetHeight : 0,
      html ? html.clientHeight : 0,
      html ? html.scrollHeight : 0,
      html ? html.offsetHeight : 0
    );

    return {
      totalHeight,
      totalWidth: Math.max(html.scrollWidth, window.innerWidth),
      viewportHeight: window.innerHeight,
      viewportWidth: window.innerWidth,
      devicePixelRatio: window.devicePixelRatio || 1,
      initialScrollY: window.scrollY
    };
  }

  async function scrollToY(y) {
    window.scrollTo({ top: y, behavior: 'instant' });
    await new Promise((resolve) => window.requestAnimationFrame(() => setTimeout(resolve, 120)));
    return window.scrollY;
  }

  async function restoreScroll(y) {
    window.scrollTo({ top: y || 0, behavior: 'instant' });
    await new Promise((resolve) => setTimeout(resolve, 60));
  }

  async function createImage(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('Failed to load screenshot segment.'));
      img.src = dataUrl;
    });
  }

  async function stitchFullPage(payload) {
    const { captures, dimensions } = payload;
    if (!captures?.length) throw new Error('No screenshot segments received.');

    const first = await createImage(captures[0].dataUrl);
    const scale = first.width / dimensions.viewportWidth;

    const maxPixels = 120_000_000;
    const outputWidth = first.width;
    let outputHeight = Math.round(dimensions.totalHeight * scale);
    if (outputWidth * outputHeight > maxPixels) {
      outputHeight = Math.floor(maxPixels / outputWidth);
    }

    const canvas = document.createElement('canvas');
    canvas.width = outputWidth;
    canvas.height = outputHeight;
    const ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    for (const part of captures) {
      const img = await createImage(part.dataUrl);
      const drawY = Math.round(part.y * scale);
      if (drawY >= canvas.height) continue;
      const drawHeight = Math.min(img.height, canvas.height - drawY);
      ctx.drawImage(img, 0, 0, img.width, drawHeight, 0, drawY, img.width, drawHeight);
    }

    return canvas.toDataURL('image/png', 1);
  }

  function collectBackgroundImages(maxNodes = 4000) {
    const urls = [];
    const all = document.querySelectorAll('*');
    const count = Math.min(all.length, maxNodes);
    for (let i = 0; i < count; i += 1) {
      const el = all[i];
      const style = window.getComputedStyle(el);
      const bg = style.backgroundImage;
      if (!bg || bg === 'none') continue;
      const matches = [...bg.matchAll(/url\(([^)]+)\)/g)];
      matches.forEach((match) => {
        const normalized = WebCaptureUtils.normalizeImageUrl(match[1], location.href);
        if (normalized) urls.push({ url: normalized, source: 'background' });
      });
    }
    return urls;
  }

  function collectImageCandidates() {
    const items = [];
    document.querySelectorAll('img').forEach((img) => {
      const src = pickBestImageUrl(img);
      if (src) {
        items.push({
          url: src,
          width: img.naturalWidth || 0,
          height: img.naturalHeight || 0,
          source: 'img'
        });
      }

      ['data-original', 'data-src', 'data-lazy', 'data-image'].forEach((attr) => {
        const fromAttr = WebCaptureUtils.normalizeImageUrl(img.getAttribute(attr), location.href);
        if (fromAttr) {
          items.push({
            url: fromAttr,
            width: img.naturalWidth || 0,
            height: img.naturalHeight || 0,
            source: 'lazy'
          });
        }
      });
    });

    document.querySelectorAll('picture source, source').forEach((source) => {
      const fromSrcSet = WebCaptureUtils.pickLargestFromSrcSet(source.srcset, location.href);
      if (fromSrcSet) items.push({ url: fromSrcSet, width: 0, height: 0, source: 'picture' });
      const fromSrc = WebCaptureUtils.normalizeImageUrl(source.src, location.href);
      if (fromSrc) items.push({ url: fromSrc, width: 0, height: 0, source: 'picture' });
    });

    items.push(...collectBackgroundImages());

    const map = new Map();
    items.forEach((item) => {
      const hiRes = WebCaptureUtils.guessFullSizeUrl(item.url);
      const key = hiRes || item.url;
      if (!map.has(key)) {
        map.set(key, {
          url: key,
          originalUrl: item.url,
          width: item.width || 0,
          height: item.height || 0,
          source: item.source || 'unknown'
        });
      } else {
        const existing = map.get(key);
        existing.width = Math.max(existing.width, item.width || 0);
        existing.height = Math.max(existing.height, item.height || 0);
      }
    });

    return [...map.values()];
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    (async () => {
      if (message.type === 'GET_PAGE_DIMENSIONS') {
        sendResponse({ ok: true, data: getPageDimensions() });
      }

      if (message.type === 'SCROLL_TO') {
        const y = await scrollToY(message.y || 0);
        sendResponse({ ok: true, y });
      }

      if (message.type === 'RESTORE_SCROLL') {
        await restoreScroll(message.y || 0);
        sendResponse({ ok: true });
      }

      if (message.type === 'STITCH_SCREENSHOT') {
        try {
          const dataUrl = await stitchFullPage(message.payload);
          sendResponse({ ok: true, dataUrl });
        } catch (error) {
          sendResponse({ ok: false, error: error.message });
        }
      }

      if (message.type === 'SCAN_IMAGES') {
        try {
          const images = collectImageCandidates();
          sendResponse({ ok: true, images });
        } catch (error) {
          sendResponse({ ok: false, error: error.message });
        }
      }

      if (message.type === 'SET_SELECT_MODE') {
        if (message.enabled) enableSelectMode();
        else disableSelectMode();
        sendResponse({ ok: true, enabled: !!message.enabled });
      }
    })();

    return true;
  });
})();
