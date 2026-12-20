/**
 * Ensures a stream exposes a Node-compatible destroy().
 *
 * The browser bundle resolves `node:stream` through
 * @esbuild-plugins/node-modules-polyfill, whose readable-stream implementation
 * predates `destroy()`. Calling it there throws "destroy is not a function",
 * which aborts connection error handling before it can report the failure.
 *
 * @param {import('node:stream').Duplex} stream - Stream that may lack destroy()
 * @param {(error?: Error) => void} [teardown] - Releases underlying resources
 * @returns {import('node:stream').Duplex} The same stream
 */
export default function ensureDestroy(stream, teardown = () => {/* empty */}) {
  if (typeof stream.destroy === 'function') return stream;

  stream.destroy = (error) => {
    if (stream.destroyed) return stream;
    stream.destroyed = true;
    teardown(error);
    process.nextTick(() => {
      // Avoid an uncaught 'error' once handshake listeners have been removed.
      if (error && stream.listeners('error').length > 0) {
        stream.emit('error', error);
      }
      stream.emit('close');
    });
    return stream;
  };
  return stream;
}
