const fs = require('node:fs');
const path = require('node:path');

function detect(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png';
  if (bytes.length >= 12 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  if (bytes.length >= 12 && bytes.toString('latin1', 4, 8) === 'ftyp') return 'heic/' + bytes.toString('latin1', 8, 12);
  return 'unknown';
}

function jpegSize(buf) {
  let offset = 2;
  while (offset < buf.length - 8) {
    if (buf[offset] !== 0xff) { offset++; continue; }
    const marker = buf[offset + 1];
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { offset += 2; continue; }
    const length = buf.readUInt16BE(offset + 2);
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      return { height: buf.readUInt16BE(offset + 5), width: buf.readUInt16BE(offset + 7) };
    }
    if (marker === 0xda) break;
    offset += 2 + length;
  }
  return undefined;
}

const dir = 'D:/无人机demo/Neo2/entry/src/main/resources/rawfile/circle';
for (const name of fs.readdirSync(dir).sort()) {
  const file = path.join(dir, name);
  const buf = fs.readFileSync(file);
  const format = detect(buf);
  const size = format === 'jpeg' ? jpegSize(buf) : undefined;
  const tail = buf.slice(-2).toString('hex');
  const longest = size ? Math.max(size.width, size.height) : 0;
  const scale = size ? Math.min(1, 1024 / longest) : 0;
  console.log(`${name.padEnd(14)} ${format.padEnd(10)} ${String(buf.length).padStart(7)}B ` +
    `${size ? `${size.width}x${size.height}` : 'size?'} tail=${tail} ` +
    `${size ? `-> ${Math.floor(size.width * scale)}x${Math.floor(size.height * scale)}` : ''}`);
}
console.log(`\nsource limit 8MB, packed limit 750KB @ longest edge 1024`);
