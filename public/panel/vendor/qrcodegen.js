/*
 * QR Code generator library (JavaScript) — compact ES5 port for the Twitch Alert Bot panel.
 *
 * Based on "QR Code generator library" by Project Nayuki
 * Copyright (c) Project Nayuki. (MIT License)
 * https://www.nayuki.io/page/qr-code-generator-library
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of
 * this software and associated documentation files (the "Software"), to deal in
 * the Software without restriction, including without limitation the rights to
 * use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
 * the Software, and to permit persons to whom the Software is furnished to do so,
 * subject to the following conditions:
 * - The above copyright notice and this permission notice shall be included in
 *   all copies or substantial portions of the Software.
 * - The Software is provided "as is", without warranty of any kind, express or
 *   implied, including but not limited to the warranties of merchantability,
 *   fitness for a particular purpose and noninfringement. In no event shall the
 *   authors or copyright holders be liable for any claim, damages or other
 *   liability, whether in an action of contract, tort or otherwise, arising from,
 *   out of or in connection with the Software or the use or other dealings in the
 *   Software.
 *
 * Changes: only byte mode (UTF-8) is implemented; versions 1–40, ECC levels L/M/Q/H,
 * automatic version, mask and ECC boosting. API: qrcodegen.encodeText(text, 'L'|'M'|'Q'|'H')
 * returns { version, size, mask, getModule(x, y), allCodewords, dataCodewords, errorCorrectionLevel }.
 */
(function () {
  'use strict';

  // [ecl][version]; index 0 is unused. ecl: L=0, M=1, Q=2, H=3.
  var ECC_CODEWORDS_PER_BLOCK = [
    [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
    [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
    [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  ];
  var NUM_ERROR_CORRECTION_BLOCKS = [
    [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
    [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
    [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
    [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
  ];
  var ECL_INDEX = { L: 0, M: 1, Q: 2, H: 3 };
  var ECL_FORMAT_BITS = [1, 0, 3, 2]; // L, M, Q, H
  var PENALTY_N1 = 3, PENALTY_N2 = 3, PENALTY_N3 = 40, PENALTY_N4 = 10;

  function getBit(x, i) { return ((x >>> i) & 1) !== 0; }

  function getNumRawDataModules(ver) {
    var result = (16 * ver + 128) * ver + 64;
    if (ver >= 2) {
      var numAlign = Math.floor(ver / 7) + 2;
      result -= (25 * numAlign - 10) * numAlign - 55;
      if (ver >= 7) result -= 36;
    }
    return result;
  }
  function getNumDataCodewords(ver, ecl) {
    return Math.floor(getNumRawDataModules(ver) / 8) - ECC_CODEWORDS_PER_BLOCK[ecl][ver] * NUM_ERROR_CORRECTION_BLOCKS[ecl][ver];
  }

  function reedSolomonMultiply(x, y) {
    var z = 0;
    for (var i = 7; i >= 0; i--) {
      z = (z << 1) ^ ((z >>> 7) * 0x11D);
      z ^= ((y >>> i) & 1) * x;
    }
    return z;
  }
  function reedSolomonComputeDivisor(degree) {
    var result = [], i, j;
    for (i = 0; i < degree - 1; i++) result.push(0);
    result.push(1);
    var root = 1;
    for (i = 0; i < degree; i++) {
      for (j = 0; j < result.length; j++) {
        result[j] = reedSolomonMultiply(result[j], root);
        if (j + 1 < result.length) result[j] ^= result[j + 1];
      }
      root = reedSolomonMultiply(root, 0x02);
    }
    return result;
  }
  function reedSolomonComputeRemainder(data, divisor) {
    var result = divisor.map(function () { return 0; });
    data.forEach(function (b) {
      var factor = b ^ result.shift();
      result.push(0);
      divisor.forEach(function (coef, i) { result[i] ^= reedSolomonMultiply(coef, factor); });
    });
    return result;
  }

  function utf8Bytes(text) {
    if (typeof TextEncoder !== 'undefined') return Array.prototype.slice.call(new TextEncoder().encode(text));
    var s = unescape(encodeURIComponent(text)), r = [];
    for (var i = 0; i < s.length; i++) r.push(s.charCodeAt(i));
    return r;
  }

  function QrCode(version, ecl, dataCodewords, mask) {
    var size = version * 4 + 17, x, y;
    this.version = version;
    this.size = size;
    this.dataCodewords = dataCodewords;
    this.errorCorrectionLevel = 'LMQH'.charAt(ecl);
    var modules = [], isFunction = [];
    for (y = 0; y < size; y++) {
      var row = [], frow = [];
      for (x = 0; x < size; x++) { row.push(false); frow.push(false); }
      modules.push(row); isFunction.push(frow);
    }
    this.modules = modules;
    var self = this;

    function setFunctionModule(x, y, isDark) { modules[y][x] = isDark; isFunction[y][x] = true; }

    function drawFinderPattern(cx, cy) {
      for (var dy = -4; dy <= 4; dy++) {
        for (var dx = -4; dx <= 4; dx++) {
          var dist = Math.max(Math.abs(dx), Math.abs(dy)), xx = cx + dx, yy = cy + dy;
          if (xx >= 0 && xx < size && yy >= 0 && yy < size) setFunctionModule(xx, yy, dist !== 2 && dist !== 4);
        }
      }
    }
    function drawAlignmentPattern(cx, cy) {
      for (var dy = -2; dy <= 2; dy++) for (var dx = -2; dx <= 2; dx++) setFunctionModule(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
    function alignmentPositions() {
      if (version === 1) return [];
      var numAlign = Math.floor(version / 7) + 2;
      var step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (numAlign * 2 - 2)) * 2;
      var result = [6];
      for (var pos = size - 7; result.length < numAlign; pos -= step) result.splice(1, 0, pos);
      return result;
    }
    function drawFormatBits(msk) {
      var data = (ECL_FORMAT_BITS[ecl] << 3) | msk, rem = data, i;
      for (i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      var bits = ((data << 10) | rem) ^ 0x5412;
      for (i = 0; i <= 5; i++) setFunctionModule(8, i, getBit(bits, i));
      setFunctionModule(8, 7, getBit(bits, 6));
      setFunctionModule(8, 8, getBit(bits, 7));
      setFunctionModule(7, 8, getBit(bits, 8));
      for (i = 9; i < 15; i++) setFunctionModule(14 - i, 8, getBit(bits, i));
      for (i = 0; i < 8; i++) setFunctionModule(size - 1 - i, 8, getBit(bits, i));
      for (i = 8; i < 15; i++) setFunctionModule(8, size - 15 + i, getBit(bits, i));
      setFunctionModule(8, size - 8, true);
    }
    function drawVersion() {
      if (version < 7) return;
      var rem = version, i;
      for (i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
      var bits = (version << 12) | rem;
      for (i = 0; i < 18; i++) {
        var color = getBit(bits, i), a = size - 11 + (i % 3), b = Math.floor(i / 3);
        setFunctionModule(a, b, color);
        setFunctionModule(b, a, color);
      }
    }
    function drawFunctionPatterns() {
      var i, j;
      for (i = 0; i < size; i++) { setFunctionModule(6, i, i % 2 === 0); setFunctionModule(i, 6, i % 2 === 0); }
      drawFinderPattern(3, 3); drawFinderPattern(size - 4, 3); drawFinderPattern(3, size - 4);
      var pos = alignmentPositions(), n = pos.length;
      for (i = 0; i < n; i++) for (j = 0; j < n; j++) {
        if (!((i === 0 && j === 0) || (i === 0 && j === n - 1) || (i === n - 1 && j === 0))) drawAlignmentPattern(pos[i], pos[j]);
      }
      drawFormatBits(0);
      drawVersion();
    }
    function addEccAndInterleave(data) {
      var numBlocks = NUM_ERROR_CORRECTION_BLOCKS[ecl][version], blockEccLen = ECC_CODEWORDS_PER_BLOCK[ecl][version];
      var rawCodewords = Math.floor(getNumRawDataModules(version) / 8);
      var numShortBlocks = numBlocks - (rawCodewords % numBlocks), shortBlockLen = Math.floor(rawCodewords / numBlocks);
      var blocks = [], rsDiv = reedSolomonComputeDivisor(blockEccLen);
      for (var i = 0, k = 0; i < numBlocks; i++) {
        var dat = data.slice(k, k + shortBlockLen - blockEccLen + (i < numShortBlocks ? 0 : 1));
        k += dat.length;
        var ecc = reedSolomonComputeRemainder(dat, rsDiv);
        if (i < numShortBlocks) dat.push(0);
        blocks.push(dat.concat(ecc));
      }
      var result = [];
      for (i = 0; i < blocks[0].length; i++) {
        blocks.forEach(function (block, j) { if (i !== shortBlockLen - blockEccLen || j >= numShortBlocks) result.push(block[i]); });
      }
      return result;
    }
    function drawCodewords(data) {
      var i = 0;
      for (var right = size - 1; right >= 1; right -= 2) {
        if (right === 6) right = 5;
        for (var vert = 0; vert < size; vert++) {
          for (var j = 0; j < 2; j++) {
            var xx = right - j, upward = ((right + 1) & 2) === 0, yy = upward ? size - 1 - vert : vert;
            if (!isFunction[yy][xx] && i < data.length * 8) { modules[yy][xx] = getBit(data[i >>> 3], 7 - (i & 7)); i++; }
          }
        }
      }
    }
    function applyMask(msk) {
      for (var yy = 0; yy < size; yy++) {
        for (var xx = 0; xx < size; xx++) {
          var invert;
          switch (msk) {
            case 0: invert = (xx + yy) % 2 === 0; break;
            case 1: invert = yy % 2 === 0; break;
            case 2: invert = xx % 3 === 0; break;
            case 3: invert = (xx + yy) % 3 === 0; break;
            case 4: invert = (Math.floor(xx / 3) + Math.floor(yy / 2)) % 2 === 0; break;
            case 5: invert = (xx * yy) % 2 + (xx * yy) % 3 === 0; break;
            case 6: invert = ((xx * yy) % 2 + (xx * yy) % 3) % 2 === 0; break;
            default: invert = ((xx + yy) % 2 + (xx * yy) % 3) % 2 === 0; break;
          }
          if (!isFunction[yy][xx] && invert) modules[yy][xx] = !modules[yy][xx];
        }
      }
    }
    function penaltyScore() {
      var result = 0, a, b, run, dark = 0;
      var line = function (get) {
        for (a = 0; a < size; a++) {
          run = 1;
          for (b = 1; b <= size; b++) {
            if (b < size && get(a, b) === get(a, b - 1)) run++;
            else { if (run >= 5) result += PENALTY_N1 + run - 5; run = 1; }
          }
          // finder-like 1:1:3:1:1 with 4 light modules on a side
          for (b = 0; b + 11 <= size; b++) {
            var s = '';
            for (var k = 0; k < 11; k++) s += get(a, b + k) ? '1' : '0';
            if (s === '10111010000' || s === '00001011101') result += PENALTY_N3;
          }
        }
      };
      line(function (r, c) { return modules[r][c]; });
      line(function (c, r) { return modules[r][c]; });
      for (a = 0; a < size - 1; a++) for (b = 0; b < size - 1; b++) {
        var c0 = modules[a][b];
        if (c0 === modules[a][b + 1] && c0 === modules[a + 1][b] && c0 === modules[a + 1][b + 1]) result += PENALTY_N2;
      }
      for (a = 0; a < size; a++) for (b = 0; b < size; b++) if (modules[a][b]) dark++;
      var total = size * size, k2 = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
      return result + Math.max(0, k2) * PENALTY_N4;
    }

    drawFunctionPatterns();
    var allCodewords = addEccAndInterleave(dataCodewords);
    this.allCodewords = allCodewords;
    drawCodewords(allCodewords);
    if (mask === -1) {
      var minPenalty = Infinity;
      for (var i = 0; i < 8; i++) {
        applyMask(i);
        drawFormatBits(i);
        var p = penaltyScore();
        if (p < minPenalty) { mask = i; minPenalty = p; }
        applyMask(i); // XOR undoes it
      }
    }
    applyMask(mask);
    drawFormatBits(mask);
    this.mask = mask;
    this.getModule = function (xx, yy) { return xx >= 0 && xx < self.size && yy >= 0 && yy < self.size && modules[yy][xx]; };
  }

  /** Text → QR code (byte mode, UTF-8). eclName: 'L' | 'M' | 'Q' | 'H'. Throws RangeError when the text is too long. */
  function encodeText(text, eclName) {
    var ecl = ECL_INDEX[eclName || 'M'];
    if (ecl === undefined) throw new RangeError('Bad error correction level');
    var bytes = utf8Bytes(String(text)), ver, usedBits;
    for (ver = 1; ; ver++) {
      var cap = getNumDataCodewords(ver, ecl) * 8;
      usedBits = 4 + (ver <= 9 ? 8 : 16) + bytes.length * 8;
      if (usedBits <= cap) break;
      if (ver >= 40) throw new RangeError('Data too long');
    }
    // Boost the error correction level while the data still fits in the same version.
    for (var e = ecl + 1; e < 4; e++) if (usedBits <= getNumDataCodewords(ver, e) * 8) ecl = e;
    var bb = [];
    function put(val, len) { for (var i = len - 1; i >= 0; i--) bb.push((val >>> i) & 1); }
    put(4, 4);
    put(bytes.length, ver <= 9 ? 8 : 16);
    bytes.forEach(function (b) { put(b, 8); });
    var capacity = getNumDataCodewords(ver, ecl) * 8;
    put(0, Math.min(4, capacity - bb.length));
    put(0, (8 - (bb.length % 8)) % 8);
    for (var pad = 0xEC; bb.length < capacity; pad ^= 0xEC ^ 0x11) put(pad, 8);
    var data = [];
    for (var i = 0; i < bb.length; i += 8) {
      var v = 0;
      for (var j = 0; j < 8; j++) v = (v << 1) | bb[i + j];
      data.push(v);
    }
    return new QrCode(ver, ecl, data, -1);
  }

  globalThis.qrcodegen = { encodeText: encodeText };
})();
