/**
 * Tier-3 spark field for the vibe combo: rising NOTE-COLORED motes off the
 * bottom and side screen edges while the player is fully locked in — the
 * game's own language (tap blue / downbeat gold / shift purple), not fire.
 * Deliberately tiny — a hard particle cap, additive blending, and a step()
 * that costs nothing once the field is empty. The vibe driver steps it only
 * at tier 3 (plus a grace tail so live sparks die out instead of vanishing
 * when the tier drops).
 *
 * Uses Math.random like the rest of the UI layer (see Learn's shuffle):
 * non-determinism stays out of the tested game logic; this module is
 * paint-only.
 */

export const MAX_SPARKS = 150;

export interface SparkPalette {
  /** Tap-note color. */
  normal: string;
  /** Downbeat color. */
  accent: string;
  /** Shift-chord color. */
  shift: string;
}

interface Spark {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Remaining seconds; alpha and size ride the fraction left. */
  life: number;
  maxLife: number;
  size: number;
  /** Per-particle wobble phase so the swarm doesn't sway in unison. */
  seed: number;
  color: string;
}

export interface SparkField {
  /**
   * Advance and paint one frame. `intensity` (0..1) scales the spawn rate;
   * 0 spawns nothing but still advances live sparks. Returns the live count
   * so the driver can stop calling once the field drains.
   */
  step(dtSec: number, intensity: number): number;
  /** Drop all particles and clear the canvas (overlay hidden / teardown). */
  clear(): void;
}

/** Spawns/sec at full intensity, split across bottom + side edges. */
const SPAWN_RATE = 90;
const BUOYANCY = -55; // px/s² (upward)
const WOBBLE_HZ = 2.2;
const WOBBLE_PX_S = 26;

export function createSparkField(
  canvas: HTMLCanvasElement,
  palette: SparkPalette,
): SparkField {
  const ctx = canvas.getContext('2d');
  const sparks: Spark[] = [];
  // Blue-heavy like the charts themselves: taps dominate, downbeats accent,
  // shift-purple is the rare glint.
  const colors = [
    palette.normal,
    palette.normal,
    palette.normal,
    palette.accent,
    palette.accent,
    palette.shift,
  ];
  let spawnDebt = 0;
  let clock = 0;
  let dpr = -1;
  let cssW = -1;
  let cssH = -1;

  function fit(): void {
    const rect = canvas.getBoundingClientRect();
    const nextDpr = window.devicePixelRatio || 1;
    if (rect.width === cssW && rect.height === cssH && nextDpr === dpr) return;
    cssW = rect.width;
    cssH = rect.height;
    dpr = nextDpr;
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));
  }

  function spawn(): void {
    // 70% rise from the bottom edge, 15% from each side edge.
    const roll = Math.random();
    let x: number;
    let y: number;
    let vx: number;
    if (roll < 0.7) {
      x = Math.random() * cssW;
      y = cssH + 4;
      vx = (Math.random() - 0.5) * 20;
    } else {
      const left = roll < 0.85;
      x = left ? -4 : cssW + 4;
      y = cssH * (0.35 + Math.random() * 0.65);
      vx = (left ? 1 : -1) * (10 + Math.random() * 25);
    }
    const maxLife = 0.8 + Math.random() * 0.6;
    sparks.push({
      x,
      y,
      vx,
      vy: -(30 + Math.random() * 50),
      life: maxLife,
      maxLife,
      size: 1.5 + Math.random() * 1.8,
      seed: Math.random() * Math.PI * 2,
      color: colors[Math.floor(Math.random() * colors.length)],
    });
  }

  return {
    step(dtSec: number, intensity: number): number {
      if (!ctx) return 0;
      fit();
      clock += dtSec;

      spawnDebt += SPAWN_RATE * Math.max(0, Math.min(1, intensity)) * dtSec;
      while (spawnDebt >= 1 && sparks.length < MAX_SPARKS) {
        spawnDebt -= 1;
        spawn();
      }
      spawnDebt = Math.min(spawnDebt, 3); // never bank a burst across a stall

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);
      ctx.globalCompositeOperation = 'lighter';

      for (let i = sparks.length - 1; i >= 0; i--) {
        const p = sparks[i];
        p.life -= dtSec;
        if (p.life <= 0 || p.y < -8) {
          sparks.splice(i, 1);
          continue;
        }
        p.vy += BUOYANCY * dtSec;
        p.x += (p.vx + Math.sin(clock * WOBBLE_HZ * Math.PI * 2 + p.seed) * WOBBLE_PX_S) * dtSec;
        p.y += p.vy * dtSec;

        const frac = p.life / p.maxLife;
        ctx.globalAlpha = 0.65 * frac;
        ctx.fillStyle = p.color;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * (0.6 + 0.4 * frac), 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      return sparks.length;
    },
    clear(): void {
      sparks.length = 0;
      spawnDebt = 0;
      if (ctx && cssW > 0) ctx.clearRect(0, 0, cssW, cssH);
    },
  };
}
