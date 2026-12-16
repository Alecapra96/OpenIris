// Each avatar's model has its own baked-in default camera distance; most sit close enough together that no
// correction is needed, but Marcus's differs enough from the rest that a page showing him next to (or switched
// with) another avatar at the same zoom would frame him differently - closer at some quality tiers, farther back
// at others. full, small and tiny are each their own calibration (not just a decimated point count of the same
// shot), so the correction is per quality tier, tuned by eye against Nova's and Sofia's own framing at zoom 1 in
// each one. Used by examples/agent-server/stage.js and examples/voice-to-voice/stage.js, so every page built on
// either (the agent examples, the phone demo, fillers, the meeting room, the in-browser example, the mouth-driver
// comparisons) corrects automatically; a page can still pass its own zoom; this multiplies it.
//
// Not the same table as examples/basic/avatars.js's own homeZoom: that one corrects for grid.html's and index.html's
// own pulled-back base zoom (1.1-1.55, to leave room for the page's own chrome around the canvas), not the zoom-1
// default these pages start from, so it isn't reusable here (and this one isn't reusable there).
const CORRECTION = {
  marcus: { full: 0.92, small: 1, tiny: 1.2 },
};

export const homeZoomFor = (avatarId, quality, zoom = 1) => zoom * (CORRECTION[avatarId]?.[quality] ?? 1);
