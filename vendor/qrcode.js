/**
 * Self-hosted, zero-dependency QR Code SVG generator (ISO/IEC 18004).
 * Supports Byte mode, Error Correction Level M, Versions 1-6 (up to 106 UTF-8 bytes —
 * plenty for BTC Bech32, USDT TRC20, and Solana addresses).
 * Zero external requests.
 */

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return EXP[LOG[a] + LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ res[0];
    for (let j = 0; j < ecCount - 1; j += 1) {
      res[j] = res[j + 1] ^ gfMul(gen[j + 1], factor);
    }
    res[ecCount - 1] = gfMul(gen[ecCount], factor);
  }
  return res;
}

// Version specs for ECC Level M: [version, totalCodewords, ecPerBlock, numBlocks, alignmentCenters]
const VERSION_SPECS = [
  { v: 1, total: 26, ecPerBlock: 10, blocks: 1, align: [] },
  { v: 2, total: 44, ecPerBlock: 16, blocks: 1, align: [6, 18] },
  { v: 3, total: 70, ecPerBlock: 26, blocks: 1, align: [6, 22] },
  { v: 4, total: 100, ecPerBlock: 18, blocks: 2, align: [6, 26] },
  { v: 5, total: 134, ecPerBlock: 24, blocks: 2, align: [6, 30] },
  { v: 6, total: 172, ecPerBlock: 16, blocks: 4, align: [6, 34] },
];

function chooseSpec(byteLen) {
  for (const spec of VERSION_SPECS) {
    const dataCodewords = spec.total - spec.ecPerBlock * spec.blocks;
    // 4-bit mode + 8-bit char count (v1-9) + data bytes
    if (byteLen + 2 <= dataCodewords) return { ...spec, dataCodewords };
  }
  throw new Error('QR payload exceeds supported length.');
}

function encodeDataCodewords(bytes, dataCapacity) {
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((val >>> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = dataCapacity * 8;
  const term = Math.min(4, maxBits - bits.length);
  pushBits(0, term);
  while (bits.length % 8 !== 0) bits.push(0);

  const out = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
    out.push(byte);
  }
  const padBytes = [0xec, 0x11];
  let p = 0;
  while (out.length < dataCapacity) {
    out.push(padBytes[p % 2]);
    p += 1;
  }
  return new Uint8Array(out);
}

function interleaveBlocks(dataBytes, spec) {
  const blockDataLen = Math.floor(spec.dataCodewords / spec.blocks);
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;

  for (let b = 0; b < spec.blocks; b += 1) {
    const slice = dataBytes.subarray(offset, offset + blockDataLen);
    offset += blockDataLen;
    dataBlocks.push(slice);
    ecBlocks.push(rsEncode(slice, spec.ecPerBlock));
  }

  const result = [];
  for (let i = 0; i < blockDataLen; i += 1) {
    for (let b = 0; b < spec.blocks; b += 1) result.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (let b = 0; b < spec.blocks; b += 1) result.push(ecBlocks[b][i]);
  }
  return new Uint8Array(result);
}

function computeFormatBits(mask) {
  // ECC Level M = 00
  const data = (0b00 << 3) | mask;
  let rem = data << 10;
  const poly = 0b10100110111;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) rem ^= poly << (i - 10);
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

function buildMatrix(text) {
  const bytes = new TextEncoder().encode(text);
  const spec = chooseSpec(bytes.length);
  const size = spec.v * 4 + 17;
  const dataCW = encodeDataCodewords(bytes, spec.dataCodewords);
  const finalCW = interleaveBlocks(dataCW, spec);

  const modules = Array.from({ length: size }, () => new Int8Array(size));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, dark) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r][c] = dark ? 1 : 0;
    isFunc[r][c] = 1;
  };

  // Finder patterns + separators
  const drawFinder = (r0, c0) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
        setFunc(r, c, dist !== 2 && dist !== 4);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  for (const r of spec.align) {
    for (const c of spec.align) {
      if (isFunc[r][c]) continue;
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          setFunc(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }

  // Reserve format info areas + dark module
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      isFunc[8][i] = 1;
      isFunc[i][8] = 1;
    }
  }
  for (let i = size - 8; i < size; i += 1) {
    isFunc[8][i] = 1;
    isFunc[i][8] = 1;
  }
  setFunc(size - 8, 8, true);

  // Place data bits in zig-zag
  const bits = [];
  for (const cw of finalCW) {
    for (let i = 7; i >= 0; i -= 1) bits.push((cw >>> i) & 1);
  }

  let bitIdx = 0;
  let upward = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col -= 1;
    for (let step = 0; step < size; step += 1) {
      const row = upward ? size - 1 - step : step;
      for (let dc = 0; dc < 2; dc += 1) {
        const c = col - dc;
        if (!isFunc[row][c]) {
          modules[row][c] = bitIdx < bits.length ? bits[bitIdx] : 0;
          bitIdx += 1;
        }
      }
    }
    upward = !upward;
  }

  // Mask evaluation (apply mask 0..7 and pick lowest penalty)
  const maskFns = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ];

  const writeFormat = (grid, mask) => {
    const fmt = computeFormatBits(mask);
    for (let i = 0; i <= 5; i += 1) grid[8][i] = (fmt >>> (14 - i)) & 1;
    grid[8][7] = (fmt >>> 8) & 1;
    grid[8][8] = (fmt >>> 7) & 1;
    grid[7][8] = (fmt >>> 6) & 1;
    for (let i = 9; i < 15; i += 1) grid[14 - i][8] = (fmt >>> (14 - i)) & 1;

    for (let i = 0; i < 8; i += 1) grid[8][size - 1 - i] = (fmt >>> i) & 1;
    for (let i = 8; i < 15; i += 1) grid[size - 15 + i][8] = (fmt >>> i) & 1;
  };

  const scorePenalty = (grid) => {
    let penalty = 0;
    for (let r = 0; r < size; r += 1) {
      let run = 1;
      for (let c = 1; c < size; c += 1) {
        if (grid[r][c] === grid[r][c - 1]) {
          run += 1;
          if (run === 5) penalty += 3;
          else if (run > 5) penalty += 1;
        } else run = 1;
      }
    }
    for (let c = 0; c < size; c += 1) {
      let run = 1;
      for (let r = 1; r < size; r += 1) {
        if (grid[r][c] === grid[r - 1][c]) {
          run += 1;
          if (run === 5) penalty += 3;
          else if (run > 5) penalty += 1;
        } else run = 1;
      }
    }
    return penalty;
  };

  let bestGrid = null;
  let bestScore = Infinity;

  for (let m = 0; m < 8; m += 1) {
    const candidate = modules.map((row, r) =>
      row.map((val, c) => (!isFunc[r][c] && maskFns[m](r, c) ? val ^ 1 : val))
    );
    writeFormat(candidate, m);
    const score = scorePenalty(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestGrid = candidate;
    }
  }

  return { size, grid: bestGrid };
}

/**
 * Generates a crisp, self-contained SVG string for a QR code.
 */
export function generateQrSvg(text, { quietZone = 3, darkColor = '#09090b', lightColor = '#ffffff' } = {}) {
  const { size, grid } = buildMatrix(text);
  const full = size + quietZone * 2;
  const rects = [];

  for (let r = 0; r < size; r += 1) {
    for (let c = 0; c < size; c += 1) {
      if (grid[r][c] === 1) {
        rects.push(`<rect x="${c + quietZone}" y="${r + quietZone}" width="1" height="1"/>`);
      }
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" shape-rendering="crispEdges" role="img" aria-label="QR code"><rect width="${full}" height="${full}" fill="${lightColor}"/><g fill="${darkColor}">${rects.join('')}</g></svg>`;
}
