import { Vector2 } from './types.js';

export function startPreciseInterval(callback: Function, intervalMs: number) {
  let expected = performance.now() + intervalMs;

  function step() {
    const now = performance.now();
    const drift = now - expected;
    callback();
    expected += intervalMs;
    setTimeout(step, Math.max(0, intervalMs - drift));
  }

  setTimeout(step, intervalMs);
}

export function vectorDistance(a: Vector2, b: Vector2) {
  return Math.sqrt(Math.pow(b.x - a.x, 2) + Math.pow(b.y - a.y, 2));
}
