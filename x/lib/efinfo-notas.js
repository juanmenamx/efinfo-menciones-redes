// Subir notas al sistema EFINFO (documento "Historias de Instagram", formas 1 y 2):
//   POST rs/cache-metadata   -> la API descarga el testigo (imagen o video original) y arma la pre-nota
//   GET  rs/cache-metadata   -> buscar el registro de cada liga
//   GET  rs/cache-metadata/{id}?content=true -> archivos (source_encode), medio, autor, género, sección
//   POST rs/notas            -> crear la nota con el testigo de la caché
//   PATCH rs/cache-metadata/{id} + POST rs/nota-usage-cache-metadata -> ligar la caché con la nota
// La extensión no descarga nada de la red social: el testigo lo baja la API de EFINFO.

const dormir = ms => new Promise(r => setTimeout(r, ms));

export class ErrorSesionEfinfo extends Error {}

// ---------- Sesión (documento "Autenticación") ----------
// POST auth/Auth/login con usuario y contraseña de EFINFO (app "scsn"). El token dura 3 días y no se renueva:
// se guarda solo el token (nunca la contraseña) y, al caducar, hay que volver a iniciar sesión en Opciones.

const CLAVE_SESION = 'efinfoSesion';
const DURACION_MS = 3 * 24 * 3600 * 1000;

export async function sesionEfinfo() {
  const { [CLAVE_SESION]: s } = await chrome.storage.local.get(CLAVE_SESION);
  return s && s.token && s.vence > Date.now() ? s : null;
}

export async function cerrarSesionEfinfo() {
  await chrome.storage.local.remove(CLAVE_SESION);
}

export async function iniciarSesionEfinfo(cfg, usuario, contrasena) {
  if (!cfg.efinfoApiKey) throw new Error('Primero guarda la clave del sistema (x-api-key).');
  const res = await fetch(baseEfinfo(cfg) + 'auth/Auth/login', {
    method: 'POST',
    credentials: 'omit',
    headers: { 'Content-Type': 'application/json', 'x-api-key': cfg.efinfoApiKey },
    body: JSON.stringify({ username: usuario, password: contrasena, app: 'scsn' })
  });
  let j = null;
  try { j = await res.json(); } catch (e) { /* sin JSON */ }
  if (!j || !j.success || !j.data || !j.data.token) {
    throw new Error((j && typeof j.data === 'string' && j.data) || `el sistema respondió ${res.status}`);
  }
  const u = j.data.user || {};
  if (!u.idData4) throw new Error('El usuario no tiene idData4: el sistema no le dejará crear notas. Pide que lo den de alta.');
  const sesion = { token: j.data.token, usuario: u.username || usuario, idData4: u.idData4, rol: u.rol || '', vence: Date.now() + DURACION_MS - 10 * 60000 };
  await chrome.storage.local.set({ [CLAVE_SESION]: sesion });
  return sesion;
}

export function baseEfinfo(cfg) {
  const u = cfg.efinfoApiUrl || 'https://pmedia.efinf.com/apisc/rs/Notas/checkDuplicates';
  const i = u.indexOf('/rs/');
  return i >= 0 ? u.slice(0, i + 1) : 'https://pmedia.efinf.com/apisc/';
}

async function api(cfg, metodo, ruta, cuerpo) {
  if (!cfg.efinfoApiKey) throw new ErrorSesionEfinfo('Falta la clave del sistema (x-api-key) en Opciones.');
  const sesion = await sesionEfinfo();
  if (!sesion) throw new ErrorSesionEfinfo('Inicia sesión del sistema en Opciones (la sesión dura 3 días).');
  for (let intento = 0; intento < 3; intento++) {
    const res = await fetch(baseEfinfo(cfg) + ruta, {
      method: metodo,
      credentials: 'omit',
      headers: {
        'x-api-key': cfg.efinfoApiKey,
        Authorization: `Bearer ${sesion.token}`,
        ...(cuerpo ? { 'Content-Type': 'application/json' } : {})
      },
      body: cuerpo ? JSON.stringify(cuerpo) : undefined
    });
    let j = null;
    try { j = await res.json(); } catch (e) { /* sin JSON */ }
    if (res.status === 401 || (j && j.status === 401)) {
      const msg = j && typeof j.data === 'string' ? j.data : 'sin detalle';
      if (/token de usuario/i.test(msg)) {
        await cerrarSesionEfinfo();
        throw new ErrorSesionEfinfo('La sesión del sistema caducó; vuelve a iniciar sesión en Opciones.');
      }
      throw new ErrorSesionEfinfo(`Clave del sistema (x-api-key): ${msg}. Pide a EFINFO que la revise.`);
    }
    if ((res.status === 429 || res.status >= 500) && intento < 2) { await dormir(4000 * (intento + 1)); continue; }
    if (!j) throw new Error(`el sistema respondió ${res.status} sin JSON`);
    if (j.success === false) throw new Error(typeof j.data === 'string' ? j.data : `error ${j.status || res.status}`);
    return j;
  }
  throw new Error('el sistema siguió ocupado');
}

export const normalizarLiga = u => (u || '').trim().replace(/[?#].*$/, '').replace(/\/+$/, '').toLowerCase();

// 1) Manda las ligas a la caché (la API descarga cada testigo; una lista larga tarda).
export async function guardarEnCache(cfg, ligas, tipo, { descripcion, fechaLote } = {}) {
  const cuerpo = { urls: ligas.map(url => ({ url, type: tipo })) };
  if (descripcion) cuerpo.descripcion = descripcion;
  if (fechaLote) cuerpo.fecha_lote = fechaLote;
  const j = await api(cfg, 'POST', 'rs/cache-metadata', cuerpo);
  return j.data || {};
}

// 2) Registros de caché recientes de esas ligas (el más nuevo de cada una). La respuesta de
//    POST rs/cache-metadata no trae los ids, así que se buscan en la lista.
export async function buscarEnCache(cfg, ligas, desdeMs) {
  const faltan = new Set(ligas.map(normalizarLiga));
  const encontrados = new Map();
  for (let pagina = 1; pagina <= 6 && faltan.size; pagina++) {
    const j = await api(cfg, 'GET', `rs/cache-metadata?order=DESC&limit=50&page=${pagina}`);
    const lista = Array.isArray(j.data) ? j.data : (j.data && (j.data.items || j.data.data)) || [];
    if (!lista.length) break;
    for (const r of lista) {
      const k = normalizarLiga(r.url);
      if (faltan.has(k)) { encontrados.set(k, r); faltan.delete(k); }
    }
    const masViejo = Date.parse(lista[lista.length - 1].created_at || '');
    if (desdeMs && masViejo && masViejo < desdeMs - 10 * 60000) break;
  }
  return encontrados; // liga normalizada -> registro
}

export async function contenidoCache(cfg, id) {
  const j = await api(cfg, 'GET', `rs/cache-metadata/${id}?content=true`);
  return j.data || {};
}

export async function crearNota(cfg, idempotencyKey, nota, media) {
  const j = await api(cfg, 'POST', 'rs/notas', { idempotency_key: idempotencyKey, operations: [{ nota, media }] });
  const n = j.data && j.data.notes && j.data.notes[0];
  if (!n || !n.nota || !n.nota.id) throw new Error('el sistema no devolvió el id de la nota');
  return n;
}

export async function marcarCacheUsada(cfg, cacheId, notaId) {
  await api(cfg, 'PATCH', `rs/cache-metadata/${cacheId}`, { is_used: true });
  await api(cfg, 'POST', 'rs/nota-usage-cache-metadata', { cache_id: Number(cacheId), nota_id: Number(notaId) });
}
