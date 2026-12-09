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
