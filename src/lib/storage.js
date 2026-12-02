const KEYS = {
  drafts: 'ammora-blueprint:drafts:v1',
  activity: 'ammora-blueprint:activity:v1',
};

// Stored collections are always arrays of objects. Anything else (corrupt JSON,
// a manually edited value, data from another app) falls back to an empty list so
// the UI never crashes on `.map` / `.some`.
function readList(key) {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item) => item && typeof item === 'object' && !Array.isArray(item))
      : [];
  } catch {
    return [];
  }
}

function write(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export const loadDrafts = () => readList(KEYS.drafts);
export const loadActivity = () => readList(KEYS.activity);
export const persistDrafts = (items) => write(KEYS.drafts, items);
export const persistActivity = (items) => write(KEYS.activity, items);

export function upsertDraft(items, draft) {
  const exists = items.some((item) => item.id === draft.id);
  const now = new Date().toISOString();
  return exists
    ? items.map((item) => item.id === draft.id
      ? { ...item, ...draft, createdAt: item.createdAt || draft.createdAt || now, updatedAt: now }
      : item)
    : [{ ...draft, createdAt: now, updatedAt: now }, ...items];
}

export function createId() {
  return globalThis.crypto?.randomUUID?.() ?? ('draft-' + Date.now() + '-' + Math.random().toString(16).slice(2));
}
