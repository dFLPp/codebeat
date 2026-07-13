/**
 * Deterministic cover art for library items. A track/problem has no artwork of
 * its own, so we synthesize a stable gradient from its id — no assets, no
 * randomness, no clock. Same id ⇒ same style, which keeps a card's swatch fixed
 * across reloads and lets tests assert exact output.
 */

/** FNV-1a over the id's char codes — a cheap, well-distributed 32-bit hash. */
function hashString(id: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    hash ^= id.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * A CSS gradient background derived from `id`. Two hues (kept ≥40° apart so the
 * blend always reads as two colors) and a diagonal angle come from disjoint
 * slices of the hash, so visually adjacent ids still diverge.
 */
export function artworkStyle(id: string): { background: string } {
  const hash = hashString(id);
  const hue1 = hash % 360;
  const hue2 = (hue1 + 40 + ((hash >>> 9) % 160)) % 360;
  const angle = (hash >>> 4) % 360;
  return {
    background:
      `linear-gradient(${angle}deg, ` +
      `hsl(${hue1} 68% 46%), hsl(${hue2} 62% 34%))`,
  };
}
