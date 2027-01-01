import { createHash, randomBytes } from "node:crypto";

const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

// 24 independent five-bit symbols. Hyphens and case are for human readers.
export function newCode(prefix: "CF" | "RESET") {
  const symbols = Array.from(randomBytes(24), byte => alphabet[byte & 31]).join("");
  return prefix + "-" + symbols.match(/.{4}/g)!.join("-");
}

export function codeDigest(code: string) {
  const compact = code.replace(/[\s-]/g, "").toUpperCase();
  return createHash("sha256").update(compact).digest();
}
