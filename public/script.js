'use strict';

let browser;
if (shouldEmbed(window)) mountBrowser();

function mountBrowser() {
  const shell = document.createElement('div');
  document.body.prepend(shell);
  const root = shell.attachShadow({mode: 'open'});
  root.append(document.getElementById('browser-ui').content.cloneNode(true));
  const select = selector => root.querySelector(selector);
  const build = document.querySelector('[data-runtime]').dataset;
  const runtime = build.runtime;
  const canvas = select('canvas');
  const progress = select('progress');
  const message = select('output');
  const bytes = select('#bytes');
  const reason = select('#reason');
  const copy = select('#copy-error');
  const home = select('#home');
  const devtools = select('#devtools');
  const memory = select('#memory');
  const toolsLoading = select('#tools-loading');
  const expand = select('#expand');
  const chinese = navigator.language.startsWith('zh');
  const localize = (en, zh) => chinese ? zh : en;
  if (chinese) {
    message.lang = 'zh-CN';
    message.textContent = '正在下载浏览器内核…';
    select('#retry').textContent = '重试';
    copy.textContent = '复制报错';
    select('#overview').textContent = '查看产品介绍';
  }
  const startURL = location.href;
  let phase = 'download';
  let received = 0;
  let expected = Number(build.size) || 0;
  let failed = false;
  let opened = false;
  let deadline;
  const controller = new AbortController();
  const overview = select('#overview');
  const slowStart = setTimeout(() => { overview.hidden = false; }, 15000);

  // A slow download, compilation and first paint need separate time budgets.
  // Only count real progress. Repainting an empty tab must not keep it alive.
  function advanced() {
    if (failed || opened) return;
    clearTimeout(deadline);
    deadline = setTimeout(() => {
      if (phase === 'download') controller.abort(new Error('Download timed out'));
      else failure(new Error('Startup timed out'));
    }, 120000);
  }

  function stopLoading() {
    clearTimeout(deadline);
    clearTimeout(slowStart);
  }

  const outside = select('#outside');
  const relay = createRelay();
  const dismiss = select('#outside button');
  dismiss.setAttribute('aria-label', localize('Dismiss', '关闭'));
  dismiss.onclick = () => { outside.hidden = true; };
  let navigation = 0;
  const transport = {
    close: relay.close,
    async start({ url, method, headers, body, signal }) {
      const target = new URL(url);
      const documentRequest = headers.some(([name, value]) =>
        name.toLowerCase() === 'sec-fetch-dest' && value === 'document');
      if (documentRequest) {
        navigation++;
        outside.hidden = true;
      }
      const current = navigation;
      if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password) {
        throw new TypeError('Expected a public page');
      }

      try {
        if (target.origin !== location.origin) return await relay.start({url, method, headers, body, signal});
        if (method !== 'GET' && method !== 'HEAD') throw new Error('Static files only');
        if (target.pathname.startsWith('/proxy/')) throw new Error('Reserved path');
        const response = await fetch(target, {
          method, signal, mode: 'same-origin', credentials: 'omit', redirect: 'error',
          referrerPolicy: 'no-referrer',
          headers: headers.filter(([name]) => name.toLowerCase() === 'accept'),
        });
        if (response.ok) advanced();
        return response;
      } catch (error) {
        if (documentRequest && current === navigation && !signal.aborted && target.origin !== location.origin) {
          select('#outside span').textContent = localize(
            'Rechrom Web couldn’t load ' + target.host + '.', 'Rechrom Web 无法直接加载 ' + target.host + '。');
          outside.hidden = false;
        }
        throw error;
      }
    },
  };

  select('#retry').onclick = () => location.reload();
  copy.onclick = async () => {
    const version = runtime.split('/')[1] || 'local';
    try {
      await navigator.clipboard.writeText([message.textContent, reason.textContent, 'Build ' + version].join('\n'));
      copy.textContent = localize('Copied', '已复制');
    } catch {
      copy.textContent = localize('Select text to copy', '请长按报错复制');
    }
  };
  overview.onclick = () => {
    failed = true;
    stopLoading();
    controller.abort();
    browser?.dispose();
    shell.remove();
    document.documentElement.classList.remove('embed');
    initOverview();
  };
  home.onclick = () => browser?.navigate(startURL);
  function toggleDevTools() {
    if (devtools.disabled) return;
    canvas.focus({preventScroll: true});
    browser.sendBrowserMessage({type: 'devtools.toggle'});
  }
  devtools.onclick = toggleDevTools;
  let lastSample = -Infinity;
  const mb = n => (n / 1e6).toFixed(1) + ' MB';
  function showMemory(budget) {
    if (failed || !budget) return;
    lastSample = performance.now();
    const {usedBytes, limitBytes, availableBytes} = budget;
    const percent = usedBytes / limitBytes * 100;
    memory.textContent = mb(usedBytes);
    memory.style.setProperty('--level', percent + '%');
    memory.dataset.pressure = budget.pressure;
    memory.setAttribute('aria-expanded', String(browser.memoryPanelOpen));
    memory.title = localize(
      `Engine heap · ${mb(usedBytes)} of ${mb(limitBytes)} (${percent.toFixed(1)}%) · ≈${mb(availableBytes)} available. Excludes host memory. Toggle Memory panel.`,
      `内核堆 · 已用 ${mb(usedBytes)} / ${mb(limitBytes)}（${percent.toFixed(1)}%）· 预计可用 ${mb(availableBytes)}。不含宿主开销。点击开关内存面板。`);
    memory.setAttribute('aria-label', memory.title);
  }
  // The open panel already supplies fresh samples, including manual refreshes.
  function refreshMemory() {
    if (failed || document.hidden || (browser.memoryPanelOpen && performance.now() - lastSample < 1800)) return;
    browser.requestMemoryUsage();
  }
  memory.onclick = async () => {
    canvas.focus({preventScroll: true});
    if (browser.memoryPanelOpen) {
      browser.closeMemory();
      memory.setAttribute('aria-expanded', 'false');
      return;
    }
    outside.hidden = true;
    memory.setAttribute('aria-busy', 'true');
    try {
      await browser.openMemory();
    } catch (error) {
      if (controller.signal.aborted || error.name === 'AbortError') return;
      console.warn('Memory', error);
      select('#outside span').textContent = localize(
        'Memory panel failed to load. Click the memory value to retry.', '内存面板加载失败，请点击内存读数重试。');
      outside.hidden = false;
    } finally {
      memory.removeAttribute('aria-busy');
      memory.setAttribute('aria-expanded', String(browser.memoryPanelOpen));
    }
  };
  async function onBrowserMessage({type, payload}, host) {
    if (type === 'devtools.loading') {
      const loading = payload === 'true';
      devtools.disabled = loading;
      devtools.textContent = loading ? localize('Loading…', '加载中…') : 'DevTools';
      toolsLoading.hidden = !loading;
      toolsLoading.textContent = localize('Loading DevTools…', '正在加载开发者工具…');
    } else if (type === 'devtools.open') {
      outside.hidden = true;
      try {
        await host.installDevTools();
      } catch (error) {
        if (controller.signal.aborted) return;
        host.sendBrowserMessage({type: 'devtools.error', payload});
        console.warn('DevTools', error);
        select('#outside span').textContent = localize(
          'DevTools failed to load. Click DevTools to retry.', '开发者工具加载失败，请点击 DevTools 重试。');
        outside.hidden = false;
        return;
      }
      host.sendBrowserMessage({type: 'devtools.ready', payload});
    }
  }
  // The canvas and native editor consume F12 themselves. Handle it here
  // only when focus is elsewhere on the host page.
  document.addEventListener('keydown', event => {
    if (event.key !== 'F12' || event.defaultPrevented || devtools.hidden ||
        event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    if (!event.repeat) toggleDevTools();
  }, {signal: controller.signal});
  expand.onclick = async () => {
    try {
      await select('main').requestFullscreen();
    } catch {
      select('canvas').focus();
    }
  };
  // Keep the host navigation reachable when the embedded browser handles keys.
  document.addEventListener('keydown', event => {
    if (event.key === 'Tab' && event.composedPath()[0] === canvas && !document.fullscreenElement) {
      event.stopPropagation();
    }
  }, true);

  function failure(error, at = phase) {
    if (failed) return;
    failed = true;
    stopLoading();
    controller.abort();
    browser?.dispose();
    if (document.fullscreenElement) document.exitFullscreen();
    console.warn('Rechrom Web', error);
    shell.classList.remove('ready');
    home.hidden = devtools.hidden = memory.hidden = expand.hidden = progress.hidden = true;
    bytes.textContent = '';
    const messages = {
      download: ['Engine download failed', '内核下载失败'],
      verify: ['Engine file is incomplete or damaged', '内核文件不完整或已损坏'],
      decode: ['Engine decompression failed', '内核解压失败'],
      sdk: ['Browser SDK failed to load', '浏览器 SDK 加载失败'],
      boot: ['Engine startup failed', '内核启动失败'],
      page: ['First tab failed to open', '首页打开失败'],
      running: ['Rechrom stopped unexpectedly', 'Rechrom 意外停止'],
    };
    message.textContent = localize(...messages[at]);
    // Keep the SDK's Worker, phase and WASM diagnostics. Do not display
    // a stack or copy query strings from a failed URL into a bug report.
    const detail = String(error).replace(/(https?:\/\/[^\s?#]+)[?#]\S+/gi, '$1').slice(0, 1000);
    const count = received.toLocaleString() + (expected ? ' / ' + expected.toLocaleString() : '') +
      localize(' bytes', ' 字节');
    reason.textContent = ['download', 'verify'].includes(at) ? detail + '\n' + count : detail;
    reason.hidden = false;
    copy.hidden = !navigator.clipboard?.writeText;
    overview.hidden = false;
    select('#retry').hidden = false;
    select('.loading').hidden = false;
  }

  async function matchesBuild(buffer) {
    const hash = await crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('') === build.sha256;
  }

  async function readPackage(signal) {
    // One slot across releases. Only reuse bytes matching this page's build.
    const key = '/runtime/rechrom.bin';
    let cache;
    if (build.sha256 && expected) {
      try {
        cache = await caches.open('rechrom-engine');
        const stored = await cache.match(key);
        if (stored) {
          const buffer = await stored.arrayBuffer().catch(() => null);
          if (buffer?.byteLength === expected && await matchesBuild(buffer)) return buffer;
          await cache.delete(key);
        }
      } catch { /* Storage may be unavailable. Start from the network. */ }
    }

    // The HTTP cache can accept a truncated 200 before we verify the body.
    const response = await fetch(runtime + 'rechrom.bin', {signal, cache: 'no-store'});
    if (response.status !== 200 || response.headers.has('content-range') || !response.body) {
      throw new Error('rechrom.bin — HTTP ' + response.status + ' ' + response.statusText);
    }
    // Published builds have an independent length even when Content-Length
    // is missing or describes an incomplete file. Local previews can omit it.
    if (!expected && !response.headers.has('content-encoding')) {
      expected = Number(response.headers.get('content-length')) || 0;
    }
    const reader = response.body.getReader();
    const chunks = [];
    if (expected) progress.max = expected;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (expected && received > expected) throw new Error('rechrom.bin exceeds the published size');
      chunks.push(value);
      advanced();
      if (expected) progress.value = received;
      const amount = (received / 1e6).toFixed(2);
      bytes.textContent = expected ? amount + ' / ' + (expected / 1e6).toFixed(2) + ' MB' : amount + ' MB';
    }
    phase = 'verify';
    if (!received || (expected && received !== expected)) throw new Error('Incomplete rechrom.bin');
    const compressed = await new Blob(chunks).arrayBuffer();
    chunks.length = 0;
    if (build.sha256 && !await matchesBuild(compressed)) throw new Error('rechrom.bin — SHA-256 mismatch');
    signal.throwIfAborted();
    // A quota or storage error must never prevent startup.
    if (cache) cache.put(key, new Response(compressed)).catch(() => {});
    return compressed;
  }

  // Importing the fallback in the page keeps its expanded WASM heap alive
  // in the module cache for the whole visit. Only the output should survive.
  async function decodeInWorker(compressed, signal) {
    signal.throwIfAborted();
    const worker = new Worker(runtime + 'brotli-worker.js', { type: 'module' });
    const { promise, resolve, reject } = Promise.withResolvers();
    const abort = () => reject(signal.reason);
    try {
      signal.addEventListener('abort', abort, { once: true });
      worker.onmessage = ({ data }) => {
        if (data instanceof Uint8Array) resolve(data);
        else reject(new Error(data?.error || 'Invalid decoder output'));
      };
      worker.onerror = event => reject(new Error(event.message || 'Brotli decoder failed'));
      worker.onmessageerror = () => reject(new Error('Cannot read decoder output'));
      worker.postMessage(compressed, [compressed]);
      return await promise;
    } finally {
      signal.removeEventListener('abort', abort);
      worker.terminate();
    }
  }

  async function download() {
    const compressed = await readPackage(controller.signal);
    if (failed) return;
    phase = 'decode';
    progress.value = progress.max;
    message.textContent = localize('Preparing engine…', '正在解压内核…');
    let decoder;
    try {
      decoder = new DecompressionStream('brotli');
    } catch {
      const wasm = await decodeInWorker(compressed, controller.signal);
      return new Blob([wasm], {type: 'application/wasm'});
    }
    const stream = new Blob([compressed]).stream().pipeThrough(decoder);
    return new Response(stream, {headers: {'Content-Type': 'application/wasm'}}).blob();
  }

  async function start() {
    let wasm;
    advanced();
    try {
      const sdk = import('./' + runtime + 'rechrom.js').catch(error => failure(error, 'sdk'));
      const [host, binary] = await Promise.all([sdk, download()]);
      if (failed) return;
      phase = 'boot';
      advanced();
      wasm = URL.createObjectURL(binary);
      message.textContent = localize('Starting Rechrom…', '正在启动 Rechrom…');
      // The first frame can be a blank tab. The Web SDK has no document
      // paint callback, so sample a small thumbnail below the tab strip.
      function waitForPage() {
        if (failed) return;
        phase = 'page';
        advanced();
        const ctx = document.createElement('canvas').getContext('2d', {willReadFrequently: true});
        // Keep the startup timeout active until there is something to show.
        function check() {
          if (failed) return;
          const {width, height} = canvas;
          if (!browser || !width || !height) return setTimeout(check, 100);
          if (ctx) {
            ctx.drawImage(canvas, 0, height * 0.32, width, height * 0.55, 0, 0, 48, 24);
            const pixels = ctx.getImageData(0, 0, 48, 24).data;
            let ink = 0;
            for (let i = 0; i < pixels.length; i += 4) {
              if (pixels[i] < 180 && pixels[i + 3] > 0) ink++;
            }
            if (ink < 5) return setTimeout(check, 100);
          }
          opened = true;
          phase = 'running';
          stopLoading();
          shell.classList.add('ready');
          home.hidden = false;
          devtools.hidden = !browser.installDevTools;
          if (browser.openMemory) {
            memory.hidden = false;
            const timer = setInterval(refreshMemory, 2000);
            controller.signal.addEventListener('abort', () => clearInterval(timer), {once: true});
            document.addEventListener('visibilitychange', refreshMemory, {signal: controller.signal});
            refreshMemory();
          }
          select('.loading').hidden = true;
          expand.hidden = !document.fullscreenEnabled;
        }
        message.textContent = localize('Opening the first tab…', '正在打开首页…');
        check();
      }
      // Let the SDK reserve its default heap before spawning Workers. A
      // small override forces repeated shared memory growth during paint.
      browser = await host.createBrowser({
        canvas, wasm, transport, url: startURL,
        // Start a second renderer on demand so the next tab can run
        // while its neighbour is executing a long synchronous script.
        mainThreadPolicy: 2,
        onFirstFrame: waitForPage, onBrowserMessage, onMemoryUsage: showMemory,
        onError: failure,
      });
      if (failed) browser.dispose();
    } catch (error) {
      failure(error);
    } finally {
      if (wasm) URL.revokeObjectURL(wasm);
    }
  }
  window.addEventListener('pagehide', event => {
    if (event.persisted) return;
    failed = true;
    stopLoading();
    controller.abort();
    browser?.dispose();
  });
  start();
}

// Same per-hop transport as examples/browser-in-browser/proxy.mjs. Open a
// short-lived session only on the first external request, without heartbeats.
function createRelay() {
  // Only guest fields enter the envelope. The Worker enforces the same boundary.
  const send = new Set(['accept', 'accept-language', 'user-agent', 'range', 'if-none-match',
    'if-modified-since', 'cookie', 'content-type', 'content-encoding', 'origin', 'referer', 'cache-control',
    'access-control-request-method', 'access-control-request-headers']);
  const options = {mode: 'same-origin', credentials: 'omit', redirect: 'error',
    referrerPolicy: 'same-origin', cache: 'no-store'};
  let opening;
  let closed = false;
  async function open() {
    const response = await fetch('/proxy/session', {
      ...options, method: 'POST', signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error('Relay session failed (' + response.status + ')');
    return response.json();
  }
  function session() {
    if (!opening) {
      opening = open().catch(error => {
        opening = undefined;
        throw error;
      });
    }
    return opening;
  }
  return {
    async start({method, url, headers, body, signal}) {
      if (!['GET', 'HEAD', 'POST', 'OPTIONS'].includes(method)) throw new TypeError('Unsupported method');
      if (body?.byteLength && (method !== 'POST' || body.byteLength > 8 * 1024 * 1024)) {
        throw new TypeError('Unsupported upload');
      }
      const fields = headers.filter(([name]) => send.has(name.toLowerCase()));
      const exchange = btoa(JSON.stringify({method, url, headers: fields}));
      if (exchange.length > 32768) throw new TypeError('Request headers too large');
      for (let attempt = 0; attempt < 2; attempt++) {
        if (closed) throw new Error('Relay closed');
        signal.throwIfAborted();
        const pending = session();
        const {token} = await pending;
        if (closed) throw new Error('Relay closed');
        const response = await fetch('/proxy/exchange', {
          ...options, method: 'POST', signal, body: body?.byteLength ? body : undefined,
          headers: {'X-Rechrom-Session': token, 'X-Rechrom-Exchange': exchange},
        });
        // Only a rejected lease is retryable. The Worker returns upstream
        // statuses inside a 200 envelope, including a site's own 410.
        if (response.status === 410 && response.headers.get('X-Rechrom-Error') === 'lease-expired') {
          if (opening === pending) opening = undefined;
          continue;
        }
        const encoded = response.headers.get('X-Rechrom-Exchange');
        if (!response.ok || !encoded) throw new Error('Relay exchange failed (' + response.status + ')');
        const head = JSON.parse(atob(encoded));
        return {status: head.status, statusText: head.statusText, headers: head.headers, body: response.body};
      }
      throw new Error('Relay session expired');
    },
    close() {
      if (closed) return;
      closed = true;
      if (opening) opening.then(({token}) => fetch('/proxy/session', {
        ...options, method: 'DELETE', keepalive: true, headers: {'X-Rechrom-Session': token},
      })).catch(() => {});
    },
  };
}
