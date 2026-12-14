// Fallback reader for uncompressed WAV and AIFF/AIFC files, used when the browser's own
// decoder can't open them (Chrome and Edge don't read AIFF; some WAV variants trip up browsers).
// Returns { sampleRate, channels: [Float32Array, ...] } or throws.

export function decodePcm(arrayBuffer) {
  const v = new DataView(arrayBuffer);
  const tag = (o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  if (v.byteLength < 12) throw new Error("file too short");
  if (tag(0) === "RIFF" && tag(8) === "WAVE") return wav(v, tag);
  if (tag(0) === "FORM" && (tag(8) === "AIFF" || tag(8) === "AIFC")) return aiff(v, tag, tag(8) === "AIFC");
  throw new Error("not WAV or AIFF");
}

function wav(v, tag) {
  let fmt = null, data = null, o = 12;
  while (o + 8 <= v.byteLength) {
    const id = tag(o), size = v.getUint32(o + 4, true), body = o + 8;
    if (id === "fmt ") {
      let format = v.getUint16(body, true);
      const bits = v.getUint16(body + 14, true);
      if (format === 0xfffe && size >= 26) format = v.getUint16(body + 24, true);   // WAVE_FORMAT_EXTENSIBLE
      fmt = { format, channels: v.getUint16(body + 2, true), rate: v.getUint32(body + 4, true), bits };
    } else if (id === "data") {
      data = { start: body, size: Math.min(size, v.byteLength - body) };
    }
    o = body + size + (size & 1);
  }
  if (!fmt || !data) throw new Error("WAV missing fmt or data");
  const float = fmt.format === 3;
  if (!float && fmt.format !== 1) throw new Error("compressed WAV not supported");
  return read(v, data.start, data.size, fmt.channels, fmt.bits, fmt.rate, true, float);
}

function aiff(v, tag, isC) {
  let comm = null, ssnd = null, o = 12;
  while (o + 8 <= v.byteLength) {
    const id = tag(o), size = v.getUint32(o + 4, false), body = o + 8;
    if (id === "COMM") {
      const c = { channels: v.getInt16(body), frames: v.getUint32(body + 2), bits: v.getInt16(body + 6), rate: ext80(v, body + 8), little: false, float: false };
      if (isC && size >= 22) {
        const comp = tag(body + 18);
        if (comp === "sowt") c.little = true;
        else if (comp === "fl32" || comp === "FL32") { c.float = true; c.bits = 32; }
        else if (comp === "fl64" || comp === "FL64") { c.float = true; c.bits = 64; }
        else if (comp !== "NONE" && comp !== "twos") throw new Error(`compressed AIFF (${comp}) not supported`);
      }
      comm = c;
    } else if (id === "SSND") {
      const offset = v.getUint32(body);
      ssnd = { start: body + 8 + offset, size: Math.min(size - 8 - offset, v.byteLength - body - 8 - offset) };
    }
    o = body + size + (size & 1);
  }
  if (!comm || !ssnd) throw new Error("AIFF missing COMM or SSND");
  const bytes = Math.min(ssnd.size, comm.frames * comm.channels * Math.ceil(comm.bits / 8));
  return read(v, ssnd.start, bytes, comm.channels, comm.bits, comm.rate, comm.little, comm.float);
}

// 80-bit IEEE extended (AIFF sample rate)
function ext80(v, o) {
  const exp = v.getUint16(o) & 0x7fff, hi = v.getUint32(o + 2), lo = v.getUint32(o + 6);
  if (!exp && !hi && !lo) return 0;
  return (hi * 2 ** -31 + lo * 2 ** -63) * 2 ** (exp - 16383);
}

function read(v, start, size, nch, bits, rate, little, float) {
  const bps = Math.ceil(bits / 8), frames = Math.floor(size / (bps * nch));
  if (!nch || !frames || !rate) throw new Error("empty audio");
  const ch = Array.from({ length: nch }, () => new Float32Array(frames));
  for (let i = 0, o = start; i < frames; i++) {
    for (let c = 0; c < nch; c++, o += bps) {
      let s;
      if (float) s = bps === 8 ? v.getFloat64(o, little) : v.getFloat32(o, little);
      else if (bps === 1) s = little ? (v.getUint8(o) - 128) / 128 : v.getInt8(o) / 128;   // WAV 8-bit is unsigned
      else if (bps === 2) s = v.getInt16(o, little) / 32768;
      else if (bps === 3) {
        const b0 = v.getUint8(o), b1 = v.getUint8(o + 1), b2 = v.getUint8(o + 2);
        let x = little ? (b2 << 16) | (b1 << 8) | b0 : (b0 << 16) | (b1 << 8) | b2;
        if (x & 0x800000) x -= 0x1000000;
        s = x / 8388608;
      } else s = v.getInt32(o, little) / 2147483648;
      ch[c][i] = s;
    }
  }
  return { sampleRate: rate, channels: ch };
}
