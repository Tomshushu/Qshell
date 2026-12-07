const LEGACY_SHA256_SALT = "sw-ce-app-lock-v1:";
const PBKDF2_PREFIX = "pbkdf2-v1";
const PBKDF2_ITERATIONS = 100_000;
const PBKDF2_SALT_BYTES = 16;
const PBKDF2_KEY_BITS = 256;

/** 应用锁类型：密码/PIN ("password") 或九点图案锁 ("pattern") */
export type AppLockType = "password" | "pattern";

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function constantTimeEqualBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

async function derivePbkdf2Bits(
  password: string,
  salt: Uint8Array,
  iterations: number,
): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode(password),
    "PBKDF2",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "PBKDF2",
      hash: "SHA-256",
      salt: salt as Uint8Array<ArrayBuffer>,
      iterations,
    },
    baseKey,
    PBKDF2_KEY_BITS,
  );
  return new Uint8Array(bits);
}

/** 兼容旧版单轮 SHA-256 哈希的校验 */
async function hashLegacySha256(normalizedPassword: string): Promise<Uint8Array> {
  const data = new TextEncoder().encode(LEGACY_SHA256_SALT + normalizedPassword);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return new Uint8Array(digest);
}

/** 判断存储的哈希是否为旧版静态盐单轮 SHA-256 格式（需在解锁时静默升级） */
export function isLegacyAppLockHash(
  expectedHash: string | null | undefined,
): boolean {
  return Boolean(expectedHash && !expectedHash.startsWith(`${PBKDF2_PREFIX}$`));
}

/**
 * 计算应用锁密码的随机盐 PBKDF2-HMAC-SHA256 哈希
 * 格式：`pbkdf2-v1$<iterations>$<saltHex>$<hashHex>`
 */
export async function hashAppLockPassword(password: string): Promise<string> {
  const normalized = password.trim();
  const salt = crypto.getRandomValues(new Uint8Array(PBKDF2_SALT_BYTES));
  const derived = await derivePbkdf2Bits(normalized, salt, PBKDF2_ITERATIONS);
  return `${PBKDF2_PREFIX}$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(derived)}`;
}

/**
 * 校验输入密码与存储的哈希是否一致（支持新版 PBKDF2 与旧版 SHA-256 平滑兼容）
 */
export async function verifyAppLockPassword(
  password: string,
  expectedHash: string | null | undefined,
): Promise<boolean> {
  if (!expectedHash) return false;
  const normalized = password.trim();

  if (expectedHash.startsWith(`${PBKDF2_PREFIX}$`)) {
    const parts = expectedHash.split("$");
    if (parts.length !== 4) return false;
    const iterations = Number.parseInt(parts[1], 10);
    if (!Number.isFinite(iterations) || iterations < 10_000 || iterations > 10_000_000) {
      return false;
    }
    const salt = hexToBytes(parts[2]);
    const expectedBytes = hexToBytes(parts[3]);
    if (!salt || salt.length < 8 || !expectedBytes || expectedBytes.length !== PBKDF2_KEY_BITS / 8) {
      return false;
    }
    const actualBytes = await derivePbkdf2Bits(normalized, salt, iterations);
    return constantTimeEqualBytes(actualBytes, expectedBytes);
  }

  const expectedLegacyBytes = hexToBytes(expectedHash);
  if (!expectedLegacyBytes) return false;
  const actualLegacyBytes = await hashLegacySha256(normalized);
  return constantTimeEqualBytes(actualLegacyBytes, expectedLegacyBytes);
}

/** 图案锁至少连接的点数 */
export const MIN_PATTERN_POINTS = 4;

/**
 * 将九宫格手势点索引数组（0~8）序列化为统一格式的密码字符串
 * 示例：[0, 1, 2, 4, 6] => "pattern:0-1-2-4-6"
 */
export function patternToKey(pattern: number[]): string {
  return `pattern:${pattern.join("-")}`;
}

/**
 * 手机图案锁原生手感：相邻跨点跳跃时的中间穿透点映射
 * 例如从 0 跳到 2 时，若 1 尚未被连上，自动穿透连接点 1
 */
export const INTERMEDIATE_POINTS: Record<string, number> = {
  "0-2": 1,
  "2-0": 1,
  "0-6": 3,
  "6-0": 3,
  "0-8": 4,
  "8-0": 4,
  "1-7": 4,
  "7-1": 4,
  "2-6": 4,
  "6-2": 4,
  "2-8": 5,
  "8-2": 5,
  "3-5": 4,
  "5-3": 4,
  "6-8": 7,
  "8-6": 7,
};
