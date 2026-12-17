'use strict';
// Test-only acknowledgement barrier. It never creates an event or quiet fact.
function holdOriginalRead(stream) {
  const emit = stream.emit.bind(stream), queued = [];
  let released = false, bytes = 0;
  stream.emit = (event, ...args) => {
    if (!released && ['data', 'end', 'close'].includes(event)) {
      if (event === 'data') {
        if (!Buffer.isBuffer(args[0])) throw Error('READ_BARRIER_CHUNK');
        bytes += args[0].length;
      }
      if (bytes > 262144 || queued.length >= 1024) throw Error('READ_BARRIER_BOUND');
      queued.push([event, args]); return true;
    }
    return emit(event, ...args);
  };
  return Object.freeze({
    get pendingBytes() { return bytes; },
    release() {
      if (released) throw Error('READ_BARRIER_REPLAY');
      released = true;
      for (const [event, args] of queued) emit(event, ...args);
      queued.length = 0;
    },
  });
}
module.exports = { holdOriginalRead };
