// Trình tạo mã QR chuẩn ISO/IEC 18004 (Byte mode, ECC Level M, Version 1–8) không cần thư viện ngoài.
const VERSION_TABLE = [
  null,
  { size: 21, align: [], blocks: [[1, 16, 10]] },
  { size: 25, align: [6, 18], blocks: [[1, 28, 16]] },
  { size: 29, align: [6, 22], blocks: [[1, 44, 26]] },
  { size: 33, align: [6, 26], blocks: [[2, 32, 18]] },
  { size: 37, align: [6, 30], blocks: [[2, 43, 24]] },
  { size: 41, align: [6, 34], blocks: [[4, 27, 16]] },
  { size: 45, align: [6, 22, 38], blocks: [[4, 31, 18]] },
  { size: 49, align: [6, 24, 42], blocks: [[2, 38, 22], [2, 39, 22]] }
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGenerator(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecLen) {
  const gen = rsGenerator(ecLen);
  const msg = new Uint8Array(data.length + ecLen);
  msg.set(data);
  for (let i = 0; i < data.length; i++) {
    const coef = msg[i];
    if (coef !== 0) {
      for (let j = 1; j < gen.length; j++) {
        msg[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return msg.slice(data.length);
}

function formatBits(maskIdx) {
  const data = (0b00 << 3) | maskIdx; // ECC Level M = 00
  let rem = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function versionBits(version) {
  let rem = version << 12;
  for (let i = 17; i >= 12; i--) {
    if ((rem >> i) & 1) rem ^= 0x1f25 << (i - 12);
  }
  return (version << 12) | rem;
}

function createMatrix(text) {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  let totalDataBytes = 0;
  while (version < VERSION_TABLE.length) {
    const info = VERSION_TABLE[version];
    totalDataBytes = info.blocks.reduce((sum, [cnt, dc]) => sum + cnt * dc, 0);
    if (bytes.length <= totalDataBytes - 2) break;
    version++;
  }
  if (version >= VERSION_TABLE.length) {
    throw new Error('Nội dung quá dài cho mã QR.');
  }

  const info = VERSION_TABLE[version];
  const size = info.size;

  // Mã hoá bit stream (Mode 0100 + 8-bit length + bytes)
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = totalDataBytes * 8;
  pushBits(0, Math.min(4, maxBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i + j];
    dataBytes.push(val);
  }
  const padBytes = [0xec, 0x11];
  for (let p = 0; dataBytes.length < totalDataBytes; p++) {
    dataBytes.push(padBytes[p % 2]);
  }

  // Chia khối & tính ECC
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (const [count, dc, ec] of info.blocks) {
    for (let b = 0; b < count; b++) {
      const slice = Uint8Array.from(dataBytes.slice(offset, offset + dc));
      offset += dc;
      dataBlocks.push(slice);
      ecBlocks.push(rsRemainder(slice, ec));
    }
  }

  const codewords = [];
  const maxDc = Math.max(...dataBlocks.map((b) => b.length));
  for (let i = 0; i < maxDc; i++) {
    for (const blk of dataBlocks) if (i < blk.length) codewords.push(blk[i]);
  }
  const maxEc = Math.max(...ecBlocks.map((b) => b.length));
  for (let i = 0; i < maxEc; i++) {
    for (const blk of ecBlocks) if (i < blk.length) codewords.push(blk[i]);
  }

  const grid = Array.from({ length: size }, () => new Int8Array(size));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));
  const setModule = (r, c, dark) => {
    grid[r][c] = dark ? 1 : 0;
    reserved[r][c] = 1;
  };

  const drawFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inBorder = dr === -1 || dr === 7 || dc === -1 || dc === 7;
        const dark = !inBorder && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setModule(r, c, dark);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setModule(6, i, i % 2 === 0);
    setModule(i, 6, i % 2 === 0);
  }
  setModule(size - 8, 8, true);

  for (const ar of info.align) {
    for (const ac of info.align) {
      const inTopLeft = ar <= 8 && ac <= 8;
      const inTopRight = ar <= 8 && ac >= size - 9;
      const inBottomLeft = ar >= size - 9 && ac <= 8;
      if (inTopLeft || inTopRight || inBottomLeft) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
          setModule(ar + dr, ac + dc, dark);
        }
      }
    }
  }

  // Đặt chỗ Format & Version info
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      reserved[8][i] = 1;
      reserved[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = 1;
    if (i < 7) reserved[size - 1 - i][8] = 1;
  }
  if (version >= 7) {
    const vBits = versionBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = (vBits >> i) & 1;
      const r = Math.floor(i / 3);
      const c = size - 11 + (i % 3);
      setModule(r, c, bit === 1);
      setModule(c, r, bit === 1);
    }
  }

  // Đổ dữ liệu zig-zag
  const allBits = [];
  for (const cw of codewords) {
    for (let i = 7; i >= 0; i--) allBits.push((cw >> i) & 1);
  }
  let bitIdx = 0;
  let up = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = up ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (!reserved[r][c]) {
          grid[r][c] = bitIdx < allBits.length ? allBits[bitIdx++] : 0;
        }
      }
    }
    up = !up;
  }

  // Chọn mask tốt nhất (0..7)
  const maskFns = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
  ];

  let bestGrid = null;
  let bestScore = Infinity;

  for (let m = 0; m < 8; m++) {
    const candidate = grid.map((row) => new Int8Array(row));
    const fn = maskFns[m];
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!reserved[r][c] && fn(r, c)) {
          candidate[r][c] ^= 1;
        }
      }
    }
    const fmt = formatBits(m);
    for (let i = 0; i <= 5; i++) candidate[8][i] = (fmt >> (14 - i)) & 1;
    candidate[8][7] = (fmt >> 8) & 1;
    candidate[8][8] = (fmt >> 7) & 1;
    candidate[7][8] = (fmt >> 6) & 1;
    for (let i = 9; i < 15; i++) candidate[14 - i][8] = (fmt >> (14 - i)) & 1;

    for (let i = 0; i < 8; i++) candidate[8][size - 1 - i] = (fmt >> i) & 1;
    for (let i = 0; i < 7; i++) candidate[size - 1 - i][8] = (fmt >> (14 - i)) & 1;

    // Đánh giá điểm phạt chuẩn QR (run lengths + 2x2)
    let score = 0;
    for (let r = 0; r < size; r++) {
      let run = 1;
      for (let c = 1; c < size; c++) {
        if (candidate[r][c] === candidate[r][c - 1]) run++;
        else { if (run >= 5) score += 3 + (run - 5); run = 1; }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    for (let c = 0; c < size; c++) {
      let run = 1;
      for (let r = 1; r < size; r++) {
        if (candidate[r][c] === candidate[r - 1][c]) run++;
        else { if (run >= 5) score += 3 + (run - 5); run = 1; }
      }
      if (run >= 5) score += 3 + (run - 5);
    }
    for (let r = 0; r < size - 1; r++) {
      for (let c = 0; c < size - 1; c++) {
        const v = candidate[r][c];
        if (v === candidate[r][c + 1] && v === candidate[r + 1][c] && v === candidate[r + 1][c + 1]) {
          score += 3;
        }
      }
    }
    if (score < bestScore) {
      bestScore = score;
      bestGrid = candidate;
    }
  }

  return bestGrid;
}

/**
 * Vẽ thẻ ảnh QR mời vào nhóm lên canvas (nền trắng, mã QR chuẩn dễ quét + tên nhóm & mã mời).
 */
export function renderGroupQrCard(canvas, { url, groupName = 'Lịch Nhóm', inviteCode = '' }) {
  if (!canvas || !url) return;
  const matrix = createMatrix(url);
  const size = matrix.length;
  const quiet = 4;
  const cell = Math.max(6, Math.floor(320 / (size + quiet * 2)));
  const qrPx = (size + quiet * 2) * cell;
  const pad = 24;
  const width = qrPx + pad * 2;
  const footerH = 74;
  const height = qrPx + pad + footerH;

  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  // Nền trắng sạch giúp máy quét QR nhận diện cực nhanh
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = '#111827';
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (matrix[r][c]) {
        ctx.fillRect(pad + (c + quiet) * cell, pad + (r + quiet) * cell, cell, cell);
      }
    }
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#111827';
  ctx.font = '700 17px system-ui, -apple-system, sans-serif';
  let title = (groupName || 'Lịch Nhóm').trim();
  const maxTextW = width - 32;
  while (title.length > 3 && ctx.measureText(title).width > maxTextW) {
    title = title.slice(0, -2) + '…';
  }
  ctx.fillText(title, width / 2, qrPx + pad + 26);

  ctx.fillStyle = '#be185d';
  ctx.font = '700 14px system-ui, -apple-system, sans-serif';
  ctx.fillText(`Quét QR để vào nhóm · ${inviteCode}`, width / 2, qrPx + pad + 52);
  ctx.textAlign = 'left';
}
