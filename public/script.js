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

  const outside = select('#outside');
  const link = select('#outside a');
  const dismiss = select('#outside button');
  link.textContent = localize('Open in a new tab ↗', '在新标签页打开 ↗');
  dismiss.setAttribute('aria-label', localize('Dismiss', '关闭'));
  dismiss.onclick = () => { outside.hidden = true; };
  let navigation = 0;
  const transport = {
    async start({ url, method, headers, signal }) {
      const target = new URL(url);
      const documentRequest = headers.some(([name, value]) =>
        name.toLowerCase() === 'sec-fetch-dest' && value === 'document');
      if (documentRequest) {
        navigation++;
        outside.hidden = true;
        link.removeAttribute('href');
      }
      const current = navigation;
      if (!['https:', 'http:'].includes(target.protocol) || target.username || target.password ||
          (method !== 'GET' && method !== 'HEAD')) throw new TypeError('Expected a public page');

      try {
        // The outer browser owns credentials and CORS. Never expose a redirected
        // response to the guest under the original URL's security origin.
        return await fetch(target, {
          method, signal, mode: 'cors', credentials: 'omit', redirect: 'error',
          referrerPolicy: 'no-referrer',
          headers: headers.filter(([name]) => name.toLowerCase() === 'accept'),
        });
      } catch (error) {
        if (documentRequest && current === navigation && !signal.aborted && target.origin !== location.origin) {
          select('#outside span').textContent = localize(
            'Rechrom Web couldn’t load ' + target.host + '.', 'Rechrom Web 无法直接加载 ' + target.host + '。');
          link.href = target.href;
          outside.hidden = false;
        }
        throw error;
      }
    },
  };

  select('#about').onclick = () => dialog.showModal();
  select('#retry').onclick = () => location.reload();
  select('#overview').onclick = () => {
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
    browser?.dispose();
    if (document.fullscreenElement) document.exitFullscreen();
    console.warn('Rechrom Web', error);
    shell.classList.remove('ready');
    home.hidden = expand.hidden = progress.hidden = true;
    bytes.textContent = '';
    message.textContent = localize('Couldn’t start Rechrom.', 'Rechrom 启动失败。');
    select('#overview').hidden = false;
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
    const controller = new AbortController();
    const deadline = setTimeout(() => {
      controller.abort();
      failure(new Error('Startup timed out'));
    }, 120000);
    try {
      const [{ createBrowser }, binary] = await Promise.all([import('./' + runtime + 'rechrom.js'), download(controller.signal)]);
      if (failed) return;
      wasm = URL.createObjectURL(binary);
      message.textContent = localize('Starting Rechrom…', '正在启动 Rechrom…');
      // The first frame can be a blank tab. The Web SDK has no document
      // paint callback, so sample a small thumbnail below the tab strip.
      function waitForPage() {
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
          clearTimeout(deadline);
          shell.classList.add('ready');
          home.hidden = false;
          select('.loading').hidden = true;
          expand.hidden = !document.fullscreenEnabled;
        }
        message.textContent = localize('Opening the first tab…', '正在打开首页…');
        check();
      }
      browser = await createBrowser({
        canvas, wasm, transport, url: startURL, initialHeapMiB: 64,
        onFirstFrame: waitForPage,
        onError: failure,
      });
      if (failed) browser.dispose();
    } catch (error) {
      clearTimeout(deadline);
      controller.abort();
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
