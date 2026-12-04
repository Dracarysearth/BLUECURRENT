import test from 'node:test';
import assert from 'node:assert/strict';
import { renderAppleTouchIcon, renderOgImage } from '../scripts/generate-og-image.mjs';

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function dimensions(png) {
  return { width: png.readUInt32BE(16), height: png.readUInt32BE(20) };
}

test('share image is a valid 1200x630 PNG', () => {
  const png = renderOgImage();
  assert.deepEqual([...png.subarray(0, 8)], PNG_SIGNATURE);
  assert.deepEqual(dimensions(png), { width: 1200, height: 630 });
  assert.ok(png.length > 10_000, 'The image should contain real content.');
});

test('iOS home-screen icon is a valid 180x180 PNG', () => {
  const png = renderAppleTouchIcon();
  assert.deepEqual([...png.subarray(0, 8)], PNG_SIGNATURE);
  assert.deepEqual(dimensions(png), { width: 180, height: 180 });
});

test('image generation is deterministic', () => {
  assert.ok(renderOgImage().equals(renderOgImage()));
});
