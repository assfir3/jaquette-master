<script lang="ts">
  // Alignement et répartition : plusieurs calques entre eux, ou sur leur panneau.
  import { editor, union, type AlignMode, type Box } from './editor.svelte';
  import { panelAt } from './model';

  let onPanel = $state(false);
  const count = $derived(editor.selectedLayers.filter((l) => !l.locked).length);
  // Un seul calque : toujours sur son panneau.
  const usePanel = $derived(count < 2 || onPanel);

  /** Panneau (dos, tranche, face) qui contient le centre de la sélection, ou toute la rondelle / l'étiquette. */
  function panelBox(): { box: Box; label: string } | null {
    const geo = editor.geo;
    if (geo.disc || geo.cart) return { box: { x: 0, y: 0, width: geo.W, height: geo.H }, label: geo.cart ? "à l'étiquette" : 'à la rondelle' };
    const boxes = editor.selectedLayers.flatMap((l) => {
      const b = editor.measure?.(l.id);
      return b ? [b] : [];
    });
    if (!boxes.length) return null;
    const u = union(boxes);
    const id = panelAt(geo, u.x + u.width / 2);
    const p = geo.panels[id];
    const label = { back: 'au dos', spine: 'à la tranche', front: 'à la face avant' }[id];
    return { box: { x: p.x, y: 0, width: p.w, height: geo.H }, label };
  }

  const target = $derived.by(() => {
    void editor.doc;
    void editor.selectedIds;
    return usePanel ? panelBox() : null;
  });

  function align(mode: AlignMode) {
    if (usePanel) {
      const t = panelBox();
      if (t) editor.align(mode, t.box);
    } else editor.align(mode);
  }

  const ALIGN: { mode: AlignMode; label: string; d: string }[] = [
    { mode: 'left', label: 'Aligner à gauche', d: 'M3 2v16M6 5h9v4H6zM6 11h6v4H6z' },
    { mode: 'hcenter', label: 'Centrer horizontalement', d: 'M10 2v16M4 5h12v4H4zM6 11h8v4H6z' },
    { mode: 'right', label: 'Aligner à droite', d: 'M17 2v16M5 5h9v4H5zM8 11h6v4H8z' },
    { mode: 'top', label: 'Aligner en haut', d: 'M2 3h16M5 6h4v9H5zM11 6h4v6h-4z' },
    { mode: 'vcenter', label: 'Centrer verticalement', d: 'M2 10h16M5 4h4v12H5zM11 6h4v8h-4z' },
    { mode: 'bottom', label: 'Aligner en bas', d: 'M2 17h16M5 5h4v9H5zM11 8h4v6h-4z' },
  ];
</script>

<section class="align">
  <div class="head">
    <h3>Aligner</h3>
    {#if count >= 2}
      <div class="seg ref" role="group" aria-label="Aligner par rapport à">
        <button class:on={!onPanel} onclick={() => (onPanel = false)}>Entre eux</button>
        <button class:on={onPanel} onclick={() => (onPanel = true)}>Sur le panneau</button>
      </div>
    {/if}
  </div>
  <div class="tools">
    {#each ALIGN as a}
      <button onclick={() => align(a.mode)} title={a.label} aria-label={a.label}>
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d={a.d} /></svg>
      </button>
    {/each}
  </div>
  {#if count >= 3}
    <div class="dist">
      <button onclick={() => editor.distribute('x')} title="Même espace entre chaque élément, de gauche à droite">
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2 3v14M18 3v14M7 6h3v8H7zM12 6h3v8h-3z" /></svg>
        Répartir en largeur
      </button>
      <button onclick={() => editor.distribute('y')} title="Même espace entre chaque élément, de haut en bas">
        <svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3 2h14M3 18h14M6 7h8v3H6zM6 12h8v3H6z" /></svg>
        Répartir en hauteur
      </button>
    </div>
  {/if}
  {#if usePanel && target}
    <p class="hint">Par rapport {target.label}.</p>
  {/if}
</section>

<style>
  .align {
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }
  .ref button {
    font-size: 11px;
    padding: 3px 8px;
  }
  .tools {
    display: grid;
    grid-template-columns: repeat(6, 1fr);
    gap: 4px;
  }
  .tools button {
    display: grid;
    place-items: center;
    padding: 5px 0;
  }
  svg {
    width: 18px;
    height: 18px;
    fill: none;
    stroke: currentColor;
    stroke-width: 1.4;
    stroke-linejoin: round;
  }
  .dist {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4px;
  }
  .dist button {
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    font-size: 12px;
  }
  .dist svg {
    width: 16px;
    height: 16px;
  }
  .hint {
    margin: 0;
    font-size: 11px;
    color: var(--muted);
  }
</style>
