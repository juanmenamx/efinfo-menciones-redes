import { getConfig, saveConfig } from './lib/config.js';
import { periodo, fechaLocal, horaLocal, urlBusquedaX, coincidencias, nombreHoja } from './lib/text.js';
import {
  leerTemas, crearPlantillaTemas, sheetDelDia, asegurarHoja, leerColumna, agregarFilas,
  COLUMNAS, COL_LIGA, HOJA_DESCARTADAS, COLUMNAS_DESCARTADAS, COL_LIGA_DESCARTADAS,
  HOJA_RESUMEN
} from './lib/google.js';
import { filtrarRelevancia, probarIA } from './lib/ai.js';
import { revisarEnSistema } from './lib/efinfo.js';
import { extraerTramoX } from './lib/x-scraper.js';

const RED = 'X';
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
    detener: async () => { cancelar = true; return { ok: true }; },
    probarTemas: async () => {
      const cfg = await getConfig();
      if (!cfg.masterSheetId) throw new Error('Primero indica el Sheet de temas.');
      const temas = await leerTemas(cfg.masterSheetId);
      return { ok: true, temas };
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

// ---------- búsqueda de un tema en X ----------

async function buscarTemaEnX(tabId, tema, per, cfg) {
  const tab = await chrome.tabs.get(tabId);
  const { desde, hasta } = per;
  await chrome.tabs.update(tabId, { url: urlBusquedaX(tema, desde, cfg.idioma, hasta) });
  await dormir(800);
  await esperarCarga(tabId);
  await dormir(2000);

  const encontradas = new Map();
  let primero = true;
  let motivo = '';
  let ocultas = 0;
  for (let tramo = 0; tramo < 60 && !cancelar; tramo++) {
    const [{ result: r } = {}] = await chrome.scripting.executeScript({
      target: { tabId },
      func: extraerTramoX,
      args: [{ desdeMs: desde.getTime(), hastaMs: hasta ? hasta.getTime() : null, maxPublicaciones: cfg.maxPorTema, maxMs: 20000, primero, idioma: cfg.idioma }]
    });
    primero = false;
    if (!r) { motivo = 'la página no respondió'; break; }
    if (r.estado === 'login') {
      throw new Error('No hay sesión de X en este Chrome. Inicia sesión en x.com y vuelve a correr la búsqueda.');
    }
    r.publicaciones.forEach(p => encontradas.set(p.id, p));
    if (r.estado === 'oculta') {
      ocultas++;
      if (ocultas === 1) await bitacora('  La ventana de búsqueda quedó oculta; la traigo al frente. No la minimices ni la tapes.', 'aviso');
      await chrome.windows.update(tab.windowId, { focused: true, state: 'normal' }).catch(() => {});
      await dormir(1500);
      if (ocultas >= 10) { motivo = 'la ventana de búsqueda estuvo oculta'; break; }
      continue;
    }
    if (r.estado === 'limite') { motivo = 'X limitó las búsquedas (espera unos minutos)'; break; }
    if (r.terminado) { motivo = r.motivo || ''; break; }
  }
  return { publicaciones: [...encontradas.values()], motivo };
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
    if (['7d', '30d', 'rango'].includes(cfg.ventana) && cfg.maxPorTema <= 100) {
      await bitacora(`Tope de ${cfg.maxPorTema} publicaciones por tema: para periodos largos conviene subirlo en Opciones.`, 'aviso');
    }
    const diario = await sheetDelDia(RED, fechaLocal(ahora), cfg.driveFolderId, m => bitacora(m, 'aviso'), per.etiqueta);
    await estado({ hoja: diario.url });
    await bitacora('Sheet del día listo.');

    // La ventana debe quedar visible: X no carga más resultados si está minimizada o tapada.
    const ventana = await chrome.windows.create({ url: 'https://x.com/home', focused: true, state: 'normal', width: 1100, height: 900 });
    ventanaId = ventana.id;
    const tabId = ventana.tabs[0].id;
    await esperarCarga(tabId);

    const corrida = horaLocal(ahora);
    let totalNuevas = 0;

    for (let i = 0; i < temas.length && !cancelar; i++) {
      const tema = temas[i];
      await bitacora(`[${tema.cliente}] ${tema.tema}: buscando…`);

      let publicaciones = [];
      let motivo = '';
      try {
        ({ publicaciones, motivo } = await buscarTemaEnX(tabId, tema, per, cfg));
      } catch (e) {
        if (/sesión de X/.test(e.message)) throw e;
        motivo = `error: ${e.message}`;
        await bitacora(`  ${motivo}`, 'error');
      }
      await bitacora(`  ${publicaciones.length} publicaciones en el periodo${motivo ? ` (${motivo})` : ''}.`);

      const veredictos = await filtrarRelevancia(cfg, tema, publicaciones, m => bitacora(m, 'aviso'));
      const capturada = horaLocal();
      const fila = (p, v) => [
        horaLocal(new Date(p.ts)), tema.tema, p.cuenta, p.nombre, p.texto, p.liga,
        coincidencias(`${p.texto} ${p.cuenta} ${p.nombre}`, tema.palabras).join(', ') || '(en enlace o imagen)',
        p.respuestas, p.reposts, p.meGusta, p.vistas,
        v.relevante === true ? 'Relevante' : 'Sin revisar', v.motivo, capturada
      ];

      const relevantes = [];
      const descartadas = [];
      for (const p of publicaciones) {
        const v = veredictos.get(p.id) || { relevante: null, motivo: '' };
        (v.relevante === false ? descartadas : relevantes).push(fila(p, v));
      }
      // las descartadas se marcan como tales
      descartadas.forEach(f => { f[11] = 'Descartada'; });

      const hojaCliente = nombreHoja(tema.cliente);
      await asegurarHoja(diario, hojaCliente, COLUMNAS);
      const yaEnHoja = await leerColumna(diario.id, hojaCliente, COL_LIGA);
      const nuevas = relevantes.filter(f => !yaEnHoja.has(f[5]));
      // Revisar en el sistema EFINFO cuáles ya están como nota o en caché
      const enSistema = await revisarEnSistema(cfg, nuevas.map(f => f[5]), tema.temasEfinfo, m => bitacora(m, 'aviso'));
      let yaEnSistema = 0;
      for (const f of nuevas) {
        const r = enSistema.get(f[5]) || { estado: 'Sin revisar', detalle: '' };
        if (r.estado === 'Sí' || r.estado === 'Probable') yaEnSistema++;
        f.push(r.estado, r.detalle);
      }
      await agregarFilas(diario.id, hojaCliente, nuevas);
      totalNuevas += nuevas.length;

      if (descartadas.length) {
        await asegurarHoja(diario, HOJA_DESCARTADAS, COLUMNAS_DESCARTADAS);
        const yaDesc = await leerColumna(diario.id, HOJA_DESCARTADAS, COL_LIGA_DESCARTADAS);
        await agregarFilas(diario.id, HOJA_DESCARTADAS,
          descartadas.filter(f => !yaDesc.has(f[5])).map(f => [tema.cliente, ...f]));
      }

      await agregarFilas(diario.id, HOJA_RESUMEN, [[
        corrida, tema.cliente, tema.tema, publicaciones.length, relevantes.length, descartadas.length,
        nuevas.length, motivo, yaEnSistema
      ]]);
      await bitacora(`  ${relevantes.length} relevantes, ${descartadas.length} descartadas, ${nuevas.length} nuevas en el Sheet ` +
        `(${yaEnSistema} ya en el sistema, ${nuevas.length - yaEnSistema} por revisar).`);
      await estado({ avance: { hechos: i + 1, total: temas.length } });

      if (motivo.startsWith('X limitó')) {
        await bitacora('Pausa de 2 minutos por límite de X…', 'aviso');
        await dormir(120000);
      } else if (i < temas.length - 1) {
        await dormir(3000 + Math.random() * 4000);
      }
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

// Si el navegador se reinicia a media corrida, no dejar el estado "corriendo".
chrome.runtime.onStartup.addListener(() => estado({ corriendo: false }));
