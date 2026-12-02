import { inflateSync } from "node:zlib";

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

// Decodes 8-bit RGBA or RGB PNGs (what Chrome's encoder produces).
export function decodePng(buf) {
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 4;
  const idats = [];
  while (offset < buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.toString("ascii", offset + 4, offset + 8);
    const data = buf.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      channels = data[9] === 2 ? 3 : 4;
    } else if (type === "IDAT") idats.push(data);
    else if (type === "IEND") break;
    offset += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(idats));
  const stride = width * channels;
  const rows = Buffer.alloc(height * stride);
  let src = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[src++];
    const row = rows.subarray(y * stride, (y + 1) * stride);
    const prev = y === 0 ? Buffer.alloc(stride) : rows.subarray((y - 1) * stride, y * stride);
    for (let i = 0; i < stride; i++) {
      const value = raw[src++];
      const left = i >= channels ? row[i - channels] : 0;
      const up = prev[i];
      const upLeft = i >= channels ? prev[i - channels] : 0;
      if (filter === 0) row[i] = value;
      else if (filter === 1) row[i] = (value + left) & 255;
      else if (filter === 2) row[i] = (value + up) & 255;
      else if (filter === 3) row[i] = (value + ((left + up) >> 1)) & 255;
      else row[i] = (value + paeth(left, up, upLeft)) & 255;
    }
  }
  const data = Buffer.alloc(width * height * 4, 255);
  for (let i = 0, j = 0; i < width * height; i++, j += channels) {
    data[i * 4] = rows[j];
    data[i * 4 + 1] = rows[j + 1];
    data[i * 4 + 2] = rows[j + 2];
    if (channels === 4) data[i * 4 + 3] = rows[j + 3];
  }
  return { width, height, data };
}

export function pixel(png, x, y) {
  const i = (y * png.width + x) * 4;
  return [png.data[i], png.data[i + 1], png.data[i + 2], png.data[i + 3]];
}

export function near(actual, expected, slack = 16) {
  return expected.every((channel, i) => Math.abs(actual[i] - channel) <= slack);
}

export function countNear(png, rgb, slack = 16) {
  let count = 0;
  for (let i = 0; i < png.width * png.height; i++) {
    const o = i * 4;
    if (Math.abs(png.data[o] - rgb[0]) <= slack && Math.abs(png.data[o + 1] - rgb[1]) <= slack &&
        Math.abs(png.data[o + 2] - rgb[2]) <= slack) count++;
  }
  return count;
}
