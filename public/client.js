'use strict';

// A presentation hint, never an authentication or authorization check.
// A complete product token avoids matching other apps with similar names.
function isRechrom(client) {
  if (/(?:^|\s)Rechrom\/\d+(?:\.\d+)*(?=\s|$)/i.test(client.userAgent)) return true;
  const data = client.userAgentData;
  return !!(data && Array.isArray(data.brands) && data.brands.some(item => item.brand === 'Rechrom'));
}

// Do this check before loading the host SDK or fetching a Wasm module.
function shouldEmbed(host) {
  return !isRechrom(host.navigator) &&
    !!(host.crossOriginIsolated && host.SharedArrayBuffer && host.Worker &&
       host.WebAssembly && host.WebAssembly.compileStreaming &&
       host.Promise.withResolvers);
}

// Decide before first paint. The URL is identical in the host and guest.
if (typeof document !== 'undefined' && shouldEmbed(window)) {
  document.documentElement.classList.add('embed');
}
