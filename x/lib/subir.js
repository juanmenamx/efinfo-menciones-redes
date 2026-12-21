// Botón "Subir marcadas": toma las filas con la casilla "Subir" marcada, manda su liga a la caché del
// sistema EFINFO (la API baja el testigo), crea la nota con encabezado, síntesis y calificación de la
// fila (que la persona revisó) y anota el resultado. Igual para todas las redes; cambia RED_TIPO.

import { leerHoja, escribirCeldas, titulosDeHojas, letraColumna, HOJA_RESUMEN, HOJA_DESCARTADAS } from './google.js';
import { nombreHoja } from './text.js';
import {
  guardarEnCache, buscarEnCache, contenidoCache, crearNota, marcarCacheUsada, normalizarLiga, ErrorSesionEfinfo
} from './efinfo-notas.js';

// type que espera rs/cache-metadata para cada red (X y TikTok: confirmar con el área de sistemas).
const RED_TIPO = { Instagram: 'instagram', X: 'twitter', TikTok: 'tiktok' };
const LOTE_CACHE = 5;
const CALIF = { positivo: 'positivo', positiva: 'positivo', negativo: 'negativo', negativa: 'negativo', neutro: 'neutro', neutra: 'neutro' };

const idGenero = g => g && (g.id ?? g.idgenero ?? g.id_genero ?? g.idGenero);
const numero = v => (typeof v === 'number' ? v : parseInt(String(v || '').replace(/[^\d]/g, ''), 10));

async function claveIdempotencia(liga) {
  const k = 'idem_' + normalizarLiga(liga);
  const { [k]: v } = await chrome.storage.local.get(k);
  if (v) return v;
  const nueva = crypto.randomUUID();
  await chrome.storage.local.set({ [k]: nueva });
  return nueva;
}

// temas: los del Sheet maestro (para los ids de tema EFINFO de cada fila)
export async function subirMarcadas({ cfg, red, sheetId, temas, bitacora, avance, cancelado }) {
  const tipo = RED_TIPO[red];
  const idsTema = new Map(temas.map(t => [`${nombreHoja(t.cliente)}|${t.tema}`, t.temasEfinfo || []]));

  // 1) Filas marcadas
  const { hojas } = await titulosDeHojas(sheetId);
  const trabajo = [];
  for (const hoja of hojas) {
    if (hoja === HOJA_RESUMEN || hoja === HOJA_DESCARTADAS) continue;
    const valores = await leerHoja(sheetId, hoja, { crudo: true });
    if (!valores.length) continue;
    const enc = valores[0].map(String);
    const c = n => enc.indexOf(n);
    if (c('Subir') < 0 || c('Liga') < 0) continue;
    valores.slice(1).forEach((f, k) => {
      const marcada = f[c('Subir')] === true || /^(true|verdadero)$/i.test(String(f[c('Subir')] || ''));
      const estado = String(f[c('Estado de subida')] || '');
      if (!marcada || /^Subida/.test(estado)) return;
      trabajo.push({ hoja, fila: k + 2, f, c });
    });
  }
  await bitacora(`${trabajo.length} publicaciones marcadas para subir.`);
  if (!trabajo.length) return { subidas: 0, errores: 0 };

  const anotar = async (t, estado, idNota = '') => {
    const col = n => `'${t.hoja.replace(/'/g, "''")}'!${letraColumna(t.c(n))}${t.fila}`;
    const datos = [{ range: col('Estado de subida'), values: [[estado]] }, { range: col('ID nota'), values: [[idNota]] }];
    if (idNota && t.c('En el sistema') >= 0) {
      datos.push({ range: col('En el sistema'), values: [['Sí']] });
      datos.push({ range: col('Detalle en el sistema'), values: [[`nota ${idNota} (subida desde la extensión)`]] });
    }
    await escribirCeldas(sheetId, datos);
  };

  let subidas = 0;
  let errores = 0;
  let hechos = 0;
  for (let i = 0; i < trabajo.length && !cancelado(); i += LOTE_CACHE) {
    const lote = trabajo.slice(i, i + LOTE_CACHE);
    const valor = (t, n) => (t.c(n) >= 0 ? t.f[t.c(n)] : '');

    // Revisión previa: lo que no se puede subir se anota sin llamar a la API
    const listos = [];
    for (const t of lote) {
      const falta = [];
      if (!String(valor(t, 'Encabezado')).trim()) falta.push('encabezado');
      if (/^(Sí|Probable)$/.test(String(valor(t, 'En el sistema')))) {
        await anotar(t, 'No se subió: ya está en el sistema');
        continue;
      }
      if (falta.length) { await anotar(t, `Error: falta ${falta.join(', ')}`); errores++; continue; }
      listos.push(t);
    }
    if (!listos.length) continue;

    // 2) Caché: la API baja el testigo de cada liga
    const inicio = Date.now();
    const fechaLote = String(valor(listos[0], 'Fecha publicación')).slice(0, 10);
    try {
      const r = await guardarEnCache(cfg, listos.map(t => valor(t, 'Liga')), tipo, {
        descripcion: `Extensión de menciones (${red})`,
        fechaLote: /^\d{4}-\d{2}-\d{2}$/.test(fechaLote) && fechaLote <= new Date().toISOString().slice(0, 10) ? fechaLote : undefined
      });
      await bitacora(`  Caché: ${r.message || `${r.inserted || 0} de ${r.total || listos.length}`}` +
        (r.pending_multimedia ? `; ${r.pending_multimedia} sin archivo` : ''));
    } catch (e) {
      if (e instanceof ErrorSesionEfinfo) throw e;
      for (const t of listos) await anotar(t, `Error en caché: ${e.message}`);
      errores += listos.length;
      continue;
    }
    const registros = await buscarEnCache(cfg, listos.map(t => valor(t, 'Liga')), inicio);

    // 3) Una nota por publicación
    for (const t of listos) {
      if (cancelado()) break;
      const liga = valor(t, 'Liga');
      try {
        const reg = registros.get(normalizarLiga(liga));
        if (!reg) throw new Error('no apareció en la caché');
        if (reg.has_error) throw new Error(`la caché no pudo bajarla: ${reg.error_message || 'sin detalle'}`);
        const ct = await contenidoCache(cfg, reg.id);
        const archivos = ['posts', 'reels', 'videos', 'stories']
          .flatMap(k => (ct[k] && ct[k].result) || [])
          .filter(a => a && a.source_encode);
        if (!archivos.length) throw new Error('la caché no tiene el testigo (pendiente de multimedia)');
        const meta = ct.extrametadata || {};
        const genero = idGenero(meta.genero) ?? (String(valor(t, 'Tipo')) === 'Reel' ? cfg.idGeneroReel : cfg.idGeneroPublicacion);
        if (!meta.medio || !meta.medio.id) throw new Error('la caché no trae el medio');
        if (!genero) throw new Error('la caché no trae el género; ponlo en Opciones');
        const autores = (meta.autor || []).map(a => a.id).filter(Boolean);
        if (!autores.length) throw new Error('la caché no trae autor');

        const calif = CALIF[String(valor(t, 'Calificación')).trim().toLowerCase()];
        const temasFila = (idsTema.get(`${t.hoja}|${valor(t, 'Tema')}`) || []).map(id => ({ id: Number(id), ...(calif ? { calificacion: calif } : {}) }));
        const interaccion = {};
        const likes = numero(valor(t, 'Me gusta'));
        const comentarios = numero(valor(t, 'Comentarios'));
        const vistas = numero(valor(t, 'Vistas'));
        if (Number.isFinite(likes)) interaccion.likes = likes;
        if (Number.isFinite(comentarios)) interaccion.comments = comentarios;
        if (Number.isFinite(vistas)) interaccion.reproductions = vistas;
        const fecha = /^\d{4}-\d{2}-\d{2}/.test(String(valor(t, 'Fecha publicación')))
          ? String(valor(t, 'Fecha publicación')).slice(0, 10)
          : (reg.extra_attributes && reg.extra_attributes.fecha_lote) || String(reg.created_at || '').slice(0, 10);

        const nota = {
          encabezado: String(valor(t, 'Encabezado')).trim().slice(0, 200),
          abstract: String(valor(t, 'Síntesis') || ''),
          transcripcion: String(valor(t, 'Texto') || ''),
          url: liga,
          fecha,
          seccion: (meta.nota && meta.nota.seccion) || (String(valor(t, 'Tipo')) === 'Reel' ? 'Reel' : 'Publicación'),
          idmedio: Number(meta.medio.id),
          idgenero: Number(genero),
          autores,
          interaccion,
          ...(temasFila.length ? { temas: temasFila } : {})
        };
        const media = archivos.map(a => ({ source: 'social', url_encode: a.source_encode }));
        const n = await crearNota(cfg, await claveIdempotencia(liga), nota, media);
        try {
          await marcarCacheUsada(cfg, reg.id, n.nota.id);
        } catch (e) {
          await bitacora(`  Nota ${n.nota.id}: creada, pero no se pudo marcar la caché como usada (${e.message}).`, 'aviso');
        }
        await anotar(t, `Subida ${new Date().toLocaleString('es-MX')}`, n.nota.id);
        subidas++;
      } catch (e) {
        if (e instanceof ErrorSesionEfinfo) throw e;
        await anotar(t, `Error: ${e.message}`);
        errores++;
      }
    }
    hechos += lote.length;
    await avance(Math.min(hechos, trabajo.length), trabajo.length);
    await bitacora(`  ${Math.min(hechos, trabajo.length)} de ${trabajo.length}: ${subidas} subidas, ${errores} con error.`);
  }
  return { subidas, errores };
}
