// Pure input validation helpers. Kept free of SDK, wallet and browser imports so
// they can be unit-tested with `node --test`.

export const MAX_METADATA_URI_LENGTH = 2048;

const INVALID_METADATA_URI = 'Metadata URI must contain a valid HTTPS URL, IPFS content identifier or Arweave transaction identifier.';

/** Returns the trimmed metadata URI or throws a user-readable Error. */
export function validateMetadataUri(value) {
  const uri = String(value ?? '').trim();
  if (uri.length > MAX_METADATA_URI_LENGTH || /\s/.test(uri)) {
    throw new Error('Metadata URI must be a valid URI no longer than ' + MAX_METADATA_URI_LENGTH + ' characters, without whitespace.');
  }
  if (/^https:\/\//i.test(uri)) {
    let parsed;
    try {
      parsed = new URL(uri);
    } catch {
      throw new Error(INVALID_METADATA_URI);
    }
    if (!parsed.hostname || parsed.username || parsed.password) throw new Error(INVALID_METADATA_URI);
  } else if (/^ipfs:\/\//i.test(uri)) {
    if (!uri.slice(7).split(/[?#]/)[0]) throw new Error(INVALID_METADATA_URI);
  } else if (/^ar:\/\//i.test(uri)) {
    if (!uri.slice(5).split(/[?#]/)[0]) throw new Error(INVALID_METADATA_URI);
  } else {
    throw new Error(INVALID_METADATA_URI);
  }
  return uri;
}

/** True for canonical positive integers such as "1" or "4021" (no sign, no leading zero, no decimals). */
export function isPositiveIntegerString(value) {
  return /^[1-9]\d*$/.test(String(value ?? ''));
}

export function isValidTokenSymbol(value) {
  return /^[A-Za-z0-9]{2,12}$/.test(String(value ?? '').trim());
}
