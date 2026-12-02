import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createId,
  loadActivity,
  loadDrafts,
  persistActivity,
  persistDrafts,
  upsertDraft,
} from '../src/lib/storage.js';

function installStorage({ failWrites = false, initial = {} } = {}) {
  const values = new Map(Object.entries(initial));
  globalThis.window = {
    localStorage: {
      getItem(key) { return values.has(key) ? values.get(key) : null; },
      setItem(key, value) {
        if (failWrites) throw new Error('QuotaExceededError');
        values.set(key, value);
      },
    },
  };
  return values;
}

test('drafts and activity round-trip through browser storage', () => {
  installStorage();
  const drafts = [{ id: 'draft-1', name: 'Test Token' }];
  const activity = [{ id: 'tx-1', status: 'pending' }];

  assert.equal(persistDrafts(drafts), true);
  assert.equal(persistActivity(activity), true);
  assert.deepEqual(loadDrafts(), drafts);
  assert.deepEqual(loadActivity(), activity);
});

test('storage write failures are reported instead of treated as success', () => {
  installStorage({ failWrites: true });
  assert.equal(persistDrafts([{ id: 'draft-1' }]), false);
  assert.equal(persistActivity([{ id: 'tx-1' }]), false);
});

test('corrupt stored JSON falls back to an empty collection', () => {
  installStorage({
    initial: {
      'ammora-blueprint:drafts:v1': '{broken',
      'ammora-blueprint:activity:v1': 'not-json',
    },
  });
  assert.deepEqual(loadDrafts(), []);
  assert.deepEqual(loadActivity(), []);
});

test('valid JSON that is not an array of objects falls back to an empty collection', () => {
  installStorage({
    initial: {
      'ammora-blueprint:drafts:v1': '{"id":"draft-1"}',
      'ammora-blueprint:activity:v1': '"a string"',
    },
  });
  assert.deepEqual(loadDrafts(), []);
  assert.deepEqual(loadActivity(), []);
});

test('non-object entries are dropped from stored collections', () => {
  installStorage({
    initial: {
      'ammora-blueprint:drafts:v1': JSON.stringify([{ id: 'ok' }, null, 7, 'x', [1]]),
    },
  });
  assert.deepEqual(loadDrafts(), [{ id: 'ok' }]);
});

test('updating a draft preserves its original creation timestamp', () => {
  const createdAt = '2026-01-01T00:00:00.000Z';
  const original = [{ id: 'draft-1', name: 'Original', createdAt, updatedAt: createdAt }];
  const updated = upsertDraft(original, { id: 'draft-1', name: 'Updated' });

  assert.equal(updated.length, 1);
  assert.equal(updated[0].name, 'Updated');
  assert.equal(updated[0].createdAt, createdAt);
  assert.notEqual(updated[0].updatedAt, createdAt);
});

test('new drafts receive stable identifiers and timestamps', () => {
  const id = createId();
  assert.equal(typeof id, 'string');
  assert.ok(id.length > 5);

  const next = upsertDraft([], { id, name: 'New Token' });
  assert.equal(next.length, 1);
  assert.ok(next[0].createdAt);
  assert.equal(next[0].createdAt, next[0].updatedAt);
});
