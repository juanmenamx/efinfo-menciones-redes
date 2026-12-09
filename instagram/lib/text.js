// Utilidades de texto, fechas y armado de búsquedas. Sin dependencias de Chrome
// para poder probarlas en Node.

export function normalizar(s) {
  return (s || '')
    .toString()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim();
}

// "Changan, Deepal; Avatr\nUNI-T" -> ["Changan","Deepal","Avatr","UNI-T"]
export function separarLista(s) {
  return (s || '')
    .split(/[,;\n]/)
    .map(x => x.trim())
    .filter(Boolean);
}

function termino(t) {
  const limpio = t.replace(/"/g, '');
  return /\s/.test(limpio) ? `"${limpio}"` : limpio;
}

export function fechaLocal(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function horaLocal(d = new Date()) {
  const p = n => String(n).padStart(2, '0');
  return `${fechaLocal(d)} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

const DIA = 24 * 3600 * 1000;

function medianoche(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

// "2026-12-01" -> Date local a las 00:00
function fechaDeTexto(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}

const corta = d => d.toLocaleDateString('es-MX', { day: 'numeric', month: 'short' }).replace('.', '');

// Periodo a revisar: { desde, hasta (exclusivo o null = ahora), etiqueta }
export function periodo(cfg, ahora = new Date()) {
  switch (cfg.ventana) {
    case '24h':
      return { desde: new Date(ahora.getTime() - DIA), hasta: null, etiqueta: '' };
    case '7d':
      return { desde: new Date(medianoche(ahora).getTime() - 7 * DIA), hasta: null, etiqueta: 'últimos 7 días' };
    case '30d':
      return { desde: new Date(medianoche(ahora).getTime() - 30 * DIA), hasta: null, etiqueta: 'últimos 30 días' };
    case 'rango': {
      const d = fechaDeTexto(cfg.rangoDesde);
      const h = fechaDeTexto(cfg.rangoHasta);
      if (!d || !h) throw new Error('Indica las fechas "desde" y "hasta" del rango en Opciones.');
      if (h < d) throw new Error('En el rango, la fecha "hasta" es anterior a "desde".');
      const hasta = new Date(h.getTime() + DIA); // incluye todo el día "hasta"
      return { desde: d, hasta, etiqueta: `del ${corta(d)} al ${corta(h)}` };
    }
    default:
      return { desde: medianoche(ahora), hasta: null, etiqueta: '' };
  }
}

// Compatibilidad: inicio del periodo.
export function inicioVentana(ventana, ahora = new Date()) {
  return periodo({ ventana }, ahora).desde;
}

// Consulta de búsqueda avanzada de X:
//   (a OR "b c") -x -"y z" since:YYYY-MM-DD until:YYYY-MM-DD lang:es
export function consultaX(tema, desde, idioma = 'es', hasta = null) {
  const kws = tema.palabras.map(termino);
  let q = kws.length > 1 ? `(${kws.join(' OR ')})` : (kws[0] || '');
  for (const ex of tema.excluir) q += ` -${termino(ex)}`;
  // X interpreta since: en UTC; restamos un día para no perder la mañana y
  // luego filtramos por hora exacta en el navegador.
  const margen = new Date(desde.getTime() - 24 * 3600 * 1000);
  q += ` since:${margen.toISOString().slice(0, 10)}`;
  if (hasta) {
    // until: es exclusivo y en UTC; sumamos un día de margen y filtramos en el navegador.
    q += ` until:${new Date(hasta.getTime() + DIA).toISOString().slice(0, 10)}`;
  }
  if (idioma && idioma !== 'todos') q += ` lang:${idioma}`;
  return q;
}

export function urlBusquedaX(tema, desde, idioma = 'es', hasta = null) {
  const q = encodeURIComponent(consultaX(tema, desde, idioma, hasta));
  return `https://x.com/search?q=${q}&src=typed_query&f=live`;
}

// Palabras clave que aparecen literalmente en el texto (sin acentos ni mayúsculas).
export function coincidencias(texto, palabras) {
  const t = normalizar(texto);
  return palabras.filter(p => t.includes(normalizar(p)));
}

// Nombre válido para una pestaña de Google Sheets.
export function nombreHoja(s) {
  const limpio = (s || '').replace(/[\[\]\*\?\/\\:]/g, ' ').replace(/\s+/g, ' ').trim();
  return (limpio || 'Sin cliente').slice(0, 95);
}

// ---------------- Instagram ----------------

const ALFABETO_IG = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

// El código de una publicación ("DZC6YYTojj4") codifica su ID, y el ID trae la hora
// de publicación (con minutos de diferencia). Sirve para filtrar por fecha sin abrirla.
export function fechaDeCodigoIG(codigo) {
  try {
    let id = 0n;
    for (const c of codigo) {
      const v = ALFABETO_IG.indexOf(c);
      if (v < 0) return null;
      id = id * 64n + BigInt(v);
    }
    return new Date(Number((id >> 23n) + 1314220021721n));
  } catch (e) {
    return null;
  }
}

export const urlBusquedaIG = q => `https://www.instagram.com/explore/search/keyword/?q=${encodeURIComponent(q)}`;
export const urlHashtagIG = h => `https://www.instagram.com/explore/tags/${encodeURIComponent(h)}/`;
export const urlCuentaIG = c => `https://www.instagram.com/${encodeURIComponent(c)}/`;
export const urlPublicacionIG = (codigo, tipo = 'p') => `https://www.instagram.com/${tipo}/${codigo}/`;

// Hashtags del tema: los de la columna "Hashtags"; si está vacía, se arman con las
// palabras clave ("Deepal S07" -> deepals07). Las @cuentas no cuentan como hashtag.
export function hashtagsDeTema(tema) {
  const base = (tema.hashtags && tema.hashtags.length) ? tema.hashtags : tema.palabras.filter(p => !p.startsWith('@'));
  const tags = base
    .map(h => normalizar(h).replace(/^#/, '').replace(/[^a-z0-9_]/g, ''))
    .filter(h => h.length >= 3 && h.length <= 40);
  return [...new Set(tags)];
}

// Cuentas a vigilar: las de la columna "Cuentas a vigilar" más las @ de las palabras clave.
export function cuentasDeTema(tema) {
  const deslizadas = tema.palabras.filter(p => p.startsWith('@')).map(p => p.slice(1));
  return [...new Set([...(tema.cuentas || []), ...deslizadas].map(c => c.trim()).filter(Boolean))];
}

// Búsquedas por palabra: las palabras clave que no son @cuentas ni #hashtags.
export function busquedasDeTema(tema) {
  return tema.palabras.filter(p => !p.startsWith('@') && !p.startsWith('#'));
}

const PALABRAS_ES = new Set(('de la que el en los se del las por un una para con no es al lo como más pero sus le ya o fue ' +
  'este esta ha muy también hay está nuevo nueva hoy aquí ahora sobre todo así qué cómo y').split(' '));
const PALABRAS_EN = new Set(('the and is of to in that it for on with as was at by this be are from or have an they ' +
  'you your new now here our we will just its').split(' '));
const PALABRAS_PT = new Set('não com uma para você são mais muito também está isso aqui então pelo pela'.split(' '));

// Instagram no marca el idioma; esto es una estimación por palabras frecuentes.
// Textos muy cortos (solo hashtags o emojis) se aceptan.
export function pareceIdioma(texto, idioma) {
  if (!idioma || idioma === 'todos') return true;
  // Otro alfabeto (tailandés, cirílico, árabe, chino...) que domina el texto: no es es/en/pt.
  const limpio = (texto || '').replace(/[#@]\S+/g, ' ').replace(/https?:\/\/\S+/g, ' ');
  const latinas = (limpio.match(/[A-Za-zÀ-ÿ]/g) || []).length;
  const otras = (limpio.match(/[\u0370-\u03FF\u0400-\u04FF\u0590-\u06FF\u0E00-\u0E7F\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF]/g) || []).length;
  if (otras > latinas) return false;
  const palabras = normalizar((texto || '').replace(/[#@]\S+/g, ' ').replace(/https?:\/\/\S+/g, ' '))
    .split(/[^a-zñ]+/).filter(Boolean);
  const cuenta = set => palabras.filter(p => set.has(p)).length;
  const es = cuenta(PALABRAS_ES);
  const en = cuenta(PALABRAS_EN);
  const pt = cuenta(PALABRAS_PT);
  if (es + en + pt < 2) return true;
  const gana = es >= en && es >= pt ? 'es' : en >= pt ? 'en' : 'pt';
  return gana === idioma;
}
