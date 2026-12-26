const { test } = require("node:test");
const assert = require("node:assert");
process.env.CORCHO_DATA_DIR = require("fs").mkdtempSync(require("path").join(require("os").tmpdir(), "corcho-test-"));
const { firstUrl, parseHtml, checkUrl, isPublicIp, fetchPreview } = require("../server/linkPreview");

test("saca la primera URL sin la puntuacion del final", () => {
  assert.equal(firstUrl("mirá esto (https://a.com/x?y=1). Después https://b.com"), "https://a.com/x?y=1");
  assert.equal(firstUrl("nada por aca"), null);
});

test("no deja pasar direcciones internas", () => {
  for (const u of [
    "http://127.0.0.1/", "http://192.168.0.1/", "http://10.1.2.3/", "http://172.17.0.1/", "http://169.254.169.254/",
    "http://100.100.1.1/", "http://2130706433/", "http://0x7f.1/", "http://[::1]/", "http://[::ffff:127.0.0.1]/",
    "http://ejemplo.com:3000/", "ftp://ejemplo.com/", "file:///etc/passwd", "http://u:p@ejemplo.com/",
  ]) assert.throws(() => checkUrl(u), undefined, u);
  assert.equal(isPublicIp("8.8.8.8"), true);
  assert.equal(checkUrl("https://ejemplo.com/a").hostname, "ejemplo.com");
});

test("un dominio que apunta a la red interna tampoco pasa", async () => {
  await assert.rejects(fetchPreview("http://localhost/"), /no permitida/);
});

test("lee titulo, sitio e imagen", () => {
  const p = parseHtml(
    `<head><title>Otro</title><meta content="Caf&eacute; &amp; pan &#39;rico&#39;" property="og:title">
     <meta name='description' content='Una "nota"'><meta property="og:image" content="/foto.jpg?a=1&amp;b=2"></head>`,
    "https://www.diario.com/nota"
  );
  assert.deepEqual(p, {
    title: "Café & pan 'rico'", description: 'Una "nota"', site: "diario.com", imageUrl: "https://www.diario.com/foto.jpg?a=1&b=2",
  });
});
