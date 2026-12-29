// The pairing code as people type it, and the error every pairing step throws.

const CODE_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 10;

export function failure(code) {
  const error = new Error(`Station pairing: ${code}`);
  error.code = code;
  return error;
}

// Mirrors Station devices.rs normalize_code(): drop "-" and spaces,
// uppercase, exactly 10 symbols of the Crockford-style alphabet.
export function normalizePairingCode(input) {
  if (typeof input !== "string") throw failure("invalid_code");
  const code = input.replace(/[- ]/g, "").toUpperCase();
  if (code.length !== CODE_LENGTH || ![...code].every((c) => CODE_ALPHABET.includes(c))) {
    throw failure("invalid_code");
  }
  return code;
}
