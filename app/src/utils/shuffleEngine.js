/*
 * Weighted, non-repeating shuffle queue.
 *  - Favorites get 2 entries per cycle, regular photos get 1.
 *  - Fisher-Yates per cycle; adjacent duplicates are moved apart.
 *  - The first photo of a new cycle never equals the last photo of the previous cycle.
 *  - Sequential mode uses the exact manual order from Manage Photos.
 */

export function fisherYates(arr, rnd = Math.random) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/* Spread out equal neighbours without ever looping forever. */
function separateAdjacent(list) {
  const a = list.slice();
  for (let i = 1; i < a.length; i++) {
    if (a[i] !== a[i - 1]) continue;
    let swapAt = -1;
    for (let j = i + 1; j < a.length; j++) {
      if (a[j] !== a[i - 1] && (j + 1 >= a.length || a[j + 1] !== a[i])) { swapAt = j; break; }
    }
    if (swapAt > 0) [a[i], a[swapAt]] = [a[swapAt], a[i]];
  }
  return a;
}

/* Build one cycle from photos: [{id, favorite}] */
export function buildCycle(photos, lastPhotoId = null, rnd = Math.random) {
  if (!photos.length) return [];
  let pool = [];
  photos.forEach((p) => {
    pool.push(p.id);
    if (p.favorite) pool.push(p.id);
  });
  let cycle = separateAdjacent(fisherYates(pool, rnd));
  if (lastPhotoId && cycle.length > 1 && cycle[0] === lastPhotoId) {
    const k = cycle.findIndex((id) => id !== lastPhotoId);
    if (k > 0) [cycle[0], cycle[k]] = [cycle[k], cycle[0]];
  }
  return cycle;
}

export function sequentialCycle(photos) {
  return photos.map((p) => p.id);
}

/*
 * Queue controller. `photos` is the live array from the library; call
 * `rebuild(photos)` whenever photos are added, rotated, deleted or reordered.
 */
export class ShuffleQueue {
  constructor({ shuffle = true, photos = [] } = {}) {
    this.shuffle = shuffle;
    this.cursor = 0;
    this.lastPhotoId = null;
    this.queue = [];
    this.rebuild(photos, { keepCursor: false });
  }

  rebuild(photos, { keepCursor = true } = {}) {
    const currentId = keepCursor ? this.queue[this.cursor] : null;
    this.photos = photos;
    const ids = this.shuffle ? buildCycle(photos, this.lastPhotoId) : sequentialCycle(photos);
    this.queue = ids;
    if (keepCursor && currentId && ids.includes(currentId)) {
      this.cursor = ids.indexOf(currentId);
    } else {
      this.cursor = 0;
    }
    if (this.cursor >= ids.length) this.cursor = 0;
  }

  setShuffle(on) {
    this.shuffle = on;
    this.rebuild(this.photos, { keepCursor: true });
  }

  current() {
    return this.queue[this.cursor] ?? null;
  }

  next() {
    if (!this.queue.length) return null;
    this.cursor += 1;
    if (this.cursor >= this.queue.length) {
      this.lastPhotoId = this.queue[this.queue.length - 1];
      this.queue = this.shuffle ? buildCycle(this.photos, this.lastPhotoId) : sequentialCycle(this.photos);
      this.cursor = 0;
    }
    return this.current();
  }

  prev() {
    if (!this.queue.length) return null;
    this.cursor = this.cursor === 0 ? this.queue.length - 1 : this.cursor - 1;
    return this.current();
  }
}
