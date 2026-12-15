// The five front-facing avatars of the kit, and how this example picks a model file and an avatar from the address.
// All five are fictional characters. Their models live in ../../avatars/<id>/ as full.bin, small.bin and tiny.bin.

// sub: a short description shown under the name. pron: the pronoun for "Hear her speak" and "turn her head".
// voice: the avatar has its own recording of the two demo lines in clips/<voice>_hello / _story (.mp3 + .json).
// homeZoom: each model's own default camera distance is baked in at capture time and is not identical avatar to
// avatar; most sit close enough together that one shared zoom (HOME_ZOOM, set by the page) looks consistent across
// all five, but Marcus's is noticeably closer, cropping tighter than the others at the same zoom - this multiplies
// the page's own HOME_ZOOM for that one avatar only, so every card (or the single-avatar page) frames the same
// amount of head and shoulders. 1 = no correction, the default for every avatar that does not need one.
export const AVATARS = [
  { id: "iris",   name: "Iris",   sub: "woman, 30s",        pron: "her" },
  { id: "sofia",  name: "Sofia",  sub: "woman, late 20s",   pron: "her" },
  { id: "marcus", name: "Marcus", sub: "man, early 30s",    pron: "him", voice: "marcus", homeZoom: 1.27 },
  { id: "nova",   name: "Nova",   sub: "android",           pron: "it" },
  { id: "nami",   name: "Nami",   sub: "water spirit, 20s", pron: "her" },
];
export const GRID = "grid";
export const byId = id => AVATARS.find(p => p.id === id) || null;
// HOME_ZOOM (a page's own shared home-framing zoom) corrected for the avatar's own homeZoom, if it has one.
export const homeZoomFor = (p, HOME_ZOOM) => HOME_ZOOM * (p?.homeZoom || 1);

const query = new URLSearchParams(location.search);

// Which model size to load. ?quality=full|small|tiny wins; without it `fallback` is used.
// full is about 45-49 MB, small about 28 MB, tiny about 4 MB (good for tests, soft in close-up).
export const QUALITIES = ["full", "small", "tiny"];
export const qualityFromUrl = fallback => { const q = (query.get("quality") || "").toLowerCase(); return QUALITIES.includes(q) ? q : fallback; };
// A phone or tablet (no precise pointer): the small model there, the full one on a desktop.
export const coarsePointer = () => !matchMedia("(pointer: fine)").matches;
export const modelUrl = (p, quality) => `../../avatars/${p.id}/${quality}.bin`;

// Which avatar the address names: index.html#sofia or index.html?avatar=sofia. The hash wins, so the dropdown (which writes the hash)
// keeps working on a page opened with ?avatar=. "#grid" means the grid page. Unknown names give Iris.
export const avatarFromUrl = () => {
  const h = decodeURIComponent(location.hash.slice(1)).toLowerCase();
  if (h === GRID) return GRID;
  return (byId(h) || byId((query.get("avatar") || "").toLowerCase()) || AVATARS[0]).id;
};

// The ?quality= choice carried along in links between the two pages (so a tiny-model test run stays tiny).
export const keepQuery = () => { const q = query.get("quality"); return q ? "?quality=" + encodeURIComponent(q) : ""; };

// The dropdown: one entry per avatar, then the grid.
export function fillPicker(sel, current) {
  for (const p of AVATARS) sel.add(new Option(p.name, p.id));
  sel.add(new Option("All avatars (grid)", GRID));
  sel.value = current;
}
