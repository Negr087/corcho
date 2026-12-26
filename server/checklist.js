// Listas tildables: una linea "- leche" es un item pendiente y "- [x] leche"
// uno tildado. El estado vive en el texto de la nota, asi que se edita,
// busca, copia y exporta como cualquier otra cosa.
// OJO: public/app.js tiene la misma expresion (ITEM_RE); van juntas.
const ITEM_RE = /^(\s*)(?:[-*•]\s+(?:\[([ xX]?)\]\s+)?|\[([ xX]?)\]\s+)(\S.*)$/;

const splitLines = (body) => String(body || "").split(/\r?\n/);

// [{ line, text, checked }] -- `line` es el numero de linea dentro del texto
function parseItems(body) {
  const items = [];
  splitLines(body).forEach((raw, line) => {
    const m = raw.match(ITEM_RE);
    if (m) items.push({ line, text: m[4].trim(), checked: (m[2] || m[3] || "").toLowerCase() === "x" });
  });
  return items;
}

// Devuelve el texto con ese item tildado/destildado, o null si en esa linea
// ya no esta ese item (la nota se edito mientras tanto).
function setItem(body, line, text, checked) {
  const lines = splitLines(body);
  const m = typeof lines[line] === "string" && lines[line].match(ITEM_RE);
  if (!m || m[4].trim() !== text) return null;
  lines[line] = `${m[1]}- [${checked ? "x" : " "}] ${m[4]}`;
  return lines.join("\n");
}

module.exports = { parseItems, setItem };
