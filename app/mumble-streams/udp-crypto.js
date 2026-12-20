// This module is a port of the original CryptState class to Node.js
// The original file can be found at
// https://github.com/mumble-voip/mumble/blob/master/src/CryptState.cpp

// Copyright notice of the original source:
// Copyright 2005-2016 The Mumble Developers. All rights reserved.
// Use of this source code is governed by a BSD-style license
// that can be found in the LICENSE file at the root of the
// Mumble source tree or at <https://www.mumble.info/LICENSE>.

import crypto from 'node:crypto';

const BLOCK_SIZE = 16;

class UdpCrypt {
  constructor(stats) {
    this._decryptHistory = new Array(100);
    this._stats = stats || {};
  }

  getKey() { return this._key; }
  getDecryptIV() { return this._decryptIV; }
  getEncryptIV() { return this._encryptIV; }
  ready() {
    return this._key && this._decryptIV && this._encryptIV;
  }

  setKey(key) {
    if (key.length !== BLOCK_SIZE) {
      throw new Error('key must be exactly ' + BLOCK_SIZE + ' bytes');
    }
    this._key = key;
  }

  setDecryptIV(decryptIV) {
    if (decryptIV.length !== BLOCK_SIZE) {
      throw new Error('decryptIV must be exactly ' + BLOCK_SIZE + ' bytes');
    }
    this._decryptIV = decryptIV;
  }

  setEncryptIV(encryptIV) {
    if (encryptIV.length !== BLOCK_SIZE) {
      throw new Error('encryptIV must be exactly ' + BLOCK_SIZE + ' bytes');
    }
    this._encryptIV = encryptIV;
  }

  generateKey(callback) {
    crypto.randomBytes(BLOCK_SIZE * 3, (err, buf) => {
      if (err) {
        callback(err);
      }

      this._key = buf.slice(0, BLOCK_SIZE);
      this._decryptIV = buf.slice(BLOCK_SIZE, BLOCK_SIZE * 2);
      this._encryptIV = buf.slice(BLOCK_SIZE * 2);
      callback();
    });
  }

  encrypt(plainText) {
    // First, increase our IV
    for (let i = 0; i < BLOCK_SIZE; i++) {
      if (++this._encryptIV[i] === 256) {
        this._encryptIV[i] = 0;
      } else {
        break;
      }
    }
    // AES-128-ECB is required by Mumble's OCB-compatible protocol;
    // replacing it breaks wire compatibility.
    // nosemgrep: javascript.crypto.weak-symmetric-mode.weak-symmetric-mode
    const cipher = crypto.createCipheriv('aes-128-ecb', this._key, null)
      .setAutoPadding(false);

    const cipherText = Buffer.alloc(plainText.length + 4);
    const tag = ocbEncrypt(plainText, cipherText.subarray(4), this._encryptIV,
        cipher.update.bind(cipher));
    cipherText[0] = this._encryptIV[0];
    cipherText[1] = tag[0];
    cipherText[2] = tag[1];
    cipherText[3] = tag[2];
    
    return cipherText;
  }

  _handleIVUpdate(ivbyte) {
    if (ivbyte > this._decryptIV[0]) {
      this._decryptIV[0] = ivbyte;
      return true;
    } else if (ivbyte < this._decryptIV[0]) {
      this._decryptIV[0] = ivbyte;
      for (let i = 1; i < BLOCK_SIZE; i++) {
        if (++this._decryptIV[i] === 256) {
          this._decryptIV[i] = 0;
        } else {
          break;
        }
      }
      return true;
    }
    return false;
  }

  _calculateDiff(ivbyte) {
    let diff = ivbyte - this._decryptIV[0];
    if (diff > 128) {
      diff = diff - 256;
    } else if (diff < -128) {
      diff = diff + 256;
    }
    return diff;
  }

  _decrementIV() {
    for (let i = 0; i < BLOCK_SIZE; i++) {
      if (this._decryptIV[i] === 0) {
        this._decryptIV[i] = 255;
      } else {
        this._decryptIV[i] = this._decryptIV[i] - 1;
        break;
      }
    }
  }

  _incrementIV() {
    for (let i = 0; i < BLOCK_SIZE; i++) {
      if (++this._decryptIV[i] === 256) {
        this._decryptIV[i] = 0;
      } else {
        break;
      }
    }
  }

  _handleLatePacket(ivbyte, withWraparound) {
    const result = { restore: true, lost: -1, late: 1, success: true };
    this._decryptIV[0] = ivbyte;
    if (withWraparound) {
      this._decrementIV();
    }
    return result;
  }

  _handleLostPackets(ivbyte, withWraparound) {
    const result = { restore: false, lost: 0, late: 0, success: true };
    
    if (withWraparound) {
      result.lost = 256 - this._decryptIV[0] + ivbyte - 1;
    } else {
      result.lost = ivbyte - this._decryptIV[0] - 1;
    }
    
    this._decryptIV[0] = ivbyte;
    if (withWraparound) {
      this._incrementIV();
    }
    
    return result;
  }

  _handleOutOfOrderPacket(ivbyte, saveiv) {
    const diff = this._calculateDiff(ivbyte);
    const isLatePacket = diff > -30 && diff < 0;
    
    if (!isLatePacket && diff <= 0) {
      return { restore: false, lost: 0, late: 0, success: false };
    }

    let result;
    if (isLatePacket) {
      const withWraparound = ivbyte > this._decryptIV[0];
      result = this._handleLatePacket(ivbyte, withWraparound);
    } else {
      const withWraparound = ivbyte < this._decryptIV[0];
      result = this._handleLostPackets(ivbyte, withWraparound);
    }

    if (result.success && this._decryptHistory[this._decryptIV[0]] === this._decryptIV[1]) {
      return { success: false, restore: false, lost: 0, late: 0 };
    }

    return result;
  }

  _verifyAndDecryptPacket(cipherText, saveiv) {
    // AES-128-ECB is required by Mumble's OCB-compatible protocol;
    // replacing it breaks wire compatibility.
    // nosemgrep: javascript.crypto.weak-symmetric-mode.weak-symmetric-mode
    const encrypt = crypto.createCipheriv('aes-128-ecb', this._key, null)
      .setAutoPadding(false);

    const plainText = Buffer.alloc(cipherText.length - 4);
    const tag = ocbDecrypt({
      cipherText: cipherText.subarray(4),
      plainText,
      nonce: this._decryptIV,
      aesEncrypt: encrypt.update.bind(encrypt),
      xexDecrypt: (block, offset) => xexDecryptBlock(this._key, block, offset),
    });

    if (!tag || tag.compare(cipherText, 1, 4, 0, 3) !== 0) {
      this._decryptIV = saveiv;
      return null;
    }

    this._decryptHistory[this._decryptIV[0]] = this._decryptIV[1];
    return plainText;
  }

  decrypt(cipherText) {
    if (cipherText.length < 4) {
      return null;
    }

    const saveiv = Buffer.from(this._decryptIV);
    const ivbyte = cipherText[0];
    let restore = false;
    let lost = 0;
    let late = 0;
    
    if (((this._decryptIV[0] + 1) & 0xFF) === ivbyte) {
      // In order as expected
      if (!this._handleIVUpdate(ivbyte)) {
        return null;
      }
    } else {
      // Out of order or repeat
      const result = this._handleOutOfOrderPacket(ivbyte, saveiv);
      if (!result.success) {
        this._decryptIV = saveiv;
        return null;
      }
      restore = result.restore;
      lost = result.lost;
      late = result.late;
    }

    const plainText = this._verifyAndDecryptPacket(cipherText, saveiv);
    if (!plainText) {
      return null;
    }

    if (restore) {
      this._decryptIV = saveiv;
    }

    this._stats.good++;
    this._stats.late += late;
    this._stats.lost += lost;
    return plainText;
  }
}

function ocbEncrypt(plainText, cipherText, nonce, aesEncrypt) {
  const checksum = Buffer.alloc(BLOCK_SIZE);
  let tmp = Buffer.alloc(BLOCK_SIZE);
  
  const delta = aesEncrypt(nonce);
  ZERO(checksum);

  let len = plainText.length;
  while (len > BLOCK_SIZE) {
    // Counter-cryptanalysis from section 9 of https://eprint.iacr.org/2019/311
    // requires flipping a bit when the second-to-last block is zero except for
    // its last byte. This preserves delivery of digital silence.
    let flipABit = false;
    if (len - BLOCK_SIZE <= BLOCK_SIZE) {
      let sum = 0;
      for (let i = 0; i < BLOCK_SIZE - 1; i++) {
        sum |= plainText[i];
      }
      flipABit = sum === 0;
    }

    S2(delta);
    XOR(tmp, delta, plainText);
    if (flipABit) {
      tmp[0] ^= 1;
    }
    tmp = aesEncrypt(tmp);
    XOR(cipherText, delta, tmp);
    XOR(checksum, checksum, plainText);
    if (flipABit) {
      checksum[0] ^= 1;
    }
    len -= BLOCK_SIZE;
    plainText = plainText.slice(BLOCK_SIZE);
    cipherText = cipherText.slice(BLOCK_SIZE);
  }

  S2(delta);
  ZERO(tmp);
  tmp[BLOCK_SIZE - 1] = len * 8;
  XOR(tmp, tmp, delta);
  const pad = aesEncrypt(tmp);
  plainText.copy(tmp, 0, 0, len);
  pad.copy(tmp, len, len, BLOCK_SIZE);
  XOR(checksum, checksum, tmp);
  XOR(tmp, pad, tmp);
  tmp.copy(cipherText, 0, 0, len);

  S3(delta);
  XOR(tmp, delta, checksum);
  const tag = aesEncrypt(tmp);
  
  return tag;
}

/**
 * Decrypts an OCB2 packet body into plainText. The caller must verify the returned tag.
 * @param {object} params
 * @param {Buffer} params.cipherText - Encrypted packet body, without the 4-byte header
 * @param {Buffer} params.plainText - Output buffer, the same length as cipherText
 * @param {Buffer} params.nonce - 16-byte decrypt IV
 * @param {(block: Buffer) => Buffer} params.aesEncrypt - AES-128 block encryption
 * @param {(block: Buffer, offset: Buffer) => Buffer} params.xexDecrypt - Inverse XEX block
 *   function: offset XOR AES-128-Decrypt(block XOR offset)
 * @returns {Buffer|null} The 16-byte tag, or null if the final block is forged
 */
function ocbDecrypt({ cipherText, plainText, nonce, aesEncrypt, xexDecrypt }) {
  const checksum = Buffer.alloc(BLOCK_SIZE);
  const tmp = Buffer.alloc(BLOCK_SIZE);

  // Initialize
  const delta = aesEncrypt(nonce);
  ZERO(checksum);

  let len = plainText.length;
  while (len > BLOCK_SIZE) {
    S2(delta);
    xexDecrypt(cipherText.subarray(0, BLOCK_SIZE), delta).copy(plainText);
    XOR(checksum, checksum, plainText);
    len -= BLOCK_SIZE;
    plainText = plainText.slice(BLOCK_SIZE);
    cipherText = cipherText.slice(BLOCK_SIZE);
  }

  S2(delta);
  ZERO(tmp);
  tmp[BLOCK_SIZE - 1] = len * 8;
  XOR(tmp, tmp, delta);
  const pad = aesEncrypt(tmp);
  ZERO(tmp);
  cipherText.copy(tmp, 0, 0, len);
  XOR(tmp, tmp, pad);
  XOR(checksum, checksum, tmp);
  tmp.copy(plainText, 0, 0, len);

  // A forged final block equals delta except for its length byte.
  let diff = 0;
  for (let i = 0; i < BLOCK_SIZE - 1; i++) {
    diff |= tmp[i] ^ delta[i];
  }
  if (diff === 0) {
    return null;
  }

  S3(delta);
  XOR(tmp, delta, checksum);
  const tag = aesEncrypt(tmp);

  return tag;
}

/**
 * Inverse of OCB2's XEX block function for one block:
 * offset XOR AES-128-Decrypt(block XOR offset).
 * Single-block AES-CBC decryption XORs its IV into the AES output, so the secret OCB offset,
 * unique to every block of every nonce, serves as the IV and no ECB primitive is needed.
 * @param {Buffer} key - 16-byte AES-128 key
 * @param {Buffer} block - One 16-byte ciphertext block
 * @param {Buffer} offset - 16-byte OCB offset for this block
 * @returns {Buffer} The 16-byte plaintext block
 */
function xexDecryptBlock(key, block, offset) {
  if (block.length !== BLOCK_SIZE) {
    throw new RangeError('XEX block must be exactly ' + BLOCK_SIZE + ' bytes');
  }
  const masked = Buffer.alloc(BLOCK_SIZE);
  XOR(masked, block, offset);
  const decipher = crypto.createDecipheriv('aes-128-cbc', key, offset).setAutoPadding(false);
  return Buffer.concat([decipher.update(masked), decipher.final()]);
}

function XOR(dst, a, b) {
  for (let i = 0; i < BLOCK_SIZE; i++) {
    dst[i] = a[i] ^ b[i];
  }
}

function S2(block) {
  const carry = block[0] >> 7;
  for (let i = 0; i < BLOCK_SIZE - 1; i++) {
    block[i] = block[i] << 1 | block[i+1] >> 7;
  }
  block[BLOCK_SIZE-1] = block[BLOCK_SIZE-1] << 1 ^ (carry * 0x87);
}

// Equivalent to: XOR(block, block, R2(block))
function S3(block) {
  const carry = block[0] >> 7;
  for (let i = 0; i < BLOCK_SIZE - 1; i++) {
    block[i] ^= block[i] << 1 | block[i+1] >> 7;
  }
  block[BLOCK_SIZE-1] ^= block[BLOCK_SIZE-1] << 1 ^ (carry * 0x87);
}

function ZERO(block) {
  block.fill(0, 0, BLOCK_SIZE);
}

// End of port

/**
 * @typedef {object} States
 */

export default UdpCrypt;
export { BLOCK_SIZE, ocbEncrypt, ocbDecrypt };
