/** The production build emits losslessly gzip-packed region cores. Keep the original GLBs
 * available to standalone tools, development servers and browsers without stream decompression. */
export const packedWorldCores = !!import.meta.env?.PROD && typeof DecompressionStream === 'function';

/** Timeout measures network inactivity. A continuous download on a slow connection can finish. */
export async function readWorldAsset(url: string, signal?: AbortSignal, packed = false) {
  const network = new AbortController();
  const cancel = () => network.abort(signal?.reason);
  signal?.throwIfAborted();
  signal?.addEventListener('abort', cancel, { once: true });
  let deadline: ReturnType<typeof setTimeout>;
  const touch = () => {
    clearTimeout(deadline);
    deadline = setTimeout(() => network.abort(new DOMException('Asset transfer timed out', 'TimeoutError')), 45_000);
  };
  touch();
  try {
    const response = await fetch(url, { signal: network.signal });
    if (!response.ok || !response.body) throw Error(`Asset HTTP ${response.status}`);
    const active = typeof TransformStream === 'undefined' ? response.body : response.body.pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
      transform(chunk, controller) { touch(); controller.enqueue(chunk); },
    }));
    const body = packed ? active.pipeThrough(new DecompressionStream('gzip')) : active;
    return await new Response(body).arrayBuffer();
  } finally {
    clearTimeout(deadline!);
    signal?.removeEventListener('abort', cancel);
  }
}

/** Keep authored ordering for layout merging and terrain seams while limiting concurrent GLB decodes. */
export async function loadWorldBatch<T, U>(items: readonly T[], load: (item: T) => Promise<U>, slots = 3) {
  const result = new Array<U>(items.length);
  let next = 0, failed = false;
  const work = async () => {
    while (!failed && next < items.length) {
      const index = next++;
      try { result[index] = await load(items[index]); }
      catch (error) { failed = true; throw error; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(slots, items.length) }, work));
  return result;
}

export function yieldWorldWork() {
  const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
  return scheduler?.yield?.() ?? new Promise<void>(resolve => setTimeout(resolve, 0));
}
