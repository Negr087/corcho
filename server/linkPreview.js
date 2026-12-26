const http = require("node:http");
const https = require("node:https");
const dns = require("node:dns");
const net = require("node:net");
const zlib = require("node:zlib");
const crypto = require("node:crypto");
const path = require("path");
const fs = require("fs");
const { PREVIEWS_DIR, getPreview, savePreview, allNoteTexts, listPreviews, deletePreview } = require("./db");
const { emitChange } = require("./events");
const { sniffImage } = require("./images");

// --- a donde se puede conectar el server ---
// Las URLs las escriben los usuarios, y el server vive en una red de casa:
// sin este filtro, una nota con "http://192.168.0.1" haria que el server le
// pegue al router. Solo se permiten direcciones publicas IPv4.
const blocked = new net.BlockList();
for (const [ip, bits] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16],
  ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
]) blocked.addSubnet(ip, bits, "ipv4");

const isPublicIp = (ip) => net.isIPv4(ip) && !blocked.check(ip, "ipv4");

// Se revisa la IP en el momento de conectar (no antes), asi un dominio que
// cambia de IP entre el chequeo y la conexion tampoco pasa.
function publicLookup(host, opts, cb) {
  dns.lookup(host, { family: 4, all: true }, (err, addrs) => {
    if (err) return cb(err);
    if (!addrs.length || !addrs.every((a) => isPublicIp(a.address))) return cb(new Error("direccion no permitida"));
    if (opts && opts.all) return cb(null, addrs);
    cb(null, addrs[0].address, 4);
  });
}

function checkUrl(raw, base) {
  const u = new URL(raw, base);
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("protocolo no permitido");
  if (u.port || u.username || u.password) throw new Error("URL no permitida");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host) && !isPublicIp(host)) throw new Error("direccion no permitida");
  return u;
}

const TIMEOUT_MS = 10000;
const MAX_REDIRECTS = 4;

// Descarga hasta maxBytes. Con `truncate` corta ahi (alcanza con el <head>);
// sin eso, pasarse es un error.
function download(url, { accept, maxBytes, truncate, signal, redirects = MAX_REDIRECTS }) {
  return new Promise((resolve, reject) => {
    const req = (url.protocol === "https:" ? https : http).get(
      url,
      {
        agent: false,
        lookup: publicLookup,
        signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; corcho-preview/1.0)",
          Accept: accept,
          "Accept-Language": "es-AR,es;q=0.9,en;q=0.7",
          "Accept-Encoding": "gzip, br, deflate",
        },
      },
      (res) => {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.destroy();
          if (redirects <= 0) return reject(new Error("demasiadas redirecciones"));
          let next;
          try {
            next = checkUrl(res.headers.location, url);
          } catch (err) {
            return reject(err);
          }
          return resolve(download(next, { accept, maxBytes, truncate, signal, redirects: redirects - 1 }));
        }
        if (res.statusCode !== 200) {
          res.destroy();
          return reject(new Error("HTTP " + res.statusCode));
        }
        const encoding = String(res.headers["content-encoding"] || "").toLowerCase();
        const unzip =
          encoding === "gzip" ? zlib.createGunzip()
          : encoding === "br" ? zlib.createBrotliDecompress()
          : encoding === "deflate" ? zlib.createInflate()
          : null;
        const stream = unzip ? res.pipe(unzip) : res;
        const chunks = [];
        let size = 0;
        const finish = () => {
          resolve({ buf: Buffer.concat(chunks), type: String(res.headers["content-type"] || ""), url });
        };
        res.on("error", reject);
        if (unzip) unzip.on("error", reject);
        stream.on("data", (chunk) => {
          size += chunk.length;
          if (size > maxBytes && !truncate) {
            reject(new Error("demasiado grande"));
            return res.destroy();
          }
          chunks.push(chunk);
          if (size >= maxBytes && truncate) {
            finish();
            res.destroy();
          }
        });
        stream.on("end", finish);
      }
    );
    req.on("error", reject);
  });
}

// --- leer titulo, imagen, etc. del HTML ---
const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ntilde: "ñ", aacute: "á", eacute: "é", iacute: "í", oacute: "ó", uacute: "ú" };
function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] || all;
    const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}
const tidy = (s, max) => {
  const t = decodeEntities(s || "").replace(/\s+/g, " ").trim();
  return t.length > max ? t.slice(0, max - 1).trimEnd() + "…" : t;
};

function decodeHtml(buf, type) {
  const declared = type.match(/charset=["']?([\w-]+)/i) || buf.toString("latin1", 0, 2048).match(/<meta[^>]+charset=["']?([\w-]+)/i);
  try {
    return new TextDecoder(declared ? declared[1] : "utf-8").decode(buf);
  } catch (e) {
    return buf.toString("utf8");
  }
}

function parseHtml(html, url) {
  const meta = {};
  for (const [tag] of html.matchAll(/<meta\s[^>]*>/gi)) {
    const attrs = {};
    for (const m of tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)) {
      attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4];
    }
    const key = (attrs.property || attrs.name || "").toLowerCase();
    if (key && attrs.content && !(key in meta)) meta[key] = attrs.content;
  }
  const titleTag = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const image = meta["og:image:secure_url"] || meta["og:image"] || meta["og:image:url"] || meta["twitter:image"] || meta["twitter:image:src"];
  let imageUrl = null;
  if (image) {
    try {
      imageUrl = new URL(decodeEntities(image).trim(), url).href;
    } catch (e) {}
  }
  return {
    title: tidy(meta["og:title"] || meta["twitter:title"] || (titleTag && titleTag[1]), 200),
    description: tidy(meta["og:description"] || meta["twitter:description"] || meta.description, 300),
    site: tidy(meta["og:site_name"], 60) || new URL(url).hostname.replace(/^www\./, ""),
    imageUrl,
  };
}

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

function storeImage(buf) {
  const ext = sniffImage(buf);
  if (!ext) return null;
  const file = crypto.randomBytes(20).toString("hex") + "." + ext;
  fs.writeFileSync(path.join(PREVIEWS_DIR, file), buf);
  return file;
}

async function fetchPreview(rawUrl) {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const page = await download(checkUrl(rawUrl), {
    accept: "text/html,application/xhtml+xml,image/*;q=0.8,*/*;q=0.5",
    maxBytes: MAX_IMAGE_BYTES,
    truncate: true,
    signal,
  });
  const host = page.url.hostname.replace(/^www\./, "");
  // el link es directamente una foto
  if (/^image\//i.test(page.type)) {
    const image = page.buf.length < MAX_IMAGE_BYTES ? storeImage(page.buf) : null;
    if (!image) throw new Error("imagen no soportada");
    return { title: "", description: "", site: host, image };
  }
  if (!/html/i.test(page.type)) throw new Error("no es una pagina");
  const { imageUrl, ...info } = parseHtml(decodeHtml(page.buf, page.type), page.url.href);
  if (!info.title) throw new Error("sin titulo");
  let image = null;
  if (imageUrl) {
    try {
      const img = await download(checkUrl(imageUrl), { accept: "image/*", maxBytes: MAX_IMAGE_BYTES, signal: AbortSignal.timeout(TIMEOUT_MS) });
      image = storeImage(img.buf);
    } catch (err) {
      // sin foto, el recorte sale igual con el titulo
    }
  }
  return { ...info, image };
}

// Primera URL de un texto, sin la puntuacion que quede pegada al final.
function firstUrl(text) {
  const m = String(text || "").match(/https?:\/\/[^\s<>"']+/i);
  if (!m) return null;
  const url = m[0].replace(/[.,;:!?)\]}]+$/, "");
  return url.length <= 2000 && URL.canParse(url) ? url : null;
}

// --- cola ---
// Las previas se buscan de fondo la primera vez que alguien ve la nota; al
// llegar se avisa a las paginas abiertas y el recorte aparece solo.
const RETRY_MS = 24 * 60 * 60 * 1000;
const MAX_PARALLEL = 2;
const waiting = new Map(); // url -> Set de dueños a avisar
const queue = [];
let running = 0;

function enqueue(url, owner) {
  if (waiting.has(url)) return waiting.get(url).add(owner);
  waiting.set(url, new Set([owner]));
  queue.push(url);
  pump();
}
function pump() {
  while (running < MAX_PARALLEL && queue.length) {
    const url = queue.shift();
    running++;
    fetchPreview(url)
      .then((p) => savePreview(url, { ...p, ok: true }), () => savePreview(url, { ok: false }))
      .catch((err) => console.error("No se pudo guardar la vista previa:", err.message))
      .finally(() => {
        running--;
        const owners = waiting.get(url);
        waiting.delete(url);
        const saved = getPreview(url);
        if (saved && saved.ok) for (const o of owners) emitChange(o);
        pump();
      });
  }
}

// Suma `preview` a las notas que tienen un link (y encarga las que faltan).
function withPreviews(notes, owner) {
  return notes.map((n) => {
    const url = firstUrl(n.body) || firstUrl(n.title);
    if (!url) return n;
    const p = getPreview(url);
    if (!p || (!p.ok && Date.now() - p.fetched_at > RETRY_MS)) enqueue(url, owner);
    if (!p || !p.ok) return n;
    return { ...n, preview: { url, title: p.title, description: p.description, site: p.site, image: p.image } };
  });
}

// Borra las previas de links que ya no estan en ninguna nota.
function purgePreviews() {
  const used = new Set();
  for (const n of allNoteTexts()) used.add(firstUrl(n.body) || firstUrl(n.title));
  for (const p of listPreviews()) {
    if (used.has(p.url)) continue;
    deletePreview(p.url);
    if (p.image) fs.unlink(path.join(PREVIEWS_DIR, p.image), () => {});
  }
}

module.exports = { withPreviews, purgePreviews, fetchPreview, firstUrl, parseHtml, checkUrl, isPublicIp };
