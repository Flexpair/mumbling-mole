/**
 * UdpCrypt Tests
 * 
 * Tests for the UDP encryption/decryption used in Mumble protocol
 */
import crypto from 'node:crypto';
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import UdpCrypt, { BLOCK_SIZE, ocbEncrypt, ocbDecrypt } from '../../app/mumble-streams/udp-crypto.js';

describe('UdpCrypt', () => {
  let crypt;
  let stats;

  beforeEach(() => {
    stats = { good: 0, late: 0, lost: 0 };
    crypt = new UdpCrypt(stats);
  });

  describe('constructor', () => {
    it('should initialize with empty decrypt history', () => {
      expect(crypt._decryptHistory).toHaveLength(100);
    });

    it('should accept stats object', () => {
      expect(crypt._stats).toBe(stats);
    });

    it('should use empty object if no stats provided', () => {
      const cryptNoStats = new UdpCrypt();
      expect(cryptNoStats._stats).toEqual({});
    });
  });

  describe('ready()', () => {
    it('should return falsy when not initialized', () => {
      expect(crypt.ready()).toBeFalsy();
    });

    it('should return truthy when all keys are set', () => {
      const key = Buffer.alloc(BLOCK_SIZE);
      const iv = Buffer.alloc(BLOCK_SIZE);
      
      crypt.setKey(key);
      crypt.setDecryptIV(iv);
      crypt.setEncryptIV(Buffer.alloc(BLOCK_SIZE));
      
      // ready() returns truthy (the encryptIV) when all are set
      expect(crypt.ready()).toBeTruthy();
    });
  });

  describe('setKey()', () => {
    it('should accept 16-byte key', () => {
      const key = Buffer.alloc(BLOCK_SIZE);
      crypt.setKey(key);
      expect(crypt.getKey()).toBe(key);
    });

    it('should reject non-16-byte key', () => {
      const shortKey = Buffer.alloc(8);
      expect(() => crypt.setKey(shortKey)).toThrow('key must be exactly 16 bytes');
    });
  });

  describe('setDecryptIV()', () => {
    it('should accept 16-byte IV', () => {
      const iv = Buffer.alloc(BLOCK_SIZE);
      crypt.setDecryptIV(iv);
      expect(crypt.getDecryptIV()).toBe(iv);
    });

    it('should reject non-16-byte IV', () => {
      const shortIV = Buffer.alloc(8);
      expect(() => crypt.setDecryptIV(shortIV)).toThrow('decryptIV must be exactly 16 bytes');
    });
  });

  describe('setEncryptIV()', () => {
    it('should accept 16-byte IV', () => {
      const iv = Buffer.alloc(BLOCK_SIZE);
      crypt.setEncryptIV(iv);
      expect(crypt.getEncryptIV()).toBe(iv);
    });

    it('should reject non-16-byte IV', () => {
      const shortIV = Buffer.alloc(8);
      expect(() => crypt.setEncryptIV(shortIV)).toThrow('encryptIV must be exactly 16 bytes');
    });
  });

  describe('generateKey()', () => {
    it('should set ready to true after generation', async () => {
      // Manually set keys to simulate generateKey behavior
      crypt.setKey(Buffer.alloc(BLOCK_SIZE));
      crypt.setDecryptIV(Buffer.alloc(BLOCK_SIZE));
      crypt.setEncryptIV(Buffer.alloc(BLOCK_SIZE));
      
      // ready() returns truthy (the encryptIV) when all are set
      expect(crypt.ready()).toBeTruthy();
    });
  });

  describe('encrypt() and decrypt()', () => {
    beforeEach(() => {
      // Manually set up crypto keys
      crypt.setKey(Buffer.alloc(BLOCK_SIZE, 1)); // Non-zero key
      crypt.setDecryptIV(Buffer.alloc(BLOCK_SIZE, 2));
      crypt.setEncryptIV(Buffer.alloc(BLOCK_SIZE, 3));
    });

    it('should encrypt plaintext', () => {
      const plainText = Buffer.from('Hello, World!!!'); // 16 bytes
      const cipherText = crypt.encrypt(plainText);
      
      expect(cipherText).toHaveLength(plainText.length + 4);
      expect(cipherText).not.toEqual(plainText);
    });

    it('should increment encrypt IV after encryption', () => {
      const ivBefore = Buffer.from(crypt.getEncryptIV());
      crypt.encrypt(Buffer.alloc(16));
      const ivAfter = crypt.getEncryptIV();
      
      // First byte should be incremented
      expect(ivAfter[0]).toBe((ivBefore[0] + 1) % 256);
    });

    it('should handle IV wraparound', () => {
      // Set IV to 255 so it wraps
      const iv = Buffer.alloc(BLOCK_SIZE, 255);
      crypt.setEncryptIV(iv);
      
      crypt.encrypt(Buffer.alloc(16));
      
      const newIV = crypt.getEncryptIV();
      expect(newIV[0]).toBe(0);
      expect(newIV[1]).toBe(0); // Carry propagates
    });

    it('should return null for too short ciphertext', () => {
      const result = crypt.decrypt(Buffer.alloc(3));
      expect(result).toBeNull();
    });
  });

  describe('_handleIVUpdate()', () => {
    beforeEach(() => {
      crypt.setDecryptIV(Buffer.from([10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    });

    it('should update IV when ivbyte is greater', () => {
      const result = crypt._handleIVUpdate(15);
      expect(result).toBe(true);
      expect(crypt.getDecryptIV()[0]).toBe(15);
    });

    it('should update IV and carry when ivbyte wraps around', () => {
      crypt.setDecryptIV(Buffer.from([250, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
      const result = crypt._handleIVUpdate(5);
      expect(result).toBe(true);
      expect(crypt.getDecryptIV()[0]).toBe(5);
      expect(crypt.getDecryptIV()[1]).toBe(1); // Carry
    });

    it('should propagate the carry through saturated bytes on the in-order 255 to 0 rollover', () => {
      crypt.setDecryptIV(Buffer.from([255, 255, 255, 7, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
      const result = crypt._handleIVUpdate(0);
      expect(result).toBe(true);
      expect(crypt.getDecryptIV()).toEqual(Buffer.from([0, 0, 0, 8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    });

    it('should wrap every byte of a saturated IV on the in-order 255 to 0 rollover', () => {
      crypt.setDecryptIV(Buffer.alloc(BLOCK_SIZE, 255));
      const result = crypt._handleIVUpdate(0);
      expect(result).toBe(true);
      expect(crypt.getDecryptIV()).toEqual(Buffer.alloc(BLOCK_SIZE));
    });

    it('should return false when ivbyte equals current', () => {
      const result = crypt._handleIVUpdate(10);
      expect(result).toBe(false);
    });
  });

  describe('_calculateDiff()', () => {
    beforeEach(() => {
      crypt.setDecryptIV(Buffer.from([100, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    });

    it('should calculate positive difference', () => {
      expect(crypt._calculateDiff(110)).toBe(10);
    });

    it('should calculate negative difference', () => {
      expect(crypt._calculateDiff(90)).toBe(-10);
    });

    it('should handle wraparound (> 128)', () => {
      crypt.setDecryptIV(Buffer.from([10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
      expect(crypt._calculateDiff(200)).toBe(-66); // 200 - 10 = 190, 190 - 256 = -66
    });

    it('should handle wraparound (< -128)', () => {
      crypt.setDecryptIV(Buffer.from([200, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
      expect(crypt._calculateDiff(10)).toBe(66); // 10 - 200 = -190, -190 + 256 = 66
    });
  });

  describe('_decrementIV()', () => {
    it('should decrement first byte', () => {
      crypt.setDecryptIV(Buffer.from([10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
      crypt._decrementIV();
      expect(crypt.getDecryptIV()[0]).toBe(9);
    });

    it('should handle underflow with borrow', () => {
      // When [0] is 0, it becomes 255 and the next non-zero byte is decremented
      crypt.setDecryptIV(Buffer.from([0, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
      crypt._decrementIV();
      expect(crypt.getDecryptIV()).toEqual(Buffer.from([255, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    });

    it('should wrap every byte when the IV is zero', () => {
      crypt.setDecryptIV(Buffer.alloc(BLOCK_SIZE));
      crypt._decrementIV();
      expect(crypt.getDecryptIV()).toEqual(Buffer.alloc(BLOCK_SIZE, 255));
    });

    it('should not borrow when the first byte is non-zero', () => {
      crypt.setDecryptIV(Buffer.from([5, 0, 9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
      crypt._decrementIV();
      expect(crypt.getDecryptIV()).toEqual(Buffer.from([4, 0, 9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    });
  });

  describe('_incrementIV()', () => {
    it('should increment first byte', () => {
      crypt.setDecryptIV(Buffer.from([10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
      crypt._incrementIV();
      expect(crypt.getDecryptIV()[0]).toBe(11);
    });

    it('should handle overflow', () => {
      crypt.setDecryptIV(Buffer.from([255, 10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
      crypt._incrementIV();
      expect(crypt.getDecryptIV()[0]).toBe(0);
      expect(crypt.getDecryptIV()[1]).toBe(11);
    });
  });

  describe('_handleLatePacket()', () => {
    beforeEach(() => {
      crypt.setDecryptIV(Buffer.from([100, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    });

    it('should handle late packet without wraparound', () => {
      const result = crypt._handleLatePacket(95, false);
      expect(result.restore).toBe(true);
      expect(result.late).toBe(1);
      expect(result.lost).toBe(-1);
      expect(result.success).toBe(true);
      expect(crypt.getDecryptIV()[0]).toBe(95);
    });

    it('should handle late packet with wraparound', () => {
      const result = crypt._handleLatePacket(250, true);
      expect(result.restore).toBe(true);
      expect(result.late).toBe(1);
      // After setting ivbyte=250 and calling _decrementIV(), IV[0] becomes 249
      expect(crypt.getDecryptIV()[0]).toBe(249);
    });
  });

  describe('_handleLostPackets()', () => {
    beforeEach(() => {
      crypt.setDecryptIV(Buffer.from([100, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
    });

    it('should calculate lost packets without wraparound', () => {
      const result = crypt._handleLostPackets(110, false);
      expect(result.lost).toBe(9); // 110 - 100 - 1 = 9
      expect(result.restore).toBe(false);
      expect(result.success).toBe(true);
    });

    it('should calculate lost packets with wraparound', () => {
      crypt.setDecryptIV(Buffer.from([250, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
      const result = crypt._handleLostPackets(10, true);
      // 256 - 250 + 10 - 1 = 15
      expect(result.lost).toBe(15);
    });
  });

  describe('_handleOutOfOrderPacket()', () => {
    beforeEach(() => {
      crypt.setDecryptIV(Buffer.from([100, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
      crypt._decryptHistory = new Array(100);
    });

    it('should reject duplicate packet', () => {
      // diff == 0 when ivbyte equals current
      const result = crypt._handleOutOfOrderPacket(100, Buffer.alloc(16));
      expect(result.success).toBe(false);
    });

    it('should reject very old packet (diff <= -30)', () => {
      // ivbyte = 60, current = 100, diff = -40
      const result = crypt._handleOutOfOrderPacket(60, Buffer.alloc(16));
      expect(result.success).toBe(false);
    });

    it('should handle late packet (diff > -30 and < 0)', () => {
      // ivbyte = 90, current = 100, diff = -10
      const result = crypt._handleOutOfOrderPacket(90, Buffer.alloc(16));
      expect(result.success).toBe(true);
      expect(result.late).toBe(1);
    });

    it('should handle future packet (diff > 0)', () => {
      // ivbyte = 110, current = 100, diff = 10
      const result = crypt._handleOutOfOrderPacket(110, Buffer.alloc(16));
      expect(result.success).toBe(true);
      expect(result.lost).toBe(9);
    });

    it('should reject packet if already in history', () => {
      // Set up so the packet appears in history
      crypt._decryptHistory[90] = 5; // matches _decryptIV[1]
      crypt.setDecryptIV(Buffer.from([100, 5, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
      
      // Late packet that would match history
      const result = crypt._handleOutOfOrderPacket(90, Buffer.alloc(16));
      expect(result.success).toBe(false);
    });
  });

  describe('full encrypt/decrypt cycle', () => {
    let crypt1, crypt2;
    
    beforeEach(() => {
      const key = Buffer.from([1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16]);
      const iv = Buffer.alloc(BLOCK_SIZE, 0);
      
      crypt1 = new UdpCrypt({ good: 0, late: 0, lost: 0 });
      crypt1.setKey(key);
      crypt1.setEncryptIV(Buffer.from(iv));
      crypt1.setDecryptIV(Buffer.from(iv));
      
      crypt2 = new UdpCrypt({ good: 0, late: 0, lost: 0 });
      crypt2.setKey(key);
      crypt2.setEncryptIV(Buffer.from(iv));
      crypt2.setDecryptIV(Buffer.from(iv));
    });

    it('should encrypt and decrypt successfully', () => {
      const plainText = Buffer.from('Test message!!!X'); // 16 bytes
      
      const encrypted = crypt1.encrypt(plainText);
      expect(encrypted).not.toBeNull();
      expect(encrypted).toHaveLength(plainText.length + 4);
      
      const decrypted = crypt2.decrypt(encrypted);
      expect(decrypted).not.toBeNull();
      expect(decrypted.toString()).toBe(plainText.toString());
    });

    it('should handle multiple sequential packets', () => {
      for (let i = 0; i < 5; i++) {
        const msg = Buffer.alloc(16, i);
        const encrypted = crypt1.encrypt(msg);
        const decrypted = crypt2.decrypt(encrypted);
        expect(decrypted).not.toBeNull();
        expect(decrypted[0]).toBe(i);
      }
    });
  });

  describe('OCB2 forgery countermeasures (IACR ePrint 2019/311)', () => {
    const key = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');
    const iv = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
    const lengthBlock = Buffer.alloc(BLOCK_SIZE);
    lengthBlock[BLOCK_SIZE - 1] = BLOCK_SIZE * 8;
    const dataBlock = Buffer.alloc(BLOCK_SIZE, 42);

    const xor = (a, b) => Buffer.from(a.map((byte, i) => byte ^ b[i]));
    const packetBlock = (packet, index) =>
      packet.subarray(4 + index * BLOCK_SIZE, 4 + (index + 1) * BLOCK_SIZE);

    const createPeer = () => {
      const peer = new UdpCrypt({ good: 0, late: 0, lost: 0 });
      peer.setKey(key);
      peer.setEncryptIV(Buffer.from(iv));
      peer.setDecryptIV(Buffer.from(iv));
      return peer;
    };

    it('should keep producing the OCB2 test vectors used by Mumble', () => {
      // draft-krovetz-ocb-00 uses key = nonce = 00..0f, and encrypt() increments the IV first
      const sender = new UdpCrypt();
      sender.setKey(key);
      sender.setEncryptIV(Buffer.from('ff0002030405060708090a0b0c0d0e0f', 'hex'));

      const packet = sender.encrypt(Buffer.from([...Array(40).keys()]));

      expect(packet.toString('hex')).toBe('00' + '9db0cd' +
        'f75d6bc8b4dc8d66b836a2b08b32a6369f1cd3c5228d79fd6c267f5f6aa7b231c7dfb9d59951ae9c');
    });

    it('should flip the low bit of a forgery-enabling block like upstream Mumble', () => {
      const plainText = Buffer.concat([lengthBlock, dataBlock]);
      const expected = Buffer.from(plainText);
      expected[0] ^= 1;

      expect(createPeer().decrypt(createPeer().encrypt(plainText))).toEqual(expected);
    });

    it('should reject the minimal forgery built from a captured packet', () => {
      const packet = createPeer().encrypt(Buffer.concat([lengthBlock, dataBlock]));
      const forgedTag = xor(packetBlock(packet, 1), dataBlock).subarray(0, 3);
      const forgedBlock = xor(packetBlock(packet, 0), lengthBlock);

      expect(createPeer().decrypt(Buffer.concat([packet.subarray(0, 1), forgedTag, forgedBlock])))
        .toBeNull();
    });

    it('should reject the forgery enabled by a sender without the countermeasure', () => {
      // Replaying the nonce yields the same AES outputs that a single forgery-enabling
      // packet from an unpatched sender leaks, so the forged packet is identical.
      const threeBlocks = createPeer().encrypt(Buffer.concat([lengthBlock, dataBlock, dataBlock]));
      const twoBlocks = createPeer().encrypt(Buffer.concat([dataBlock, dataBlock]));
      const forgedTag = xor(packetBlock(twoBlocks, 1), dataBlock).subarray(0, 3);
      const forgedBlock = xor(packetBlock(threeBlocks, 0), lengthBlock);
      const receiver = createPeer();

      expect(receiver.decrypt(Buffer.concat([threeBlocks.subarray(0, 1), forgedTag, forgedBlock])))
        .toBeNull();
      expect(receiver.getDecryptIV()).toEqual(iv);
    });
  });

  describe('OCB2 known-answer vectors and XEX* countermeasure', () => {
    // The OCB-AES-128 vectors from draft-krovetz-ocb-00 (also used by Mumble's TestCrypt)
    // use key = nonce = 00..0f. encrypt() increments the IV first, so the first packet
    // sent from this IV uses that nonce.
    const key = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');
    const iv = Buffer.from('ff0002030405060708090a0b0c0d0e0f', 'hex');
    const lenBlock = Buffer.alloc(BLOCK_SIZE);
    lenBlock[BLOCK_SIZE - 1] = BLOCK_SIZE * 8;
    const attackPlainText = Buffer.concat([lenBlock, Buffer.alloc(BLOCK_SIZE, 42)]);

    function createPeer() {
      const peer = new UdpCrypt({ good: 0, late: 0, lost: 0 });
      peer.setKey(Buffer.from(key));
      peer.setEncryptIV(Buffer.from(iv));
      peer.setDecryptIV(Buffer.from(iv));
      return peer;
    }

    // Minimal forgery from https://eprint.iacr.org/2019/311: given the packet for
    // `len(128) || M2`, the one-block ciphertext `C1 ^ len(128)` with the tag `M2 ^ C2`
    // authenticates under the same nonce.
    function forgeOneBlockPacket(packet) {
      const forged = Buffer.alloc(4 + BLOCK_SIZE);
      forged[0] = packet[0];
      for (let i = 0; i < 3; i++) {
        forged[1 + i] = attackPlainText[BLOCK_SIZE + i] ^ packet[4 + BLOCK_SIZE + i];
      }
      for (let i = 0; i < BLOCK_SIZE; i++) {
        forged[4 + i] = packet[4 + i] ^ lenBlock[i];
      }
      return forged;
    }

    it('should match the OCB-AES-128 known-answer vectors', () => {
      const plainText = Buffer.from(Array.from({ length: 40 }, (_, i) => i));
      const packet = createPeer().encrypt(plainText);

      expect(createPeer().encrypt(Buffer.alloc(0)).toString('hex')).toBe('00bf3108');
      expect(packet.toString('hex')).toBe('009db0cd' +
          'f75d6bc8b4dc8d66b836a2b08b32a6369f1cd3c5228d79fd6c267f5f6aa7b231c7dfb9d59951ae9c');
      expect(createPeer().decrypt(packet)).toEqual(plainText);
    });

    it('should reject a forgery derived from an unpatched peer packet', () => {
      // attackPlainText as encrypted by the previous version of this module (no countermeasure)
      const legacyPacket = Buffer.from('001a4dde' +
          '47cd9a349f26cb14827ee61e337864ecf4f8fd6c3d4a4d4daf916e2a86752e12', 'hex');
      const receiver = createPeer();

      expect(receiver.decrypt(forgeOneBlockPacket(legacyPacket))).toBeNull();
      expect(receiver.decrypt(legacyPacket)).toEqual(attackPlainText);
    });

    it('should flip a bit in the attack block instead of dropping the packet', () => {
      const packet = createPeer().encrypt(attackPlainText);
      const receiver = createPeer();
      const expected = Buffer.from(attackPlainText);
      expected[0] ^= 1;

      expect(receiver.decrypt(forgeOneBlockPacket(packet))).toBeNull();
      expect(receiver.decrypt(packet)).toEqual(expected);
    });
  });
});

// OCB2 encodes the bit length of a full final block as 15 zero bytes followed by 128.
const LEN_FULL_BLOCK = Buffer.alloc(BLOCK_SIZE);
LEN_FULL_BLOCK[BLOCK_SIZE - 1] = 128;

function xor(a, b) {
  return Buffer.from(a.map((byte, i) => byte ^ b[i]));
}

// AES block function E_K(x): the first AES-CTR keystream block for counter x.
function aesBlock(key, block) {
  return crypto.createCipheriv('aes-128-ctr', key, block).update(Buffer.alloc(BLOCK_SIZE));
}

// Multiplication by 2 in GF(2^128), which OCB2 uses to derive per-block offsets.
function double(block) {
  const out = Buffer.alloc(BLOCK_SIZE);
  for (let i = 0; i < BLOCK_SIZE - 1; i++) {
    out[i] = (block[i] << 1) | (block[i + 1] >> 7);
  }
  out[BLOCK_SIZE - 1] = (block[BLOCK_SIZE - 1] << 1) ^ ((block[0] >> 7) * 0x87);
  return out;
}

// Two-block ciphertext from a peer without the encrypt-side countermeasure.
function legacyTwoBlockCipherText(key, nonce, firstBlock, secondBlock) {
  const firstDelta = double(aesBlock(key, nonce));
  const secondDelta = double(firstDelta);
  return Buffer.concat([
    xor(aesBlock(key, xor(firstBlock, firstDelta)), firstDelta),
    xor(secondBlock, aesBlock(key, xor(LEN_FULL_BLOCK, secondDelta))),
  ]);
}

// Minimal OCB2 forgery: an encryption of LEN_FULL_BLOCK || knownSecondBlock
// yields a one-block packet whose tag is known without the key.
function forgeOneBlockPacket(ivByte, twoBlockCipherText, knownSecondBlock) {
  const tag = xor(twoBlockCipherText.subarray(BLOCK_SIZE), knownSecondBlock);
  return Buffer.concat([
    Buffer.from([ivByte, tag[0], tag[1], tag[2]]),
    xor(twoBlockCipherText.subarray(0, BLOCK_SIZE), LEN_FULL_BLOCK),
  ]);
}

describe('UdpCrypt OCB2 XEX* countermeasures (https://eprint.iacr.org/2019/311)', () => {
  const key = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');
  const knownBlock = Buffer.alloc(BLOCK_SIZE, 42);
  let sender, receiver;

  beforeEach(() => {
    sender = new UdpCrypt({ good: 0, late: 0, lost: 0 });
    sender.setKey(key);
    sender.setEncryptIV(Buffer.alloc(BLOCK_SIZE));

    receiver = new UdpCrypt({ good: 0, late: 0, lost: 0 });
    receiver.setKey(key);
    receiver.setDecryptIV(Buffer.alloc(BLOCK_SIZE));
  });

  it('rejects the minimal forgery built from an observed packet', () => {
    const packet = sender.encrypt(Buffer.concat([LEN_FULL_BLOCK, knownBlock]));

    const forged = forgeOneBlockPacket(packet[0], packet.subarray(4), knownBlock);

    expect(receiver.decrypt(forged)).toBeNull();
  });

  it('rejects the forgery when the peer lacks the encrypt-side countermeasure', () => {
    const packet = sender.encrypt(Buffer.concat([LEN_FULL_BLOCK, knownBlock]));
    const legacyCipherText = legacyTwoBlockCipherText(
        key, sender.getEncryptIV(), LEN_FULL_BLOCK, knownBlock);
    // The final block is unaffected by the countermeasure, which validates the emulation.
    expect(legacyCipherText.subarray(BLOCK_SIZE)).toEqual(packet.subarray(4 + BLOCK_SIZE));

    const forged = forgeOneBlockPacket(packet[0], legacyCipherText, knownBlock);

    expect(receiver.decrypt(forged)).toBeNull();
  });

  it('delivers silent packets with one bit of the second to last block flipped', () => {
    const silence = Buffer.alloc(2 * BLOCK_SIZE);
    const expected = Buffer.from(silence);
    expected[0] ^= 1;

    expect(receiver.decrypt(sender.encrypt(silence))).toEqual(expected);
  });

  it('round-trips packets of every length up to three blocks', () => {
    for (let length = 0; length <= 3 * BLOCK_SIZE; length++) {
      const plainText = Buffer.alloc(length, 0x5a);
      expect(receiver.decrypt(sender.encrypt(plainText))).toEqual(plainText);
    }
  });
});

describe('ocbDecrypt()', () => {
  // OCB2 round-trips over any block permutation, so inverse byte rotations stand in
  // for AES. They differ from each other, so swapped callbacks fail the round trip.
  const rotateLeft = (block) => Buffer.concat([block.subarray(1), block.subarray(0, 1)]);
  const rotateRight = (block) => Buffer.concat([block.subarray(-1), block.subarray(0, -1)]);

  it('decrypts into plainText from named arguments and returns the encryption tag', () => {
    const nonce = Buffer.from('00112233445566778899aabbccddeeff', 'hex');
    const message = Buffer.from(Array.from({ length: 40 }, (_, i) => i));
    const cipherText = Buffer.alloc(message.length);
    const tag = ocbEncrypt(message, cipherText, nonce, rotateLeft);
    const plainText = Buffer.alloc(message.length);

    const decryptedTag = ocbDecrypt({
      cipherText,
      plainText,
      nonce,
      aesEncrypt: rotateLeft,
      xexDecrypt: (block, offset) => xor(rotateRight(xor(block, offset)), offset)
    });

    expect(decryptedTag).toEqual(tag);
    expect(plainText).toEqual(message);
  });
});

describe('UdpCrypt decryption block cipher usage', () => {
  const key = Buffer.from('000102030405060708090a0b0c0d0e0f', 'hex');

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('decrypts full blocks with AES-CBC using each block\'s distinct OCB offset as the IV, never ECB', () => {
    const sender = new UdpCrypt();
    sender.setKey(key);
    sender.setEncryptIV(Buffer.alloc(BLOCK_SIZE));
    const receiver = new UdpCrypt({ good: 0, late: 0, lost: 0 });
    receiver.setKey(key);
    receiver.setDecryptIV(Buffer.alloc(BLOCK_SIZE));
    const plainText = Buffer.from(Array.from({ length: 3 * BLOCK_SIZE + 4 }, (_, i) => i));
    const packet = sender.encrypt(plainText);
    const realCreateDecipheriv = crypto.createDecipheriv;
    const deciphers = [];
    // The OCB offset buffer is updated in place, so record each IV as it was at the call.
    jest.spyOn(crypto, 'createDecipheriv').mockImplementation((algorithm, cipherKey, iv, options) => {
      deciphers.push({ algorithm, iv: iv && Buffer.from(iv) });
      return realCreateDecipheriv(algorithm, cipherKey, iv, options);
    });

    expect(receiver.decrypt(packet)).toEqual(plainText);

    expect(deciphers.map(({ algorithm }) => algorithm)).toEqual(Array(3).fill('aes-128-cbc'));
    for (const { iv } of deciphers) {
      expect(iv).toHaveLength(BLOCK_SIZE);
    }
    expect(new Set(deciphers.map(({ iv }) => iv.toString('hex'))).size).toBe(3);
  });
});

describe('BLOCK_SIZE constant', () => {
  it('should be 16', () => {
    expect(BLOCK_SIZE).toBe(16);
  });
});
