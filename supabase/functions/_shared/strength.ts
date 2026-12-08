// Password strength, 0 (very weak) to 4 (strong). Pure TypeScript, used by the import.
// A small, dependency-free estimate: length, character variety, and common patterns.

const COMMON = new Set([
  "password", "123456", "12345678", "123456789", "qwerty", "abc123", "111111", "123123", "letmein", "welcome",
  "monkey", "dragon", "iloveyou", "admin", "login", "princess", "sunshine", "football", "baseball", "master",
  "shadow", "superman", "trustno1", "passw0rd", "password1", "qwerty123", "1q2w3e4r", "000000", "654321", "starwars",
]);

export function strength(pw: string): { score: 0 | 1 | 2 | 3 | 4; reasons: string[] } {
  const reasons: string[] = [];
  if (!pw) return { score: 0, reasons: ["No password saved"] };
  const lower = pw.toLowerCase();
  if (COMMON.has(lower) || COMMON.has(lower.replace(/[^a-z0-9]/g, ""))) return { score: 0, reasons: ["One of the most common passwords"] };
  let pool = 0;
  if (/[a-z]/.test(pw)) pool += 26;
  if (/[A-Z]/.test(pw)) pool += 26;
  if (/[0-9]/.test(pw)) pool += 10;
  if (/[^a-zA-Z0-9]/.test(pw)) pool += 33;
  let bits = pw.length * Math.log2(Math.max(pool, 1));
  if (/(.)\1{2,}/.test(pw)) {
    bits -= 10;
    reasons.push("Repeats the same character");
  }
  if (/(0123|1234|2345|3456|4567|5678|6789|abcd|bcde|qwer|asdf|zxcv)/i.test(pw)) {
    bits -= 12;
    reasons.push("Contains a keyboard or number sequence");
  }
  if (/^[a-z]+\d{1,4}[!.]?$/i.test(pw)) {
    bits -= 15;
    reasons.push("A word followed by a few digits");
  }
  if (/(19|20)\d{2}/.test(pw)) {
    bits -= 6;
    reasons.push("Contains a year");
  }
  if (pw.length < 8) reasons.push("Shorter than 8 characters");
  const score = bits < 28 ? 0 : bits < 40 ? 1 : bits < 55 ? 2 : bits < 70 ? 3 : 4;
  return { score: score as 0 | 1 | 2 | 3 | 4, reasons };
}

export const isWeak = (pw: string) => strength(pw).score <= 1;
