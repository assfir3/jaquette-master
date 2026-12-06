import {
  newDoc,
  normalizeDoc,
  surfaceGeometry,
  surfaceLayers,
  uid,
  type Asset,
  type Doc,
  type Geometry,
  type Layer,
  type SurfaceId,
} from './model';
import { loadImage, type LoadedAsset } from './render';

const HISTORY_LIMIT = 100;

/** Rectangle en mm, dans le repère de la surface (x vers la droite, y vers le bas). */
export type Box = { x: number; y: number; width: number; height: number };
export type AlignMode = 'left' | 'hcenter' | 'right' | 'top' | 'vcenter' | 'bottom';

/** Liste (boîtier ou rondelle) qui contient le calque. */
function listOf(d: Doc, id: string): Layer[] | undefined {
  if (d.layers.some((l) => l.id === id)) return d.layers;
  if (d.disc.layers.some((l) => l.id === id)) return d.disc.layers;
  return undefined;
}

class Editor {
  doc = $state<Doc>(newDoc());
  /** Surface affichée : le boîtier ou la rondelle. */
  surface = $state<SurfaceId>('case');
  /** Calques sélectionnés, dans l'ordre du clic (le dernier est le « principal »). */
  selectedIds = $state<string[]>([]);
  /**
   * Boîte réelle d'un calque à l'écran (rotation et hauteur du texte comprises),
   * fournie par le plan de travail.
   */
  measure: ((id: string) => Box | null) | null = null;
  showGuides = $state(true);
  /** Incrémenté quand une image ou une police finit de charger. */
  renderVersion = $state(0);
  canUndo = $state(false);
  canRedo = $state(false);

  /** Les images restent hors de l'historique pour qu'il reste léger. */
  assets = new Map<string, LoadedAsset>();

  #undo: string[] = [];
  #redo: string[] = [];
  #lastKey: string | null = null;
  #lastTime = 0;

  /** Calques de la surface affichée. */
  get layers(): Layer[] {
    return surfaceLayers(this.doc, this.surface);
  }

  get geo(): Geometry {
    return surfaceGeometry(this.doc, this.surface);
  }

  /** Le calque sélectionné quand il est seul, sinon null. */
  get selectedId(): string | null {
    return this.selectedIds.length === 1 ? this.selectedIds[0] : null;
  }
  set selectedId(id: string | null) {
    this.selectedIds = id ? [id] : [];
  }

  get selected(): Layer | undefined {
    return this.layers.find((l) => l.id === this.selectedId);
  }

  /** Calques sélectionnés, dans l'ordre de la pile. */
  get selectedLayers(): Layer[] {
    return this.layers.filter((l) => this.selectedIds.includes(l.id));
  }

  isSelected(id: string): boolean {
    return this.selectedIds.includes(id);
  }

  /** Clic sur un calque : `toggle` (⇧ ou ⌘) l'ajoute ou le retire de la sélection. */
  select(id: string, toggle = false) {
    if (!toggle) this.selectedIds = [id];
    else if (this.selectedIds.includes(id)) this.selectedIds = this.selectedIds.filter((x) => x !== id);
    else this.selectedIds = [...this.selectedIds, id];
  }

  /** Tous les calques visibles et déverrouillés de la surface. */
  selectAll() {
    this.selectedIds = this.layers.filter((l) => !l.hidden && !l.locked).map((l) => l.id);
  }

  setSurface(s: SurfaceId) {
    this.surface = s;
    this.selectedIds = [];
  }

  /**
   * Modifie le document en gardant une étape d'annulation.
   * Les modifications successives avec la même `key` (frappe au clavier, curseur)
   * sont regroupées en une seule étape.
   */
  update(fn: (doc: Doc) => void, key?: string) {
    const now = Date.now();
    const merge = key !== undefined && key === this.#lastKey && now - this.#lastTime < 1500;
    if (!merge) {
      this.#undo.push(JSON.stringify($state.snapshot(this.doc)));
      if (this.#undo.length > HISTORY_LIMIT) this.#undo.shift();
      this.#redo = [];
    }
    this.#lastKey = key ?? null;
    this.#lastTime = now;
    fn(this.doc);
    this.#syncFlags();
  }

  updateLayer(id: string, patch: Partial<Layer>, key?: string) {
    this.update((d) => {
      const l = listOf(d, id)?.find((x) => x.id === id);
      if (l) Object.assign(l, patch);
    }, key);
  }

  undo() {
    const prev = this.#undo.pop();
    if (!prev) return;
    this.#redo.push(JSON.stringify($state.snapshot(this.doc)));
    this.doc = normalizeDoc(JSON.parse(prev));
    this.#afterHistoryJump();
  }

  redo() {
    const next = this.#redo.pop();
    if (!next) return;
    this.#undo.push(JSON.stringify($state.snapshot(this.doc)));
    this.doc = normalizeDoc(JSON.parse(next));
    this.#afterHistoryJump();
  }

  /** Remplace tout le document (nouveau projet, ouverture d'un fichier). */
  load(doc: Doc, assets: LoadedAsset[]) {
    this.assets = new Map(assets.map((a) => [a.id, a]));
    this.doc = normalizeDoc(doc);
    this.selectedIds = [];
    this.#undo = [];
    this.#redo = [];
    this.#lastKey = null;
    this.#syncFlags();
    this.renderVersion++;
  }

  /** Ajoute un calque sur la surface affichée. */
  addLayer(layer: Layer) {
    const surface = this.surface;
    this.update((d) => surfaceLayers(d, surface).push(layer));
    this.selectedId = layer.id;
  }

  removeLayer(id: string) {
    this.removeLayers([id]);
  }

  /** Supprime plusieurs calques en une seule étape d'annulation. */
  removeLayers(ids: string[]) {
    if (!ids.length) return;
    this.update((d) => {
      for (const id of ids) {
        const list = listOf(d, id);
        if (list) list.splice(list.findIndex((l) => l.id === id), 1);
      }
    });
    this.selectedIds = this.selectedIds.filter((x) => !ids.includes(x));
  }

  duplicateLayer(id: string) {
    this.duplicateLayers([id]);
  }

  /** Duplique plusieurs calques (décalés de 3 mm) et sélectionne les copies. */
  duplicateLayers(ids: string[]) {
    const copies: string[] = [];
    this.update((d) => {
      for (const id of ids) {
        const list = listOf(d, id);
        const i = list?.findIndex((x) => x.id === id) ?? -1;
        if (!list || i < 0) continue;
        const l = list[i];
        const copy = { ...$state.snapshot(l), id: uid(), x: l.x + 3, y: l.y + 3, name: `${l.name} (copie)` } as Layer;
        list.splice(i + 1, 0, copy);
        copies.push(copy.id);
      }
    });
    this.selectedIds = copies;
  }

  /** Déplace des calques (hors verrouillés) de dx, dy mm. */
  moveLayers(ids: string[], dx: number, dy: number, key?: string) {
    this.update((d) => {
      for (const id of ids) {
        const l = listOf(d, id)?.find((x) => x.id === id);
        if (l && !l.locked) {
          l.x += dx;
          l.y += dy;
        }
      }
    }, key);
  }

  /**
   * Aligne la sélection. Plusieurs calques : sur la boîte qui les entoure (ou `ref` si donnée).
   * Un seul : sur `ref` (son panneau).
   */
  align(mode: AlignMode, ref?: Box) {
    const items = this.#boxes();
    if (!items.length) return;
    const r = ref ?? (items.length > 1 ? union(items.map((i) => i.box)) : null);
    if (!r) return;
    const moves = items.map(({ id, box }) => {
      const dx =
        mode === 'left' ? r.x - box.x
        : mode === 'right' ? r.x + r.width - (box.x + box.width)
        : mode === 'hcenter' ? r.x + r.width / 2 - (box.x + box.width / 2)
        : 0;
      const dy =
        mode === 'top' ? r.y - box.y
        : mode === 'bottom' ? r.y + r.height - (box.y + box.height)
        : mode === 'vcenter' ? r.y + r.height / 2 - (box.y + box.height / 2)
        : 0;
      return { id, dx, dy };
    });
    this.#applyMoves(moves);
  }

  /** Espace régulier entre les calques (au moins 3), de gauche à droite ou de haut en bas. */
  distribute(axis: 'x' | 'y') {
    const items = this.#boxes();
    if (items.length < 3) return;
    const pos = (b: Box) => (axis === 'x' ? b.x : b.y);
    const len = (b: Box) => (axis === 'x' ? b.width : b.height);
    items.sort((a, b) => pos(a.box) + len(a.box) / 2 - (pos(b.box) + len(b.box) / 2));
    const first = items[0].box, last = items[items.length - 1].box;
    const span = pos(last) + len(last) - pos(first);
    const gap = (span - items.reduce((s, i) => s + len(i.box), 0)) / (items.length - 1);
    let cursor = pos(first);
    const moves = items.map(({ id, box }) => {
      const d = cursor - pos(box);
      cursor += len(box) + gap;
      return { id, dx: axis === 'x' ? d : 0, dy: axis === 'y' ? d : 0 };
    });
    this.#applyMoves(moves);
  }

  /** Boîtes des calques sélectionnés et déverrouillés. */
  #boxes(): { id: string; box: Box }[] {
    return this.selectedLayers
      .filter((l) => !l.locked)
      .flatMap((l) => {
        const box = this.measure?.(l.id) ?? (l.height > 0 ? { x: l.x, y: l.y, width: l.width, height: l.height } : null);
        return box ? [{ id: l.id, box }] : [];
      });
  }

  #applyMoves(moves: { id: string; dx: number; dy: number }[]) {
    if (moves.every((m) => Math.abs(m.dx) < 1e-6 && Math.abs(m.dy) < 1e-6)) return;
    this.update((d) => {
      for (const { id, dx, dy } of moves) {
        const l = listOf(d, id)?.find((x) => x.id === id);
        if (l) {
          l.x = Math.round((l.x + dx) * 100) / 100;
          l.y = Math.round((l.y + dy) * 100) / 100;
        }
      }
    });
  }

  /** Déplace un calque dans la pile : +1 vers l'avant, -1 vers l'arrière. */
  moveLayer(id: string, delta: number | 'front' | 'back') {
    this.update((d) => {
      const list = listOf(d, id);
      if (!list) return;
      const i = list.findIndex((x) => x.id === id);
      const [l] = list.splice(i, 1);
      const j = delta === 'front' ? list.length : delta === 'back' ? 0 : Math.max(0, Math.min(list.length, i + delta));
      list.splice(j, 0, l);
    });
  }

  async addAsset(src: string): Promise<LoadedAsset> {
    for (const a of this.assets.values()) if (a.src === src) return a;
    const img = await loadImage(src);
    // Un SVG sans taille déclarée renvoie 0 : on prend une taille par défaut.
    const asset: LoadedAsset = { id: uid(), src, width: img.naturalWidth || 512, height: img.naturalHeight || 512, img };
    this.assets.set(asset.id, asset);
    return asset;
  }

  /** Images réellement utilisées par le document (pour l'enregistrement). */
  usedAssets(): Asset[] {
    const ids = new Set(
      [...this.doc.layers, ...this.doc.disc.layers].flatMap((l) => (l.type === 'image' ? [l.assetId] : [])),
    );
    return [...this.assets.values()]
      .filter((a) => ids.has(a.id))
      .map(({ id, src, width, height }) => ({ id, src, width, height }));
  }

  #afterHistoryJump() {
    this.#lastKey = null;
    this.selectedIds = this.selectedIds.filter((id) => this.layers.some((l) => l.id === id));
    this.#syncFlags();
  }

  #syncFlags() {
    this.canUndo = this.#undo.length > 0;
    this.canRedo = this.#redo.length > 0;
  }
}

/** Plus petite boîte qui contient toutes les autres. */
export function union(boxes: Box[]): Box {
  const x1 = Math.min(...boxes.map((b) => b.x));
  const y1 = Math.min(...boxes.map((b) => b.y));
  const x2 = Math.max(...boxes.map((b) => b.x + b.width));
  const y2 = Math.max(...boxes.map((b) => b.y + b.height));
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

export const editor = new Editor();
