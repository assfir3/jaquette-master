<script lang="ts">
  import Konva from 'konva';
  import { onMount, untrack } from 'svelte';
  import { editor } from './editor.svelte';
  import { cssVar, theme } from './theme.svelte';
  import {
    PANEL_LABELS,
    DISC,
    mediaName,
    panelAt,
    surfaceBackground,
    surfaceGeometry,
    surfaceLayers,
    type Geometry,
    type Layer,
    type PanelId,
  } from './model';
  import { buildScene, ensureFonts, fontStyle } from './render';
  import { VISUAL_MIME } from './search';
  import { LOGO_MIME, type LogoRef } from './logos';

  interface Props {
    onDropFiles: (files: File[], panel: PanelId) => void;
    onDropVisual: (url: string, panel: PanelId) => void;
    onDropLogo: (ref: LogoRef, panel: PanelId) => void;
  }
  let { onDropFiles, onDropVisual, onDropLogo }: Props = $props();

  let host: HTMLDivElement;
  let stage: Konva.Stage;
  let content: Konva.Group;
  let guides: Konva.Group;
  let snapLines: Konva.Group;
  let transformer: Konva.Transformer;
  /** Cadre de sélection tracé à la souris sur le fond. */
  let marquee: Konva.Rect;
  let marqueeStart: { x: number; y: number; add: boolean } | null = null;
  /** Clé commune aux calques transformés ensemble (une seule étape d'annulation). */
  let transformKey = '';
  let nodes = new Map<string, Konva.Shape>();
  let scale = $state(1);
  let size = $state({ w: 0, h: 0 });
  let dropPanel = $state<PanelId | null>(null);

  const PAD = 44;
  const triedFonts = new Set<string>();

  onMount(() => {
    stage = new Konva.Stage({ container: host, width: host.clientWidth, height: host.clientHeight });
    const main = new Konva.Layer();
    const overlay = new Konva.Layer({ listening: true });
    stage.add(main, overlay);
    content = new Konva.Group();
    guides = new Konva.Group({ listening: false });
    snapLines = new Konva.Group({ listening: false });
    main.add(content);
    overlay.add(guides, snapLines);
    transformer = new Konva.Transformer({
      rotationSnaps: [0, 90, 180, 270],
      rotationSnapTolerance: 4,
      borderStroke: '#ff5a3c',
      anchorStroke: '#ff5a3c',
      anchorFill: cssVar('--bg'),
      anchorSize: 9,
      anchorCornerRadius: 2,
      ignoreStroke: true,
    });
    overlay.add(transformer);
    transformer.on('transformstart', () => (transformKey = `transform:${Date.now()}`));
    marquee = new Konva.Rect({ visible: false, listening: false, fill: '#ff5a3c14', stroke: '#ff5a3c', strokeWidth: 1, dash: [4, 3] });
    overlay.add(marquee);

    // Clic sur le fond : désélectionne, ou trace un cadre de sélection (⇧ pour ajouter).
    stage.on('mousedown touchstart', (e) => {
      if (e.target.findAncestor('Transformer')) return;
      if (e.target !== stage && e.target.id()) return;
      const p = stage.getPointerPosition();
      const ev = e.evt as MouseEvent;
      const add = !!(ev.shiftKey || ev.metaKey || ev.ctrlKey);
      if (!add) editor.selectedIds = [];
      if (p) marqueeStart = { x: p.x, y: p.y, add };
    });
    stage.on('mousemove touchmove', () => {
      const p = stage.getPointerPosition();
      if (!marqueeStart || !p) return;
      const r = { x: Math.min(p.x, marqueeStart.x), y: Math.min(p.y, marqueeStart.y), width: Math.abs(p.x - marqueeStart.x), height: Math.abs(p.y - marqueeStart.y) };
      if (r.width < 3 && r.height < 3) return;
      marquee.setAttrs({ ...r, visible: true });
      marquee.moveToTop();
      marquee.getLayer()?.batchDraw();
    });
    const endMarquee = () => {
      if (!marqueeStart) return;
      const start = marqueeStart;
      marqueeStart = null;
      if (!marquee.visible()) return;
      const r = marquee.getClientRect();
      marquee.visible(false);
      marquee.getLayer()?.batchDraw();
      const hit = editor.layers
        .filter((l) => !l.hidden && !l.locked)
        .filter((l) => {
          const n = nodes.get(l.id);
          return n && Konva.Util.haveIntersection(r, n.getClientRect());
        })
        .map((l) => l.id);
      editor.selectedIds = start.add ? [...new Set([...editor.selectedIds, ...hit])] : hit;
    };
    window.addEventListener('mouseup', endMarquee);
    window.addEventListener('touchend', endMarquee);

    // Boîte réelle d'un calque, pour l'alignement.
    editor.measure = (id) => {
      const n = nodes.get(id);
      return n ? n.getClientRect({ relativeTo: content, skipShadow: true, skipStroke: true }) : null;
    };

    const ro = new ResizeObserver(() => {
      size = { w: host.clientWidth, h: host.clientHeight };
    });
    ro.observe(host);
    const onFonts = () => editor.renderVersion++;
    document.fonts.addEventListener('loadingdone', onFonts);
    return () => {
      window.removeEventListener('mouseup', endMarquee);
      window.removeEventListener('touchend', endMarquee);
      editor.measure = null;
      ro.disconnect();
      document.fonts.removeEventListener('loadingdone', onFonts);
      stage.destroy();
    };
  });

  // Mise à l'échelle et reconstruction de la scène quand le document change.
  $effect(() => {
    const doc = $state.snapshot(editor.doc);
    const surface = editor.surface;
    const layers = surfaceLayers(doc, surface);
    const showGuides = editor.showGuides;
    void editor.renderVersion;
    const { w, h } = size;
    if (!stage || w === 0) return;

    const geo = surfaceGeometry(doc, surface);
    const b = geo.bleed;
    const k = Math.max(0.5, Math.min((w - 2 * PAD) / (geo.W + 2 * b), (h - 2 * PAD) / (geo.H + 2 * b)));
    scale = k;
    stage.size({ width: w, height: h });
    const ox = (w - (geo.W + 2 * b) * k) / 2 + b * k;
    const oy = (h - (geo.H + 2 * b) * k) / 2 + b * k;
    for (const g of [content, guides, snapLines]) {
      g.position({ x: ox, y: oy });
      g.scale({ x: k, y: k });
    }

    // Police pas encore chargée : on redessine une fois qu'elle est prête.
    // (une seule tentative par police, pour ne pas boucler hors connexion)
    const missing = layers.filter((l) => {
      if (l.type !== 'text' || l.hidden) return false;
      const font = `${fontStyle(l)} 20px "${l.fontFamily}"`;
      if (triedFonts.has(font) || document.fonts.check(font)) return false;
      triedFonts.add(font);
      return true;
    });
    if (missing.length) ensureFonts(layers).then(() => editor.renderVersion++);

    content.destroyChildren();
    nodes = buildScene(content, { background: surfaceBackground(doc, surface), layers }, geo, editor.assets, true);
    for (const [id, node] of nodes) wireNode(id, node, geo);

    guides.destroyChildren();
    void theme.effective; // redessine les repères au changement de thème
    if (showGuides) (geo.disc ? drawDiscGuides : geo.cart ? drawCartGuides : drawGuides)(geo, k);
    // Hors suivi : sinon un simple clic de sélection reconstruirait la scène en plein glisser.
    untrack(attachTransformer);
    stage.batchDraw();
  });

  $effect(() => {
    void editor.selectedIds;
    attachTransformer();
  });

  function attachTransformer() {
    if (!transformer) return;
    const many = editor.selectedLayers.filter((x) => !x.locked && nodes.has(x.id));
    if (many.length > 1) {
      // Plusieurs calques : on les déplace et on les tourne ensemble (pas de redimensionnement).
      transformer.enabledAnchors([]);
      transformer.nodes(many.map((x) => nodes.get(x.id)!));
      transformer.getLayer()?.batchDraw();
      return;
    }
    const l = editor.selected;
    const node = l ? nodes.get(l.id) : undefined;
    if (!l || !node || l.locked) {
      transformer.nodes([]);
      transformer.getLayer()?.batchDraw();
      return;
    }
    transformer.keepRatio(l.type === 'image');
    transformer.enabledAnchors(
      l.type === 'text'
        ? ['middle-left', 'middle-right']
        : l.type === 'image'
          ? ['top-left', 'top-right', 'bottom-left', 'bottom-right']
          : ['top-left', 'top-center', 'top-right', 'middle-left', 'middle-right', 'bottom-left', 'bottom-center', 'bottom-right'],
    );
    transformer.nodes([node]);
    transformer.getLayer()?.batchDraw();
  }

  /**
   * Glisser en cours : les autres calques sélectionnés suivent le calque tenu, au même écart.
   * (Le Transformer de Konva les déplacerait aussi, mais sans tenir compte de l'aimantation :
   * il ne garde que le calque tenu pendant le glisser.)
   */
  let drag: {
    lead: { x: number; y: number };
    others: { id: string; node: Konva.Shape; x: number; y: number; rect: Konva.IRect }[];
    targets: Konva.IRect[];
  } | null = null;

  function wireNode(id: string, node: Konva.Shape, geo: Geometry) {
    node.on('mousedown touchstart', (e) => {
      const ev = e.evt as MouseEvent;
      if (ev.shiftKey || ev.metaKey || ev.ctrlKey) editor.select(id, true);
      else if (!editor.isSelected(id)) editor.select(id);
    });
    node.on('mouseenter', () => (stage.container().style.cursor = 'move'));
    node.on('mouseleave', () => (stage.container().style.cursor = ''));
    node.on('dragstart', () => {
      // Retiré de la sélection par ⇧-clic : on ne le déplace pas.
      if (!editor.isSelected(id)) {
        node.stopDrag();
        return;
      }
      const others = editor.selectedLayers
        .filter((l) => l.id !== id && !l.locked && nodes.has(l.id))
        .map((l) => {
          const n = nodes.get(l.id)!;
          return { id: l.id, node: n, x: n.x(), y: n.y(), rect: rectOf(n) };
        });
      if (others.length) transformer.nodes([node]);
      // Repères d'alignement : les calques visibles qui ne bougent pas.
      const targets = editor.layers
        .filter((l) => !l.hidden && !editor.isSelected(l.id) && nodes.has(l.id))
        .map((l) => rectOf(nodes.get(l.id)!));
      drag = { lead: { x: node.x(), y: node.y() }, others, targets };
    });
    node.on('dragmove', (e) => {
      if (!drag) return;
      let dx = node.x() - drag.lead.x, dy = node.y() - drag.lead.y;
      const rects = [rectOf(node), ...drag.others.map((o) => ({ ...o.rect, x: o.rect.x + dx, y: o.rect.y + dy }))];
      snap(rects, node, geo, drag.targets, (e.evt as MouseEvent).altKey);
      dx = node.x() - drag.lead.x;
      dy = node.y() - drag.lead.y;
      for (const o of drag.others) o.node.position({ x: o.x + dx, y: o.y + dy });
    });
    node.on('dragend', () => {
      snapLines.destroyChildren();
      const moved = [{ id, x: node.x(), y: node.y() }, ...(drag?.others ?? []).map((o) => ({ id: o.id, x: o.node.x(), y: o.node.y() }))];
      drag = null;
      editor.update((d) => {
        for (const m of moved) {
          const l = [...d.layers, ...d.disc.layers].find((x) => x.id === m.id);
          if (l) Object.assign(l, { x: m.x, y: m.y });
        }
      });
    });
    node.on('transform', () => {
      // Le texte s'élargit au lieu de se déformer.
      if (node instanceof Konva.Text) {
        node.width(Math.max(5, node.width() * node.scaleX()));
        node.scaleX(1);
      }
    });
    node.on('transformend', () => {
      const patch: Partial<Layer> = { x: node.x(), y: node.y(), rotation: Math.round(node.rotation() * 100) / 100 };
      if (node instanceof Konva.Text) {
        patch.width = node.width() * node.scaleX();
      } else {
        patch.width = node.width() * node.scaleX();
        patch.height = node.height() * node.scaleY();
      }
      node.scale({ x: 1, y: 1 });
      editor.updateLayer(id, patch, transformKey || undefined);
    });
  }

  /**
   * Aimante les bords et le centre de ce qui est glissé sur les plis, les marges, les centres
   * de panneaux et les bords / centres des autres calques. Seul `lead` est déplacé ici.
   */
  function rectOf(n: Konva.Node): Konva.IRect {
    return n.getClientRect({ relativeTo: content, skipShadow: true, skipStroke: true });
  }

  function snap(rects: Konva.IRect[], lead: Konva.Shape, geo: Geometry, targets: Konva.IRect[], disabled: boolean) {
    snapLines.destroyChildren();
    if (disabled) return;
    const tol = 6 / scale;
    const { panels: p, W, H, bleed: b, safe: s } = geo;
    const xs = geo.disc || geo.cart ? [0, W / 2, W] : [
      -b, 0, W, W + b,
      p.back.w / 2, p.spine.x, p.spine.x + p.spine.w / 2, p.front.x, p.front.x + p.front.w / 2,
      s, p.back.w - s, p.front.x + s, W - s,
    ];
    const ys = geo.disc || geo.cart ? [0, H / 2, H] : [-b, 0, s, H / 2, H - s, H, H + b];
    for (const t of targets) {
      xs.push(t.x, t.x + t.width / 2, t.x + t.width);
      ys.push(t.y, t.y + t.height / 2, t.y + t.height);
    }
    const x1 = Math.min(...rects.map((r) => r.x)), y1 = Math.min(...rects.map((r) => r.y));
    const x2 = Math.max(...rects.map((r) => r.x + r.width)), y2 = Math.max(...rects.map((r) => r.y + r.height));
    const box = { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
    const node = lead;
    const bestX = closest([box.x, box.x + box.width / 2, box.x + box.width], xs, tol);
    const bestY = closest([box.y, box.y + box.height / 2, box.y + box.height], ys, tol);
    if (bestX) {
      node.x(node.x() + bestX.delta);
      snapLines.add(new Konva.Line({ points: [bestX.line, -b - 6, bestX.line, H + b + 6], stroke: '#ff4fa3', strokeWidth: 1 / scale }));
    }
    if (bestY) {
      node.y(node.y() + bestY.delta);
      snapLines.add(new Konva.Line({ points: [-b - 6, bestY.line, W + b + 6, bestY.line], stroke: '#ff4fa3', strokeWidth: 1 / scale }));
    }
  }

  function closest(edges: number[], lines: number[], tol: number) {
    let best: { delta: number; line: number } | null = null;
    for (const e of edges)
      for (const line of lines) {
        const d = line - e;
        if (Math.abs(d) <= tol && (!best || Math.abs(d) < Math.abs(best.delta))) best = { delta: d, line };
      }
    return best;
  }

  function drawGuides(geo: Geometry, k: number) {
    const { W, H, bleed: b, safe: s, panels: p } = geo;
    const px = 1 / k;
    // Voile sur le fond perdu (la partie coupée).
    const veil = '#0b0c0fb0';
    guides.add(
      new Konva.Rect({ x: -b, y: -b, width: W + 2 * b, height: b, fill: veil }),
      new Konva.Rect({ x: -b, y: H, width: W + 2 * b, height: b, fill: veil }),
      new Konva.Rect({ x: -b, y: 0, width: b, height: H, fill: veil }),
      new Konva.Rect({ x: W, y: 0, width: b, height: H, fill: veil }),
      new Konva.Rect({ x: 0, y: 0, width: W, height: H, stroke: '#ff5a3c', strokeWidth: px }),
      new Konva.Rect({ x: -b, y: -b, width: W + 2 * b, height: H + 2 * b, stroke: cssVar('--guide'), strokeWidth: px, dash: [4 * px, 4 * px] }),
    );
    for (const x of [p.spine.x, p.front.x]) {
      guides.add(new Konva.Line({ points: [x, -b, x, H + b], stroke: '#ff5a3c', strokeWidth: px, dash: [6 * px, 4 * px] }));
    }
    for (const id of ['back', 'front'] as const) {
      guides.add(
        new Konva.Rect({
          x: p[id].x + s, y: s, width: p[id].w - 2 * s, height: H - 2 * s,
          stroke: '#5ec8ff66', strokeWidth: px, dash: [2 * px, 3 * px],
        }),
      );
    }
    // Cotes façon plan : nom et largeur de chaque partie, hauteur à droite.
    const ink = cssVar('--muted');
    const rule = '#3a4256';
    const mono = 'JetBrains Mono';
    const y = -b - 12 * px;
    for (const id of ['back', 'spine', 'front'] as const) {
      const { x, w } = p[id];
      const text = id === 'spine' ? mm(w) : `${PANEL_LABELS[id].toUpperCase()} · ${mm(w)}`;
      const t = new Konva.Text({ text, fontSize: 10 * px, fontFamily: mono, fill: ink, wrap: 'none' });
      const tw = t.width();
      t.position({ x: x + w / 2 - tw / 2, y: y - 5 * px });
      const gap = 6 * px;
      if (w - tw > 24 * px) {
        guides.add(
          new Konva.Line({ points: [x + 2 * px, y, x + w / 2 - tw / 2 - gap, y], stroke: rule, strokeWidth: px }),
          new Konva.Line({ points: [x + w / 2 + tw / 2 + gap, y, x + w - 2 * px, y], stroke: rule, strokeWidth: px }),
          new Konva.Line({ points: [x + 2 * px, y - 4 * px, x + 2 * px, y + 4 * px], stroke: rule, strokeWidth: px }),
          new Konva.Line({ points: [x + w - 2 * px, y - 4 * px, x + w - 2 * px, y + 4 * px], stroke: rule, strokeWidth: px }),
        );
      }
      guides.add(t);
    }
    const xr = W + b + 12 * px;
    const label = new Konva.Text({ text: `${mm(H)} mm`, fontSize: 10 * px, fontFamily: mono, fill: ink, wrap: 'none', rotation: 90 });
    const lw = label.width();
    label.position({ x: xr + 5 * px, y: H / 2 - lw / 2 });
    guides.add(
      new Konva.Line({ points: [xr, 2 * px, xr, H / 2 - lw / 2 - 6 * px], stroke: rule, strokeWidth: px }),
      new Konva.Line({ points: [xr, H / 2 + lw / 2 + 6 * px, xr, H - 2 * px], stroke: rule, strokeWidth: px }),
      new Konva.Line({ points: [xr - 4 * px, 2 * px, xr + 4 * px, 2 * px], stroke: rule, strokeWidth: px }),
      new Konva.Line({ points: [xr - 4 * px, H - 2 * px, xr + 4 * px, H - 2 * px], stroke: rule, strokeWidth: px }),
      label,
    );
  }

  const mm = (v: number) => (Math.round(v * 10) / 10).toLocaleString('fr-FR');

  function drawDiscGuides(geo: Geometry, k: number) {
    const px = 1 / k;
    const c = geo.W / 2;
    const { outer, inner } = geo.disc!;
    const circle = (d: number, stroke: string, dash?: number[]) =>
      new Konva.Circle({ x: c, y: c, radius: d / 2, stroke, strokeWidth: px, dash: dash?.map((v) => v * px) });
    guides.add(
      circle(DISC.size, cssVar('--guide'), [4, 4]),
      circle(outer, '#ff5a3c'),
      circle(inner, '#ff5a3c'),
      circle(outer - 2 * geo.safe, '#5ec8ff66', [2, 3]),
      circle(inner + 2 * geo.safe, '#5ec8ff66', [2, 3]),
      new Konva.Circle({ x: c, y: c, radius: DISC.hole / 2, fill: cssVar('--bg'), stroke: cssVar('--guide'), strokeWidth: px }),
      new Konva.Text({
        text: `RONDELLE · ${mm(outer)} / ${mm(inner)} mm`, fontSize: 10 * px, fontFamily: 'JetBrains Mono', fill: cssVar('--muted'),
        letterSpacing: 1.5 * px, x: 0, width: geo.W, y: -16 * px, align: 'center', wrap: 'none',
      }),
    );
  }

  /** Étiquette de cartouche : bord coupé aux coins arrondis, fond perdu voilé, marge de sécurité. */
  function drawCartGuides(geo: Geometry, k: number) {
    const px = 1 / k;
    const { W, H, bleed: b, safe: s } = geo;
    const veil = '#0b0c0fb0';
    guides.add(
      new Konva.Shape({
        // Voile partout dans le fond perdu, sauf dans l'étiquette (règle pair-impair).
        sceneFunc(ctx) {
          const c = (ctx as unknown as { _context: CanvasRenderingContext2D })._context;
          const r = geo.cart!.radius;
          c.beginPath();
          c.rect(-b, -b, W + 2 * b, H + 2 * b);
          c.roundRect(0, 0, W, H, r);
          c.fillStyle = veil;
          c.fill('evenodd');
        },
        listening: false,
      }),
      new Konva.Rect({ x: 0, y: 0, width: W, height: H, cornerRadius: geo.cart!.radius, stroke: '#ff5a3c', strokeWidth: px }),
      new Konva.Rect({ x: s, y: s, width: W - 2 * s, height: H - 2 * s, stroke: '#5ec8ff66', strokeWidth: px, dash: [2 * px, 3 * px] }),
      new Konva.Text({
        text: `ÉTIQUETTE · ${mm(W)} × ${mm(H)} mm`, fontSize: 10 * px, fontFamily: 'JetBrains Mono', fill: cssVar('--muted'),
        letterSpacing: 1.5 * px, x: -40, width: W + 80, y: -b - 16 * px, align: 'center', wrap: 'none',
      }),
    );
  }

  function panelFromEvent(e: DragEvent): PanelId {
    stage.setPointersPositions(e);
    const pos = content.getRelativePointerPosition();
    return panelAt(editor.geo, pos?.x ?? 0);
  }

  function onDragOver(e: DragEvent) {
    const types = e.dataTransfer?.types ?? [];
    if (!types.includes('Files') && !types.includes(VISUAL_MIME) && !types.includes(LOGO_MIME)) return;
    e.preventDefault();
    dropPanel = panelFromEvent(e);
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    const panel = panelFromEvent(e);
    dropPanel = null;
    const logo = e.dataTransfer?.getData(LOGO_MIME);
    if (logo) {
      onDropLogo(JSON.parse(logo) as LogoRef, panel);
      return;
    }
    const visual = e.dataTransfer?.getData(VISUAL_MIME);
    if (visual) {
      onDropVisual(visual, panel);
      return;
    }
    const files = [...(e.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith('image/'));
    if (files.length) onDropFiles(files, panel);
  }
</script>

<div
  class="canvas"
  bind:this={host}
  role="application"
  aria-label="Zone de travail de la jaquette"
  ondragover={onDragOver}
  ondragleave={() => (dropPanel = null)}
  ondrop={onDrop}
>
  {#if dropPanel}
    <div class="drop-hint">Déposer sur : <strong>{editor.surface === 'disc' ? mediaName(editor.doc).lower : PANEL_LABELS[dropPanel]}</strong></div>
  {/if}
  <div class="zoom">{Math.round((scale / (96 / 25.4)) * 100)} %</div>
</div>

<style>
  .canvas {
    position: relative;
    width: 100%;
    height: 100%;
    min-height: 0;
    overflow: hidden;
    background-color: var(--bg);
    background-image: radial-gradient(var(--grid-dot) 1px, transparent 1px);
    background-size: 20px 20px;
  }
  .drop-hint {
    position: absolute;
    top: 52px;
    left: 50%;
    transform: translateX(-50%);
    z-index: 2;
    pointer-events: none;
    background: var(--accent);
    color: var(--accent-ink);
    font-weight: 600;
    padding: 6px 14px;
    border-radius: 999px;
    font-size: 13px;
  }
  .zoom {
    position: absolute;
    right: 12px;
    bottom: 10px;
    z-index: 2;
    pointer-events: none;
    font-family: var(--mono);
    font-size: 11px;
    color: var(--muted);
  }
</style>
