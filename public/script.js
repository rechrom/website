'use strict';

let browser;
if (shouldEmbed(window)) mountBrowser();

function mountBrowser() {
  const shell = document.createElement('div');
  document.body.prepend(shell);
  const root = shell.attachShadow({mode: 'open'});
  root.append(document.getElementById('browser-ui').content.cloneNode(true));
  const select = selector => root.querySelector(selector);
  const runtime = document.querySelector('[data-runtime]').getAttribute('data-runtime');
  const canvas = select('canvas');
  const progress = select('progress');
  const message = select('output');
  const bytes = select('#bytes');
  const home = select('#home');
  const expand = select('#expand');
  const dialog = select('dialog');
  const chinese = navigator.language.startsWith('zh');
  const localize = (en, zh) => chinese ? zh : en;
  if (chinese) {
    message.lang = 'zh-CN';
    message.textContent = '正在下载浏览器内核…';
    select('#retry').textContent = '重试';
    select('#overview').textContent = '查看产品介绍';
  }
  const startURL = location.href;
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
    deadline = setTimeout(() => failure(new Error('Startup timed out')), 120000);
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

  select('#about').onclick = () => dialog.showModal();
  select('#retry').onclick = () => location.reload();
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

  function failure(error) {
    if (failed) return;
    failed = true;
    stopLoading();
    controller.abort();
    browser?.dispose();
    if (document.fullscreenElement) document.exitFullscreen();
    console.warn('Rechrom Web', error);
    shell.classList.remove('ready');
    home.hidden = expand.hidden = progress.hidden = true;
    bytes.textContent = '';
    const reason = String(error);
    if (/memory access out of bounds|out of bounds memory|out of memory|memory allocation/i.test(reason)) {
      message.textContent = localize('Rechrom hit a memory error.', 'Rechrom 遇到内存错误。');
    } else if (/timed out/i.test(reason)) {
      message.textContent = localize('Loading timed out.', '加载超时。');
    } else if (opened) {
      message.textContent = localize('Rechrom stopped unexpectedly.', 'Rechrom 意外停止。');
    } else {
      message.textContent = localize('Couldn’t start Rechrom.', 'Rechrom 启动失败。');
    }
    overview.hidden = false;
    select('#retry').hidden = false;
    select('.loading').hidden = false;
  }

  async function download(signal) {
    const response = await fetch(runtime + 'rechrom.bin', { signal });
    if (!response.ok) throw new Error('Engine download failed (' + response.status + ')');
    const size = Number(response.headers.get('content-length'));
    const reader = response.body.getReader();
    const chunks = [];
    let received = 0;
    message.textContent = localize('Loading engine…', '正在下载浏览器内核…');
    if (size) progress.max = size;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      advanced();
      if (size) progress.value = received;
      const amount = (received / 1e6).toFixed(2);
      bytes.textContent = size ? amount + ' / ' + (size / 1e6).toFixed(2) + ' MB' : amount + ' MB';
    }
    progress.value = progress.max;
    message.textContent = localize('Preparing engine…', '正在解压内核…');
    const compressed = new Blob(chunks);
    let decoder;
    try {
      decoder = new DecompressionStream('brotli');
    } catch {
      // Many hosts support Brotli over HTTP but not DecompressionStream.
      const brotli = await import('./' + runtime + 'brotli_dec_wasm.js');
      await brotli.default();
      const wasm = brotli.decompress(new Uint8Array(await compressed.arrayBuffer()));
      return new Blob([wasm], {type: 'application/wasm'});
    }
    const stream = compressed.stream().pipeThrough(decoder);
    return new Response(stream, {headers: {'Content-Type': 'application/wasm'}}).blob();
  }

  async function start() {
    let wasm;
    advanced();
    try {
      const [{ createBrowser }, binary] = await Promise.all([import('./' + runtime + 'rechrom.js'), download(controller.signal)]);
      if (failed) return;
      advanced();
      wasm = URL.createObjectURL(binary);
      message.textContent = localize('Starting Rechrom…', '正在启动 Rechrom…');
      // The first frame can be a blank tab. The Web SDK has no document
      // paint callback, so sample a small thumbnail below the tab strip.
      function waitForPage() {
        if (failed) return;
        advanced();
        const ctx = document.createElement('canvas').getContext('2d', {willReadFrequently: true});
        // Keep the startup timeout active until there is something to show.
        function check() {
          if (failed) return;
          const {width, height} = canvas;
          if (!width || !height) return setTimeout(check, 100);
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
          stopLoading();
          shell.classList.add('ready');
          home.hidden = false;
          select('.loading').hidden = true;
          expand.hidden = !document.fullscreenEnabled;
        }
        message.textContent = localize('Opening the first tab…', '正在打开首页…');
        check();
      }
      // Let the SDK reserve its default heap before spawning Workers. A
      // small override forces repeated shared memory growth during paint.
      browser = await createBrowser({
        canvas, wasm, transport, url: startURL,
        onFirstFrame: waitForPage,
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
    if (!event.persisted) browser?.dispose();
  });
  start();
}

// Same per-hop transport as examples/browser-in-browser/proxy.mjs. Open a
// short-lived session only on the first external request, without heartbeats.
function createRelay() {
  // Only guest fields enter the envelope. The Worker enforces the same boundary.
  const send = new Set(['accept', 'accept-language', 'user-agent', 'range', 'if-none-match',
    'if-modified-since', 'cookie', 'content-type', 'origin', 'referer', 'cache-control',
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
