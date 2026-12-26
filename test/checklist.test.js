const { test } = require("node:test");
const assert = require("node:assert");
const { parseItems, setItem } = require("../server/checklist");
const { deriveNote } = require("../server/noteHeuristics");

test("reconoce items con guion, asterisco y casilla", () => {
  const items = parseItems("Compras\n- leche\n* pan\n- [x] huevos\n[ ] queso\n-5 grados\nfin - nada");
  assert.deepEqual(items.map((i) => [i.line, i.text, i.checked]), [
    [1, "leche", false], [2, "pan", false], [3, "huevos", true], [4, "queso", false],
  ]);
});

test("un link en markdown no se confunde con una casilla", () => {
  assert.equal(parseItems("- [x](https://a.com)")[0].checked, false);
  assert.equal(parseItems("- [nota](https://a.com)")[0].text, "[nota](https://a.com)");
});

test("tilda y destilda sin tocar lo demas", () => {
  const body = "Compras\n- leche\n- pan";
  const on = setItem(body, 1, "leche", true);
  assert.equal(on, "Compras\n- [x] leche\n- pan");
  assert.equal(setItem(on, 1, "leche", false), "Compras\n- [ ] leche\n- pan");
});

test("no tilda si en esa linea ya hay otra cosa", () => {
  assert.equal(setItem("- pan\n- leche", 0, "leche", true), null);
  assert.equal(setItem("- pan", 7, "pan", true), null);
});

test("una lista por Telegram usa el primer renglon de titulo", () => {
  const n = deriveNote("Compras:\n- leche\n- pan");
  assert.equal(n.title, "Compras");
  assert.equal(n.body, "- leche\n- pan");
  assert.equal(n.tags, "compra");
  assert.equal(deriveNote("- leche\n- pan").title, "Lista");
});
