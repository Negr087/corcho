// Tipo de imagen segun sus primeros bytes (no se confia en el nombre ni en
// el Content-Type). Devuelve la extension, o null si no es una imagen de las
// que aceptamos. SVG queda afuera a proposito: puede traer scripts.
function sniffImage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf.readUInt32BE(0) === 0x89504e47) return "png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.toString("latin1", 0, 4) === "GIF8") return "gif";
  if (buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return "webp";
  return null;
}

module.exports = { sniffImage };
