const crypto = require('crypto');

const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, keylen: 64 };

function hashSecret(secret) {
  return new Promise((resolve, reject) => {
    const salt = crypto.randomBytes(16).toString('hex');
    crypto.scrypt(secret, salt, SCRYPT_PARAMS.keylen, SCRYPT_PARAMS, (err, key) => {
      if (err) return reject(err);
      resolve(`${salt}:${key.toString('hex')}`);
    });
  });
}

function verifySecret(secret, storedHash) {
  return new Promise((resolve, reject) => {
    const [salt, keyHex] = storedHash.split(':');
    if (!salt || !keyHex) return resolve(false);
    crypto.scrypt(secret, salt, SCRYPT_PARAMS.keylen, SCRYPT_PARAMS, (err, derived) => {
      if (err) return reject(err);
      try {
        const stored = Buffer.from(keyHex, 'hex');
        resolve(crypto.timingSafeEqual(stored, derived));
      } catch {
        resolve(false);
      }
    });
  });
}

function generateSessionId() {
  return crypto.randomUUID();
}

function generateRoomId() {
  return crypto.randomBytes(16).toString('hex');
}

function generateRoomSecret() {
  return crypto.randomBytes(24).toString('base64url');
}

module.exports = { hashSecret, verifySecret, generateSessionId, generateRoomId, generateRoomSecret };
