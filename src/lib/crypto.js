// 共用 AES-256-GCM 加解密模組（相容 Node.js 22 與瀏覽器 WebCrypto）
//
// 密文二進位格式（.enc）：
//   Bytes  0..3  : Magic "NAPP" (0x4E 0x41 0x50 0x50)
//   Byte   4     : Format version (0x01)
//   Byte   5     : Key version (1..255，對應 Firestore appConfig/dataKey.version)
//   Bytes  6..7  : Reserved flags (0x00 0x00)
//   Bytes  8..19 : Random 12-byte IV（每個檔案獨立隨機產生）
//   Bytes 20..   : AES-256-GCM Ciphertext || 16-byte Auth Tag
//
// 8-byte header 一併作為 AES-GCM 的 AAD（Additional Authenticated Data），
// 防止標頭版本號或魔術位元組遭竄改。

export const MAGIC_BYTES = new Uint8Array([0x4e, 0x41, 0x50, 0x50]); // "NAPP"
export const FORMAT_VERSION = 1;
export const HEADER_LEN = 8;
export const IV_LEN = 12;
export const AUTH_TAG_LEN = 16;
export const MIN_ENCRYPTED_LEN = HEADER_LEN + IV_LEN + AUTH_TAG_LEN;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function getSubtle() {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('瀏覽器或執行環境不支援 WebCrypto（請透過 HTTPS 或 localhost 開啟）');
  }
  return subtle;
}

function toUint8Array(input) {
  if (input instanceof Uint8Array) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  if (input instanceof ArrayBuffer) {
    return new Uint8Array(input);
  }
  if (ArrayBuffer.isView(input)) {
    return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  }
  throw new TypeError('加解密輸入必須為 Uint8Array 或 ArrayBuffer');
}

/** 將 base64（相容 base64url）金鑰字串解碼為 32-byte Uint8Array */
export function decodeBase64Key(base64Str) {
  if (typeof base64Str !== 'string' || !base64Str.trim()) {
    throw new Error('加密金鑰不可為空');
  }
  const normalized = base64Str.trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.length % 4 === 0
    ? normalized
    : normalized + '='.repeat(4 - (normalized.length % 4));
  let binary;
  try {
    binary = atob(padded);
  } catch {
    throw new Error('加密金鑰不是有效的 base64 字串');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  if (bytes.byteLength !== 32) {
    throw new Error(`加密金鑰長度錯誤：解碼後須為 32 bytes（目前為 ${bytes.byteLength} bytes）`);
  }
  return bytes;
}

/** 匯入 base64 32-byte 金鑰為 WebCrypto AES-256-GCM CryptoKey */
export async function importDataKey(base64Str, { usages = ['decrypt'], extractable = false } = {}) {
  const raw = decodeBase64Key(base64Str);
  try {
    return await getSubtle().importKey(
      'raw',
      raw,
      { name: 'AES-GCM', length: 256 },
      extractable,
      usages,
    );
  } finally {
    raw.fill(0);
  }
}

/** 解析 .enc 檔案標頭與分段（不執行解密） */
export function parseHeader(input) {
  const bytes = toUint8Array(input);
  if (bytes.byteLength < MIN_ENCRYPTED_LEN) {
    throw new Error('加密資料檔長度不足，可能已損毀或非有效密文');
  }
  for (let i = 0; i < MAGIC_BYTES.length; i++) {
    if (bytes[i] !== MAGIC_BYTES[i]) {
      throw new Error('加密資料檔標頭不符（缺少 NAPP 標記）');
    }
  }
  const formatVersion = bytes[4];
  if (formatVersion !== FORMAT_VERSION) {
    throw new Error(`不支援的加密資料格式版本：v${formatVersion}`);
  }
  const keyVersion = bytes[5];
  const flags = (bytes[6] << 8) | bytes[7];
  const header = bytes.subarray(0, HEADER_LEN);
  const iv = bytes.subarray(HEADER_LEN, HEADER_LEN + IV_LEN);
  const ciphertext = bytes.subarray(HEADER_LEN + IV_LEN);
  return { formatVersion, keyVersion, flags, header, iv, ciphertext };
}

/** 以 AES-256-GCM 加密位元組，每次產生獨立隨機 12-byte IV */
export async function encryptBytes(plainInput, cryptoKey, { keyVersion = 1 } = {}) {
  const kv = Number(keyVersion);
  if (!Number.isInteger(kv) || kv < 1 || kv > 255) {
    throw new Error(`無效的金鑰版本號：${keyVersion}（須為 1..255 整數）`);
  }
  const plain = toUint8Array(plainInput);
  const header = new Uint8Array([
    MAGIC_BYTES[0], MAGIC_BYTES[1], MAGIC_BYTES[2], MAGIC_BYTES[3],
    FORMAT_VERSION,
    kv,
    0x00,
    0x00,
  ]);
  const iv = new Uint8Array(IV_LEN);
  globalThis.crypto.getRandomValues(iv);

  const cipherBuf = await getSubtle().encrypt(
    { name: 'AES-GCM', iv, additionalData: header, tagLength: AUTH_TAG_LEN * 8 },
    cryptoKey,
    plain,
  );
  const cipher = new Uint8Array(cipherBuf);
  const out = new Uint8Array(HEADER_LEN + IV_LEN + cipher.byteLength);
  out.set(header, 0);
  out.set(iv, HEADER_LEN);
  out.set(cipher, HEADER_LEN + IV_LEN);
  return out;
}

/** 解密 .enc 位元組，回傳 { plain, formatVersion, keyVersion } */
export async function decryptBytes(encInput, cryptoKey) {
  const { formatVersion, keyVersion, header, iv, ciphertext } = parseHeader(encInput);
  const plainBuf = await getSubtle().decrypt(
    { name: 'AES-GCM', iv, additionalData: header, tagLength: AUTH_TAG_LEN * 8 },
    cryptoKey,
    ciphertext,
  );
  return {
    plain: new Uint8Array(plainBuf),
    formatVersion,
    keyVersion,
  };
}

export async function encryptJSON(value, cryptoKey, opts) {
  const plain = textEncoder.encode(JSON.stringify(value));
  return encryptBytes(plain, cryptoKey, opts);
}

export async function decryptJSON(encInput, cryptoKey) {
  const { plain, formatVersion, keyVersion } = await decryptBytes(encInput, cryptoKey);
  return {
    data: JSON.parse(textDecoder.decode(plain)),
    formatVersion,
    keyVersion,
  };
}

const MIME_MAP = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
};

/** 依原始檔名（可帶 .enc 後綴）推斷圖片 MIME type */
export function mimeFromPath(filePath = '') {
  const clean = String(filePath).replace(/\.enc$/i, '');
  const ext = (clean.match(/\.([a-z0-9]+)$/i) || [, ''])[1].toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}
