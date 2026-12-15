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
export function renderGroupQrCard(canvas, {
  url,
  groupName = 'Lịch Nhóm',
  inviteCode = '',
  groupAvatarUrl = '',
  groupColor = '#db2777',
  groupIcon = ''
}) {
  if (!canvas || !url) return Promise.resolve();
  const matrix = createMatrix(url);
  const size = matrix.length;
  const quiet = 4;
  const cell = Math.max(6, Math.floor(320 / (size + quiet * 2)));
  const qrPx = (size + quiet * 2) * cell;
  const pad = 24;
  const headerH = 54;
  const width = qrPx + pad * 2;
  const footerH = 74;
  const height = headerH + qrPx + pad + footerH;

  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  const paintBase = (avatarImg = null) => {
    // Nền trắng sạch giúp máy quét QR nhận diện cực nhanh
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);

    // Thanh tiêu đề thương hiệu nhóm ở trên mã QR
    const cleanTitle = (groupName || 'Lịch Nhóm').trim();
    const avSize = 36;
    const avY = 14 + avSize / 2;
    ctx.font = '700 17px system-ui, -apple-system, sans-serif';
    let headTitle = cleanTitle;
    const maxHeadW = width - 84;
    while (headTitle.length > 3 && ctx.measureText(headTitle).width > maxHeadW) {
      headTitle = headTitle.slice(0, -2) + '…';
    }
    const textW = ctx.measureText(headTitle).width;
    const totalW = avSize + 10 + textW;
    const startX = Math.max(16, (width - totalW) / 2);
    const avCx = startX + avSize / 2;

    ctx.save();
    ctx.beginPath();
    ctx.arc(avCx, avY, avSize / 2, 0, Math.PI * 2);
    ctx.closePath();
    ctx.clip();
    if (avatarImg) {
      ctx.drawImage(avatarImg, startX, 14, avSize, avSize);
    } else {
      ctx.fillStyle = groupColor || '#db2777';
      ctx.fillRect(startX, 14, avSize, avSize);
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = groupIcon ? '18px system-ui, Apple Color Emoji, Segoe UI Emoji, sans-serif' : '700 16px system-ui, sans-serif';
      const fallbackChar = groupIcon || cleanTitle.charAt(0).toUpperCase() || 'L';
      ctx.fillText(fallbackChar, avCx, avY + 1);
    }
    ctx.restore();

    ctx.fillStyle = '#111827';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '700 17px system-ui, -apple-system, sans-serif';
    ctx.fillText(headTitle, startX + avSize + 10, avY + 1);

    const qrTop = headerH + 6;
    ctx.fillStyle = '#111827';
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (matrix[r][c]) {
          ctx.fillRect(pad + (c + quiet) * cell, qrTop + (r + quiet) * cell, cell, cell);
        }
      }
    }

    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#111827';
    ctx.font = '700 16px system-ui, -apple-system, sans-serif';
    let title = cleanTitle;
    const maxTextW = width - 32;
    while (title.length > 3 && ctx.measureText(title).width > maxTextW) {
      title = title.slice(0, -2) + '…';
    }
    ctx.fillText(title, width / 2, qrTop + qrPx + 24);

    ctx.fillStyle = groupColor || '#be185d';
    ctx.font = '700 14px system-ui, -apple-system, sans-serif';
    ctx.fillText(`Quét QR để vào nhóm · ${inviteCode}`, width / 2, qrTop + qrPx + 48);
    ctx.textAlign = 'left';
  };

  paintBase(null);
  if (!groupAvatarUrl) return Promise.resolve();

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      paintBase(img);
      resolve();
    };
    img.onerror = () => resolve();
    img.src = groupAvatarUrl;
  });
}

// =========================================================================
// Bộ giải mã QR thuần JS (dự phòng cho iOS Safari / trình duyệt không có BarcodeDetector)
// =========================================================================
const DECODE_BLOCKS = {
  // ECC bits -> [null, v1, ..., v8]
  1: [null, [[1,19,7]], [[1,34,10]], [[1,55,15]], [[1,80,20]], [[1,108,26]], [[2,68,18]], [[2,78,20]], [[2,97,24]]],
  0: [null, [[1,16,10]], [[1,28,16]], [[1,44,26]], [[2,32,18]], [[2,43,24]], [[4,27,16]], [[4,31,18]], [[2,38,22],[2,39,22]]],
  3: [null, [[1,13,13]], [[1,22,22]], [[2,17,18]], [[2,24,26]], [[2,15,18],[2,16,18]], [[4,19,24]], [[2,14,18],[4,15,18]], [[4,18,22],[2,19,22]]],
  2: [null, [[1,9,17]], [[1,16,28]], [[2,13,22]], [[4,9,16]], [[2,11,22],[2,12,22]], [[4,15,28]], [[4,13,26],[1,14,26]], [[4,14,26],[2,15,26]]]
};

const VALID_FORMATS = (() => {
  const list = [];
  for (let ecc = 0; ecc < 4; ecc++) {
    for (let mask = 0; mask < 8; mask++) {
      const data = (ecc << 3) | mask;
      let rem = data << 10;
      for (let i = 14; i >= 10; i--) {
        if ((rem >> i) & 1) rem ^= 0x537 << (i - 10);
      }
      list.push({ ecc, mask, bits: ((data << 10) | rem) ^ 0x5412 });
    }
  }
  return list;
})();

function popcount15(n) {
  let c = 0;
  for (let x = n; x; x &= x - 1) c++;
  return c;
}

function matchFormatCode(raw) {
  let best = null;
  let bestDist = 4;
  for (const f of VALID_FORMATS) {
    const dist = popcount15(raw ^ f.bits);
    if (dist < bestDist) {
      bestDist = dist;
      best = f;
      if (dist === 0) break;
    }
  }
  return best;
}

function binarizeImageData(imageData) {
  const { width: w, height: h, data } = imageData;
  const lum = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < lum.length; i++, p += 4) {
    lum[i] = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
  }
  const block = Math.max(8, Math.floor(Math.min(w, h) / 16));
  const gw = Math.ceil(w / block);
  const gh = Math.ceil(h / block);
  const means = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    const y0 = gy * block;
    const y1 = Math.min(h, y0 + block);
    for (let gx = 0; gx < gw; gx++) {
      const x0 = gx * block;
      const x1 = Math.min(w, x0 + block);
      let sum = 0;
      let minV = 255;
      let maxV = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const v = lum[y * w + x];
          sum += v;
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }
      }
      const cnt = (x1 - x0) * (y1 - y0);
      means[gy * gw + gx] = maxV - minV < 24 ? (minV < 128 ? 255 : 0) : Math.round(sum / cnt);
    }
  }
  const bin = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const gy = Math.min(gh - 1, Math.floor(y / block));
    for (let x = 0; x < w; x++) {
      const gx = Math.min(gw - 1, Math.floor(x / block));
      let s = 0;
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = gy + dy;
        if (yy < 0 || yy >= gh) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = gx + dx;
          if (xx < 0 || xx >= gw) continue;
          s += means[yy * gw + xx];
          n++;
        }
      }
      const thresh = s / n;
      bin[y * w + x] = lum[y * w + x] < thresh * 0.92 ? 1 : 0;
    }
  }
  return bin;
}

function checkRatio(c, totalModWidth) {
  const unit = totalModWidth / 7;
  if (unit < 1.5) return false;
  const tol = unit * 0.58;
  return (
    Math.abs(c[0] - unit) <= tol &&
    Math.abs(c[1] - unit) <= tol &&
    Math.abs(c[2] - 3 * unit) <= tol * 2.2 &&
    Math.abs(c[3] - unit) <= tol &&
    Math.abs(c[4] - unit) <= tol
  );
}

function crossCheckVertical(bin, w, h, cx, y0, maxCount, expectedTotal) {
  const c = [0, 0, 0, 0, 0];
  let y = y0;
  while (y >= 0 && bin[y * w + cx]) { c[2]++; y--; }
  if (y < 0) return null;
  while (y >= 0 && !bin[y * w + cx] && c[1] <= maxCount) { c[1]++; y--; }
  if (y < 0 || c[1] > maxCount) return null;
  while (y >= 0 && bin[y * w + cx] && c[0] <= maxCount) { c[0]++; y--; }
  if (c[0] > maxCount) return null;

  y = y0 + 1;
  while (y < h && bin[y * w + cx]) { c[2]++; y++; }
  if (y >= h) return null;
  while (y < h && !bin[y * w + cx] && c[3] <= maxCount) { c[3]++; y++; }
  if (y >= h || c[3] > maxCount) return null;
  while (y < h && bin[y * w + cx] && c[4] <= maxCount) { c[4]++; y++; }
  if (c[4] > maxCount) return null;

  const total = c[0] + c[1] + c[2] + c[3] + c[4];
  if (Math.abs(total - expectedTotal) * 5 >= expectedTotal * 2) return null;
  if (!checkRatio(c, total)) return null;
  return { cy: y - c[4] - c[3] - c[2] / 2, mod: total / 7 };
}

function findFinderCenters(bin, w, h) {
  const centers = [];
  const step = Math.max(1, Math.floor(Math.min(w, h) / 280));
  for (let y = 0; y < h; y += step) {
    const c = [0, 0, 0, 0, 0];
    let state = 0;
    const rowOff = y * w;
    for (let x = 0; x < w; x++) {
      const dark = bin[rowOff + x];
      if (dark) {
        if ((state & 1) === 1) state++;
        c[state]++;
      } else if ((state & 1) === 0) {
        if (state === 4) {
          const total = c[0] + c[1] + c[2] + c[3] + c[4];
          if (checkRatio(c, total)) {
            const cx = Math.round(x - c[4] - c[3] - c[2] / 2);
            const vert = crossCheckVertical(bin, w, h, cx, y, Math.ceil(c[2] * 1.6), total);
            if (vert) {
              const mod = (total / 7 + vert.mod) / 2;
              let merged = false;
              for (const p of centers) {
                if (Math.hypot(p.x - cx, p.y - vert.cy) < mod * 3.5 && Math.abs(p.mod - mod) < Math.max(2, mod * 0.6)) {
                  const n = p.count;
                  p.x = (p.x * n + cx) / (n + 1);
                  p.y = (p.y * n + vert.cy) / (n + 1);
                  p.mod = (p.mod * n + mod) / (n + 1);
                  p.count++;
                  merged = true;
                  break;
                }
              }
              if (!merged) centers.push({ x: cx, y: vert.cy, mod, count: 1 });
            }
          }
          c[0] = c[2]; c[1] = c[3]; c[2] = c[4]; c[3] = 1; c[4] = 0;
          state = 3;
        } else {
          c[++state]++;
        }
      } else {
        c[state]++;
      }
    }
  }
  return centers.sort((a, b) => b.count - a.count).slice(0, 8);
}

function orderThreeFinders(pts) {
  let best = null;
  let bestScore = Infinity;
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      for (let k = j + 1; k < pts.length; k++) {
        const tri = [pts[i], pts[j], pts[k]];
        for (let t = 0; t < 3; t++) {
          const tl = tri[t];
          const p1 = tri[(t + 1) % 3];
          const p2 = tri[(t + 2) % 3];
          const v1x = p1.x - tl.x, v1y = p1.y - tl.y;
          const v2x = p2.x - tl.x, v2y = p2.y - tl.y;
          const d1 = Math.hypot(v1x, v1y);
          const d2 = Math.hypot(v2x, v2y);
          if (d1 < 10 || d2 < 10) continue;
          const ratioDiff = Math.abs(d1 - d2) / Math.max(d1, d2);
          const cos = Math.abs((v1x * v2x + v1y * v2y) / (d1 * d2));
          if (ratioDiff > 0.28 || cos > 0.28) continue;
          const score = ratioDiff + cos - (tl.count + p1.count + p2.count) * 0.002;
          if (score < bestScore) {
            bestScore = score;
            const cross = v1x * v2y - v1y * v2x;
            best = cross > 0 ? { tl, tr: p1, bl: p2 } : { tl, tr: p2, bl: p1 };
          }
        }
      }
    }
  }
  return best;
}

function readGridFromTri(bin, w, h, tri, version) {
  const size = 17 + version * 4;
  const span = size - 7;
  const vx = (tri.tr.x - tri.tl.x) / span;
  const vy = (tri.tr.y - tri.tl.y) / span;
  const ux = (tri.bl.x - tri.tl.x) / span;
  const uy = (tri.bl.y - tri.tl.y) / span;
  const ox = tri.tl.x - 3.5 * (vx + ux);
  const oy = tri.tl.y - 3.5 * (vy + uy);

  const grid = Array.from({ length: size }, () => new Uint8Array(size));
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const x = Math.round(ox + (c + 0.5) * vx + (r + 0.5) * ux);
      const y = Math.round(oy + (c + 0.5) * vy + (r + 0.5) * uy);
      if (x >= 0 && x < w && y >= 0 && y < h) {
        grid[r][c] = bin[y * w + x];
      }
    }
  }
  return grid;
}

function tryDecodeGrid(grid, version) {
  const size = grid.length;
  let fmtBits1 = 0;
  for (let i = 0; i <= 5; i++) fmtBits1 = (fmtBits1 << 1) | grid[8][i];
  fmtBits1 = (fmtBits1 << 1) | grid[8][7];
  fmtBits1 = (fmtBits1 << 1) | grid[8][8];
  fmtBits1 = (fmtBits1 << 1) | grid[7][8];
  for (let i = 9; i < 15; i++) fmtBits1 = (fmtBits1 << 1) | grid[14 - i][8];

  let fmtBits2 = 0;
  for (let i = 0; i < 7; i++) fmtBits2 = (fmtBits2 << 1) | grid[size - 1 - i][8];
  for (let i = 7; i >= 0; i--) fmtBits2 = (fmtBits2 << 1) | grid[8][size - 1 - i];

  const fmt = matchFormatCode(fmtBits1) || matchFormatCode(fmtBits2);
  if (!fmt) return null;

  const blocks = DECODE_BLOCKS[fmt.ecc]?.[version];
  if (!blocks) return null;

  const maskFn = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0
  ][fmt.mask];

  const reserved = Array.from({ length: size }, () => new Uint8Array(size));
  const mark = (r0, c0, r1, c1) => {
    for (let r = Math.max(0, r0); r <= Math.min(size - 1, r1); r++) {
      for (let c = Math.max(0, c0); c <= Math.min(size - 1, c1); c++) reserved[r][c] = 1;
    }
  };
  mark(0, 0, 8, 8);
  mark(0, size - 8, 8, size - 1);
  mark(size - 8, 0, size - 1, 8);
  for (let i = 8; i < size - 8; i++) { reserved[6][i] = 1; reserved[i][6] = 1; }
  const alignCoords = VERSION_TABLE[version]?.align || [];
  for (const ar of alignCoords) {
    for (const ac of alignCoords) {
      if ((ar <= 8 && ac <= 8) || (ar <= 8 && ac >= size - 9) || (ar >= size - 9 && ac <= 8)) continue;
      mark(ar - 2, ac - 2, ar + 2, ac + 2);
    }
  }
  if (version >= 7) {
    mark(0, size - 11, 5, size - 9);
    mark(size - 11, 0, size - 9, 5);
  }

  const totalCodewords = blocks.reduce((s, [cnt, dc, ec]) => s + cnt * (dc + ec), 0);
  const rawBits = [];
  let up = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = up ? size - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (!reserved[r][c]) {
          rawBits.push(grid[r][c] ^ (maskFn(r, c) ? 1 : 0));
        }
      }
    }
    up = !up;
  }

  const codewords = [];
  for (let i = 0; i + 7 < rawBits.length && codewords.length < totalCodewords; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | rawBits[i + j];
    codewords.push(v);
  }
  if (codewords.length < totalCodewords) return null;

  const dataBlocks = [];
  const ecLens = [];
  for (const [cnt, dc, ec] of blocks) {
    for (let i = 0; i < cnt; i++) {
      dataBlocks.push(new Uint8Array(dc));
      ecLens.push(ec);
    }
  }
  const maxDc = Math.max(...dataBlocks.map((b) => b.length));
  let idx = 0;
  for (let i = 0; i < maxDc; i++) {
    for (const b of dataBlocks) if (i < b.length) b[i] = codewords[idx++];
  }
  const ecBlocks = ecLens.map((len) => new Uint8Array(len));
  const maxEc = Math.max(...ecLens);
  for (let i = 0; i < maxEc; i++) {
    for (const eb of ecBlocks) if (i < eb.length) eb[i] = codewords[idx++];
  }

  // Kiểm tra nhanh syndrome Reed-Solomon từng block để loại trừ ảnh đọc sai
  for (let i = 0; i < dataBlocks.length; i++) {
    const expectedEc = rsRemainder(dataBlocks[i], ecLens[i]);
    for (let j = 0; j < expectedEc.length; j++) {
      if (expectedEc[j] !== ecBlocks[i][j]) return null;
    }
  }

  const bits = [];
  for (const b of dataBlocks) {
    for (const byte of b) {
      for (let i = 7; i >= 0; i--) bits.push((byte >> i) & 1);
    }
  }

  let pos = 0;
  const readBits = (n) => {
    if (pos + n > bits.length) return null;
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | bits[pos++];
    return v;
  };

  let out = '';
  while (pos + 4 <= bits.length) {
    const mode = readBits(4);
    if (mode === 0 || mode === null) break;
    if (mode === 0b0100) {
      const len = readBits(8);
      if (len === null) return null;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) {
        const b = readBits(8);
        if (b === null) return null;
        bytes[i] = b;
      }
      out += new TextDecoder().decode(bytes);
    } else if (mode === 0b0010) {
      const TABLE = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
      let len = readBits(9);
      if (len === null) return null;
      while (len >= 2) {
        const v = readBits(11);
        if (v === null) return null;
        out += TABLE[Math.floor(v / 45)] + TABLE[v % 45];
        len -= 2;
      }
      if (len === 1) {
        const v = readBits(6);
        if (v === null) return null;
        out += TABLE[v];
      }
    } else if (mode === 0b0001) {
      let len = readBits(10);
      if (len === null) return null;
      while (len >= 3) {
        const v = readBits(10);
        if (v === null) return null;
        out += String(v).padStart(3, '0');
        len -= 3;
      }
      if (len === 2) {
        const v = readBits(7);
        if (v === null) return null;
        out += String(v).padStart(2, '0');
      } else if (len === 1) {
        const v = readBits(4);
        if (v === null) return null;
        out += String(v);
      }
    } else {
      return null;
    }
  }
  return out || null;
}

/**
 * Giải mã chuỗi QR từ đối tượng ImageData (hỗ trợ Version 1–8, thuần JS offline).
 */
export function decodeQrFromImageData(imageData) {
  if (!imageData?.data || !imageData.width || !imageData.height) return null;
  const { width: w, height: h } = imageData;
  const bin = binarizeImageData(imageData);
  const centers = findFinderCenters(bin, w, h);
  if (centers.length < 3) return null;
  const tri = orderThreeFinders(centers);
  if (!tri) return null;

  const avgMod = (tri.tl.mod + tri.tr.mod + tri.bl.mod) / 3;
  const d1 = Math.hypot(tri.tr.x - tri.tl.x, tri.tr.y - tri.tl.y);
  const d2 = Math.hypot(tri.bl.x - tri.tl.x, tri.bl.y - tri.tl.y);
  const estSize = ((d1 + d2) / 2) / avgMod + 7;
  const estVer = Math.max(1, Math.min(8, Math.round((estSize - 17) / 4)));
  const candidates = [estVer];
  if (estVer > 1) candidates.push(estVer - 1);
  if (estVer < 8) candidates.push(estVer + 1);

  for (const ver of candidates) {
    const grid = readGridFromTri(bin, w, h, tri, ver);
    const decoded = tryDecodeGrid(grid, ver);
    if (decoded) return decoded;
  }
  return null;
}
