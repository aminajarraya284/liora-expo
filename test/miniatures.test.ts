import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { frameStep, VIEW_COUNT } from '../src/components/turntable';
import { SECTIONS } from '../src/sections';

test('chaque rubrique a une planche composée de vues carrées de même taille', () => {
  const root = join(process.cwd(), 'assets', 'objets');
  const names = readdirSync(root).filter(file => file.endsWith('.png'));
  for (const key of Object.keys(SECTIONS)) assert.ok(names.includes(`${key}.png`), key);
  for (const name of names) {
    const png = readFileSync(join(root, name));
    assert.equal(png.toString('ascii', 12, 16), 'IHDR', name);
    assert.equal(png.readUInt32BE(16), png.readUInt32BE(20) * VIEW_COUNT, name);
  }
});

test('la rotation parcourt toutes les vues et revient sans chevaucher deux images', () => {
  const last = VIEW_COUNT - 1;
  const views = new Set<number>();
  for (let tick = 0; tick <= 1000; tick++) {
    const t = frameStep(tick / 1000);
    const frame = 2 * last * Math.min(t, 1 - t);
    assert.ok(Math.abs(frame - Math.round(frame)) < 1e-10);
    views.add(Math.round(frame));
  }
  assert.equal(frameStep(0), 0);
  assert.equal(frameStep(0.5), 0.5);
  assert.equal(frameStep(1), 1);
  assert.equal(views.size, VIEW_COUNT);
});
