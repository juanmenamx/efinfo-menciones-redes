import { getConfig, saveConfig, parseSheetId } from './lib/config.js';
import { revisarPerfilesSheet } from './lib/perfiles.js';
import { leerPerfilIG } from './lib/ig-perfil.js';
import {
  periodo, fechaLocal, horaLocal, coincidencias, nombreHoja, normalizar,
  urlBusquedaIG, urlHashtagIG, urlCuentaIG, urlPublicacionIG,
  hashtagsDeTema, cuentasDeTema, busquedasDeTema, pareceIdioma
} from './lib/text.js';
import {
  leerTemas, crearPlantillaTemas, sheetDelDia, asegurarHoja, leerColumna, agregarFilas, asegurarCasillas,
  COLUMNAS, COLUMNAS_PERFIL, COL_LIGA, HOJA_DESCARTADAS, COLUMNAS_DESCARTADAS, COL_LIGA_DESCARTADAS,
  HOJA_RESUMEN
} from './lib/google.js';
import { filtrarRelevancia, probarIA, redactarNotas } from './lib/ai.js';
import { subirMarcadas } from './lib/subir.js';
import { ErrorSesionEfinfo } from './lib/efinfo-notas.js';
import { revisarEnSistema } from './lib/efinfo.js';
import { recolectarCodigosIG, leerPublicacionesIG } from './lib/ig-scraper.js';

const RED = 'Instagram';
const LOTE_LECTURA = 5;        // publicaciones que se leen por llamada (~20 s)
const PAUSA_LECTURA = 2500;    // pausa base entre publicaciones (ms), con variación al azar
const BLOQUE_GUARDADO = 50;    // se filtra y guarda en el Sheet cada tantas publicaciones leídas
const ESPERAS_LIMITE = [3, 10, 20]; // minutos de espera ante límites seguidos; después se detiene
let corriendo = false;
let cancelar = false;

const dormir = ms => new Promise(r => setTimeout(r, ms));

// ---------- estado visible en el popup ----------

async function estado(parche) {
  const { runState = {} } = await chrome.storage.local.get('runState');
  await chrome.storage.local.set({ runState: { ...runState, ...parche } });
}

async function bitacora(msg, nivel = 'info') {
  const { runState = {} } = await chrome.storage.local.get('runState');
  const log = [...(runState.log || []), { t: horaLocal().slice(11), msg, nivel }].slice(-300);
  await chrome.storage.local.set({ runState: { ...runState, log } });
}

// ---------- mensajes del popup y de opciones ----------

chrome.runtime.onMessage.addListener((msg, _sender, responder) => {
  const tareas = {
    iniciar: async () => {
      if (corriendo) return { ok: false, error: 'Ya hay una búsqueda en curso.' };
      correr();
      return { ok: true };
    },
    detener: async () => {
      if (corriendo) {
        cancelar = true;
        await bitacora('Deteniendo… se guarda lo que ya se leyó.', 'aviso');
      } else {
        // La extensión se reinició a media corrida: no hay nada corriendo, solo quedó el estado.
        await bitacora('No había una búsqueda activa (la extensión se reinició). Listo para correr de nuevo.', 'aviso');
        await estado({ corriendo: false, fin: Date.now() });
      }
      return { ok: true };
    },
    subirMarcadas: async () => {
      if (corriendo) return { ok: false, error: 'Ya hay una búsqueda o revisión en curso.' };
      correrSubida(msg.sheet);
      return { ok: true };
    },
    revisarPerfiles: async () => {
      if (corriendo) return { ok: false, error: 'Ya hay una búsqueda o revisión en curso.' };
      correrPerfiles(msg.sheet);
      return { ok: true };
    },
    probarTemas: async () => {
      const cfg = await getConfig();
      if (!cfg.masterSheetId) throw new Error('Primero indica el Sheet de temas.');
      return { ok: true, temas: await leerTemas(cfg.masterSheetId) };
    },
    crearPlantilla: async () => {
      const r = await crearPlantillaTemas();
      await saveConfig({ masterSheetId: r.id });
      return { ok: true, ...r };
    },
    probarIA: async () => {
      const cfg = await getConfig();
      if (cfg.aiProvider === 'none') throw new Error('Elige un proveedor de IA.');
      if (!cfg.aiKey) throw new Error('Falta la clave de API.');
      return { ok: true, resultado: await probarIA(cfg) };
    }
  };
  const tarea = tareas[msg && msg.tipo];
  if (!tarea) return false;
  tarea().then(responder).catch(e => responder({ ok: false, error: e.message }));
  return true;
});

// ---------- utilidades de pestañas ----------

function esperarCarga(tabId, maxMs = 30000) {
  return new Promise(resolve => {
    let listo = false;
    const fin = () => {
      if (listo) return;
      listo = true;
      chrome.tabs.onUpdated.removeListener(oyente);
      clearTimeout(reloj);
      resolve();
    };
    const oyente = (id, info) => { if (id === tabId && info.status === 'complete') fin(); };
    const reloj = setTimeout(fin, maxMs);
    chrome.tabs.onUpdated.addListener(oyente);
    chrome.tabs.get(tabId).then(t => { if (t.status === 'complete') fin(); }).catch(fin);
  });
}

async function ejecutar(tabId, func, args) {
  const [{ result } = {}] = await chrome.scripting.executeScript({ target: { tabId }, func, args: [args] });
  return result;
}

class ErrorSesion extends Error {}

// ---------- una fuente: búsqueda, hashtag o cuenta ----------

async function recolectarFuente(tabId, fuente, per, cfg) {
  await chrome.tabs.update(tabId, { url: fuente.url });
  await dormir(800);
  await esperarCarga(tabId);
  await dormir(2500);

  const tab = await chrome.tabs.get(tabId);
  const codigos = new Map();
  let primero = true;
  let motivo = '';
  let ocultas = 0;
  for (let tramo = 0; tramo < 40 && !cancelar; tramo++) {
    const r = await ejecutar(tabId, recolectarCodigosIG, {
      desdeMs: per.desde.getTime(),
      hastaMs: per.hasta ? per.hasta.getTime() : null,
      maxCodigos: cfg.maxPorTema,
      maxMs: 20000,
      primero,
      cronologico: fuente.tipo === 'cuenta'
    });
    primero = false;
    if (!r) { motivo = 'la página no respondió'; break; }
    if (r.estado === 'login') throw new ErrorSesion('No hay sesión de Instagram en este Chrome. Inicia sesión en instagram.com y vuelve a correr.');
    r.codigos.forEach(c => codigos.set(c.codigo, c));
    if (r.estado === 'oculta') {
      ocultas++;
      if (ocultas === 1) await bitacora('  La ventana de búsqueda quedó oculta; la traigo al frente. No la minimices ni la tapes.', 'aviso');
      await chrome.windows.update(tab.windowId, { focused: true, state: 'normal' }).catch(() => {});
      await dormir(1500);
      if (ocultas >= 10) { motivo = 'la ventana de búsqueda estuvo oculta'; break; }
      continue;
    }
    if (r.terminado) { motivo = r.motivo || ''; break; }
  }
  return { codigos: [...codigos.values()], motivo };
}

// ---------- corrida completa ----------

async function correr() {
  corriendo = true;
  cancelar = false;
  await chrome.storage.local.set({
    runState: { corriendo: true, inicio: Date.now(), log: [], hoja: null, avance: { hechos: 0, total: 0 } }
  });
  const despierto = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  let ventanaId = null;

  try {
    const cfg = await getConfig();
    if (!cfg.masterSheetId) throw new Error('Configura el Google Sheet de temas en Opciones.');

    await bitacora('Leyendo temas del Sheet maestro…');
    const temas = await leerTemas(cfg.masterSheetId);
    if (!temas.length) throw new Error('No hay temas activos en el Sheet maestro.');
    await bitacora(`${temas.length} temas activos de ${new Set(temas.map(t => t.cliente)).size} clientes.`);
    await estado({ avance: { hechos: 0, total: temas.length } });

    const ahora = new Date();
    const per = periodo(cfg, ahora);
    await bitacora(`Periodo: ${per.etiqueta || (cfg.ventana === '24h' ? 'últimas 24 horas' : 'hoy')}.`);
    const diario = await sheetDelDia(RED, fechaLocal(ahora), cfg.driveFolderId, m => bitacora(m, 'aviso'), per.etiqueta);
    await estado({ hoja: diario.url });
    await bitacora('Sheet del día listo.');

    // La ventana debe quedar visible: Instagram no carga más publicaciones si está oculta.
    const ventana = await chrome.windows.create({
      url: 'https://www.instagram.com/', focused: true, state: 'normal', width: 1100, height: 900
    });
    ventanaId = ventana.id;
    const tabId = ventana.tabs[0].id;
    await esperarCarga(tabId);

    const corrida = horaLocal(ahora);
    let totalNuevas = 0;
    let limites = 0;      // avisos de límite seguidos
    let limitado = false; // Instagram siguió limitando tras todas las esperas

    for (let i = 0; i < temas.length && !cancelar; i++) {
      const tema = temas[i];
      const fuentes = [
        ...busquedasDeTema(tema).map(q => ({ tipo: 'búsqueda', nombre: q, url: urlBusquedaIG(q) })),
        ...hashtagsDeTema(tema).map(h => ({ tipo: 'hashtag', nombre: '#' + h, url: urlHashtagIG(h) })),
        ...cuentasDeTema(tema).map(c => ({ tipo: 'cuenta', nombre: '@' + c, url: urlCuentaIG(c) }))
      ];
      await bitacora(`[${tema.cliente}] ${tema.tema}: ${fuentes.length} fuentes (${fuentes.map(f => f.nombre).join(', ')}).`);

      // 1) Juntar códigos de todas las fuentes del tema
      const encontrados = new Map(); // codigo -> { codigo, tipo, ts, fuentes:Set }
      const notas = [];
      for (const fuente of fuentes) {
        if (cancelar) break;
        try {
          const { codigos, motivo } = await recolectarFuente(tabId, fuente, per, cfg);
          for (const c of codigos) {
            const e = encontrados.get(c.codigo) || { ...c, fuentes: new Set() };
            e.fuentes.add(fuente.nombre);
            encontrados.set(c.codigo, e);
          }
          await bitacora(`  ${fuente.nombre}: ${codigos.length} del periodo${motivo ? ` (${motivo})` : ''}.`);
          if (motivo && !/sin más|inicio del periodo|tope/.test(motivo)) notas.push(`${fuente.nombre}: ${motivo}`);
        } catch (e) {
          if (e instanceof ErrorSesion) throw e;
          await bitacora(`  ${fuente.nombre}: error ${e.message}`, 'error');
          notas.push(`${fuente.nombre}: error`);
        }
        await dormir(3000 + Math.random() * 3000);
      }

      // 2) Leer, filtrar y guardar por bloques: lo leído queda en el Sheet aunque Instagram limite después.
      const hojaCliente = nombreHoja(tema.cliente);
      await asegurarHoja(diario, hojaCliente, COLUMNAS);
      if (!diario.casillas) diario.casillas = new Set();
      if (!diario.casillas.has(hojaCliente)) {
        await asegurarCasillas(diario.id, hojaCliente, COLUMNAS.indexOf('Subir'));
        diario.casillas.add(hojaCliente);
      }
      const yaEnHoja = await leerColumna(diario.id, hojaCliente, COL_LIGA);
      const nuevas = [...encontrados.values()].filter(e => !yaEnHoja.has(urlPublicacionIG(e.codigo)));
      const porCodigo = new Map(nuevas.map(e => [e.codigo, e]));
      const excluir = tema.excluir.map(normalizar);
      const capturada = horaLocal();
      const fila = (p, v) => [
        horaLocal(new Date(p.ts)), tema.tema, p.cuenta, p.texto, p.liga,
        p.tipo === 'reel' ? 'Reel' : 'Publicación', p.encontradaEn,
        coincidencias(`${p.texto} ${p.cuenta}`, [...tema.palabras, ...hashtagsDeTema(tema)]).join(', ') || '(en imagen o video)',
        p.meGusta, p.comentarios,
        v.relevante === true ? 'Relevante' : v.relevante === false ? 'Descartada' : 'Sin revisar', v.motivo, capturada
      ];
      const t = { leidas: 0, otroIdioma: 0, excluidas: 0, relevantes: 0, descartadas: 0, yaEnSistema: 0, sinAbrir: 0 };

      // 1b) Antes de abrir nada, preguntar al sistema EFINFO con la liga: las que ya están (p. ej. las
      //     que trajo Determ) no se abren, así Instagram recibe muchas menos consultas.
      const previo = nuevas.length
        ? await revisarEnSistema(cfg, nuevas.map(e => urlPublicacionIG(e.codigo)), tema.temasEfinfo, m => bitacora(m, 'aviso'))
        : new Map();
      const yaEsta = e => ['Sí', 'Probable'].includes((previo.get(urlPublicacionIG(e.codigo)) || {}).estado);
      const enSistemaAntes = nuevas.filter(yaEsta);
      const pendientes = nuevas.filter(e => !yaEsta(e));
      if (enSistemaAntes.length) {
        await agregarFilas(diario.id, hojaCliente, enSistemaAntes.map(e => {
          const liga = urlPublicacionIG(e.codigo);
          const r = previo.get(liga);
          return [
            horaLocal(new Date(e.ts || Date.now())), tema.tema, '', '(ya estaba en el sistema; no se abrió)', liga,
            e.tipo === 'reel' ? 'Reel' : 'Publicación', [...e.fuentes].join(', '), '', '', '',
            'Sin revisar', 'No se abrió porque ya estaba en el sistema', capturada, r.estado, r.detalle
          ];
        }));
        t.yaEnSistema += enSistemaAntes.length;
        t.sinAbrir = enSistemaAntes.length;
      }
      if (nuevas.length) {
        await bitacora(`  ${nuevas.length} nuevas en el periodo: ${enSistemaAntes.length} ya estaban en el sistema (no se abren).`);
      }
      if (pendientes.length) {
        await bitacora(`  ${pendientes.length} publicaciones por leer (se guardan cada ${BLOQUE_GUARDADO}).`);
      }
      let k = 0;
      while (k < pendientes.length && !cancelar && !limitado) {
        // 2a) Leer un bloque; si Instagram limita, se reintenta el mismo tramo con pausas crecientes
        const leidas = [];
        let sinRespuesta = false;
        const finBloque = Math.min(k + BLOQUE_GUARDADO, pendientes.length);
        while (k < finBloque && !cancelar) {
          const r = await ejecutar(tabId, leerPublicacionesIG, {
            items: pendientes.slice(k, Math.min(k + LOTE_LECTURA, finBloque)).map(({ codigo, tipo }) => ({ codigo, tipo })),
            pausaMs: PAUSA_LECTURA
          });
          if (!r) { sinRespuesta = true; break; }
          leidas.push(...r.publicaciones);
          k += r.publicaciones.length;
          if (r.estado === 'login') throw new ErrorSesion('Instagram cerró la sesión o pidió verificación. Revisa instagram.com y vuelve a correr.');
          if (r.estado === 'limite') {
            if (limites >= ESPERAS_LIMITE.length) { limitado = true; break; }
            const min = ESPERAS_LIMITE[limites++];
            await bitacora(`  Instagram pidió esperar; pausa de ${min} minutos (${k} de ${pendientes.length} leídas)…`, 'aviso');
            await esperarCancelable(min * 60000);
          } else {
            limites = 0;
          }
        }
        if (!leidas.length) {
          if (sinRespuesta) { await bitacora('  La página de Instagram no respondió; se pasa al siguiente tema.', 'error'); break; }
          continue;
        }

        // 2b) Filtros locales: idioma y palabras excluidas
        t.leidas += leidas.length;
        const publicaciones = [];
        for (const p of leidas) {
          if (!p.ok) continue;
          if (!pareceIdioma(p.texto, cfg.idioma)) { t.otroIdioma++; continue; }
          const tx = normalizar(p.texto);
          if (excluir.some(x => x && tx.includes(x))) { t.excluidas++; continue; }
          const e = porCodigo.get(p.codigo);
          publicaciones.push({
            ...p,
            id: urlPublicacionIG(p.codigo),
            liga: urlPublicacionIG(p.codigo),
            ts: e.ts || Date.now(),
            encontradaEn: [...e.fuentes].join(', ')
          });
        }

        // 2c) IA, revisión en el sistema y escritura de este bloque
        const veredictos = await filtrarRelevancia(cfg, tema, publicaciones, m => bitacora(m, 'aviso'));
        const relevantes = [];
        const descartadas = [];
        for (const p of publicaciones) {
          const v = veredictos.get(p.id) || { relevante: null, motivo: '' };
          (v.relevante === false ? descartadas : relevantes).push(fila(p, v));
        }
        // Se reutiliza la revisión previa; solo se vuelve a preguntar por las que no quedaron revisadas.
        const repetir = relevantes.map(f => f[4]).filter(u => !['No', 'No confirmado'].includes((previo.get(u) || {}).estado));
        const segunda = await revisarEnSistema(cfg, repetir, tema.temasEfinfo, m => bitacora(m, 'aviso'));
        const enSistema = new Map([...previo, ...segunda]);
        for (const f of relevantes) {
          const r = enSistema.get(f[4]) || { estado: 'Sin revisar', detalle: '' };
          if (r.estado === 'Sí' || r.estado === 'Probable') t.yaEnSistema++;
          f.push(r.estado, r.detalle);
        }
        // Ficha propuesta por la IA para las que no están en el sistema (la persona la revisa y marca "Subir")
        const faltantes = relevantes.filter(f => !['Sí', 'Probable'].includes(f[13]));
        const porLiga = new Map(publicaciones.map(p => [p.liga, p]));
        const fichas = await redactarNotas(cfg, tema, faltantes.map(f => ({ ...porLiga.get(f[4]), id: f[4] })),
          m => bitacora(m, 'aviso'));
        for (const f of faltantes) {
          const x = fichas.get(f[4]) || { encabezado: '', abstract: '', calificacion: '' };
          f.push(...COLUMNAS_PERFIL.map(() => ''), false, x.encabezado, x.abstract, x.calificacion, '', '');
        }
        await agregarFilas(diario.id, hojaCliente, relevantes);
        if (descartadas.length) {
          await asegurarHoja(diario, HOJA_DESCARTADAS, COLUMNAS_DESCARTADAS);
          const yaDesc = await leerColumna(diario.id, HOJA_DESCARTADAS, COL_LIGA_DESCARTADAS);
          await agregarFilas(diario.id, HOJA_DESCARTADAS,
            descartadas.filter(f => !yaDesc.has(f[4])).map(f => [tema.cliente, ...f]));
        }
        t.relevantes += relevantes.length;
        t.descartadas += descartadas.length;
        totalNuevas += relevantes.length;
        await bitacora(`  Guardadas ${k} de ${pendientes.length}: ${t.relevantes} relevantes hasta ahora.`);
      }
      const faltan = pendientes.length - k;
      if (faltan > 0 && limitado) {
        notas.push(`Instagram limitó la lectura: faltan ${faltan}`);
        await bitacora(`  Instagram sigue limitando: quedan ${faltan} sin leer. Vuelve a correr en 1 a 2 horas; ` +
          'solo leerá las que faltan.', 'aviso');
      }

      await agregarFilas(diario.id, HOJA_RESUMEN, [[
        corrida, tema.cliente, tema.tema, encontrados.size, t.relevantes, t.descartadas,
        t.relevantes, notas.join('; '), t.yaEnSistema
      ]]);
      await bitacora(`  ${encontrados.size} del periodo, ${t.leidas} leídas, ${t.otroIdioma} en otro idioma, ` +
        `${t.excluidas} con palabras excluidas. ${t.relevantes} relevantes nuevas (${t.yaEnSistema - t.sinAbrir} ya en el sistema, ` +
        `${t.relevantes - (t.yaEnSistema - t.sinAbrir)} por revisar), ${t.descartadas} descartadas` +
        (t.sinAbrir ? `; ${t.sinAbrir} ya estaban en el sistema y no se abrieron.` : '.'));
      if (limitado) {
        await bitacora('Se detuvo la corrida porque Instagram limitó la lectura. Lo leído ya está en el Sheet.', 'aviso');
        break;
      }
      await estado({ avance: { hechos: i + 1, total: temas.length } });
      if (i < temas.length - 1) await dormir(5000 + Math.random() * 5000);
    }

    await bitacora(cancelar
      ? `Detenido. ${totalNuevas} menciones nuevas guardadas.`
      : `Listo. ${totalNuevas} menciones nuevas guardadas.`, 'ok');
  } catch (e) {
    await bitacora(e.message, 'error');
  } finally {
    clearInterval(despierto);
    if (ventanaId !== null) chrome.windows.remove(ventanaId).catch(() => {});
    corriendo = false;
    await estado({ corriendo: false, fin: Date.now() });
  }
}

const URL_INICIO = 'https://www.instagram.com/';
const PAUSA_PERFIL = 2500;

async function visitarPerfil(tabId, cuenta) {
  const [{ result: p } = {}] = await chrome.scripting.executeScript({ target: { tabId }, func: leerPerfilIG, args: [cuenta] });
  return p || { error: 'la página no respondió' };
}

// Espera larga que se corta en cuanto el usuario presiona Detener.
async function esperarCancelable(ms) {
  const fin = Date.now() + ms;
  while (Date.now() < fin && !cancelar) await dormir(Math.min(1000, fin - Date.now()));
}

// ---------- Subir marcadas (botón aparte) ----------

async function correrSubida(sheetUrl) {
  corriendo = true;
  cancelar = false;
  const { runState: previo = {} } = await chrome.storage.local.get('runState');
  await chrome.storage.local.set({
    runState: { corriendo: true, inicio: Date.now(), log: [], hoja: previo.hoja || null, avance: { hechos: 0, total: 0 } }
  });
  const despierto = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  try {
    const cfg = await getConfig();
    const sheetId = parseSheetId(sheetUrl || previo.hoja || '');
    if (!sheetId) throw new Error('No hay Sheet: corre primero una búsqueda o pega la liga del Sheet.');
    await estado({ hoja: `https://docs.google.com/spreadsheets/d/${sheetId}/edit` });
    await bitacora('Subiendo al sistema las publicaciones marcadas…');
    const temas = await leerTemas(cfg.masterSheetId);
    const r = await subirMarcadas({
      cfg, red: RED, sheetId, temas, bitacora,
      avance: (hechos, total) => estado({ avance: { hechos, total } }),
      cancelado: () => cancelar
    });
    await bitacora(`${cancelar ? 'Detenido' : 'Listo'}. ${r.subidas} notas subidas, ${r.errores} con error ` +
      '(el motivo quedó en "Estado de subida").', r.errores ? 'aviso' : 'ok');
  } catch (e) {
    await bitacora(e instanceof ErrorSesionEfinfo ? `Sistema EFINFO: ${e.message}` : e.message, 'error');
  } finally {
    clearInterval(despierto);
    corriendo = false;
    await estado({ corriendo: false, fin: Date.now() });
  }
}

// ---------- Revisar perfiles (botón aparte) ----------

async function correrPerfiles(sheetUrl) {
  corriendo = true;
  cancelar = false;
  const { runState: previo = {} } = await chrome.storage.local.get('runState');
  await chrome.storage.local.set({
    runState: { corriendo: true, inicio: Date.now(), log: [], hoja: previo.hoja || null, avance: { hechos: 0, total: 0 } }
  });
  const despierto = setInterval(() => chrome.runtime.getPlatformInfo(), 20000);
  let ventanaId = null;
  try {
    const cfg = await getConfig();
    const sheetId = parseSheetId(sheetUrl || previo.hoja || '');
    if (!sheetId) throw new Error('No hay Sheet que revisar: corre primero una búsqueda o pega la liga del Sheet.');
    await estado({ hoja: `https://docs.google.com/spreadsheets/d/${sheetId}/edit` });
    await bitacora('Revisando perfiles de las menciones que no están en el sistema…');
    const ventana = await chrome.windows.create({ url: URL_INICIO, focused: true, state: 'normal', width: 1100, height: 900 });
    ventanaId = ventana.id;
    const tabId = ventana.tabs[0].id;
    await esperarCarga(tabId);
    const r = await revisarPerfilesSheet({
      cfg, red: RED, sheetId,
      visitar: cuenta => visitarPerfil(tabId, cuenta),
      pausaMs: PAUSA_PERFIL,
      bitacora,
      avance: (hechos, total) => estado({ avance: { hechos, total } }),
      cancelado: () => cancelar
    });
    await bitacora(`${cancelar ? 'Detenido' : 'Listo'}. ${r.revisadas} menciones revisadas; ${r.candidatas} candidatas a subir ` +
      '(de México y con más de 1,000 seguidores), marcadas en amarillo.', 'ok');
  } catch (e) {
    await bitacora(e.message, 'error');
  } finally {
    clearInterval(despierto);
    if (ventanaId !== null) chrome.windows.remove(ventanaId).catch(() => {});
    corriendo = false;
    await estado({ corriendo: false, fin: Date.now() });
  }
}

chrome.runtime.onStartup.addListener(() => estado({ corriendo: false }));
chrome.runtime.onInstalled.addListener(() => estado({ corriendo: false }));
