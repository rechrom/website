// pack-web.mjs places this module beside the matching decoder.
import init, { decompress } from './brotli_dec_wasm.js';

self.onmessage = async ({ data }) => {
  try {
    await init();
    const wasm = decompress(new Uint8Array(data));
    self.postMessage(wasm, [wasm.buffer]);
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
