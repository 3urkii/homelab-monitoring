// Text measurement in the G2 glasses' own font (@evenrealities/pretext: the firmware's LVGL
// font metrics and kerning, 27 px lines). The package is ES-module only, so it is loaded
// once with import() and handed to the code that lays text out.

let font = null;
function loadFont() {
  if (!font) font = import('@evenrealities/pretext').then((m) => ({ width: m.getTextWidth, truncate: m.pxTruncate }));
  return font;
}

const LINE_PX = 27;

module.exports = { loadFont, LINE_PX };
