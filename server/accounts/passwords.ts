import { argon2, randomBytes, timingSafeEqual } from "node:crypto";
import { promisify, toUSVString } from "node:util";

const derive = promisify(argon2);
const cost = { memory: 19 * 1024, passes: 2, parallelism: 1, tagLength: 32 };
const prefix = `$argon2id$v=19$m=${cost.memory},t=${cost.passes},p=${cost.parallelism}$`;

function encode(bytes: Buffer) {
  return bytes.toString("base64").replace(/=+$/, "");
}

// Preserve whitespace and count Unicode code points rather than UTF-16 units.
export function validPassword(password: string) {
  if (typeof password !== "string" || password.length > 256 || toUSVString(password) !== password) return false;
  const length = Array.from(password).length;
  return length >= 15 && length <= 128;
}

export async function hashPassword(password: string) {
  if (!validPassword(password)) throw new Error("Use a password of 15 to 128 characters.");
  const nonce = randomBytes(16);
  const hash = await derive("argon2id", { ...cost, message: password, nonce });
  return prefix + encode(nonce) + "$" + encode(hash);
}

// Accept only our known cost profile. A malformed record must never be
// allowed to choose the amount of memory or work spent on verification.
export async function verifyPassword(password: string, encoded: string) {
  if (!validPassword(password) || !encoded.startsWith(prefix)) return false;
  const fields = encoded.slice(prefix.length).split("$");
  if (fields.length !== 2) return false;
  const nonce = Buffer.from(fields[0]!, "base64");
  const expected = Buffer.from(fields[1]!, "base64");
  if (nonce.length !== 16 || expected.length !== cost.tagLength ||
      encode(nonce) !== fields[0] || encode(expected) !== fields[1]) return false;
  const actual = await derive("argon2id", { ...cost, message: password, nonce });
  return timingSafeEqual(expected, actual);
}
