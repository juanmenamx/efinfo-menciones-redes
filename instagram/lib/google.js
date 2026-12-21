// Acceso a Google Sheets / Drive con la cuenta de Google del navegador
// (chrome.identity). Requiere el client_id de OAuth en manifest.json.

import { normalizar, separarLista, nombreHoja } from './text.js';

const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE = 'https://www.googleapis.com/drive/v3/files';

async function obtenerToken(interactivo = true) {
  const r = await chrome.identity.getAuthToken({ interactive: interactivo });
  return typeof r === 'string' ? r : r.token;
}

async function gfetch(url, opciones = {}, reintento = true) {
  const token = await obtenerToken(true);
  const res = await fetch(url, {
    ...opciones,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(opciones.headers || {})
    }
  });
  if (res.status === 401 && reintento) {
    await chrome.identity.removeCachedAuthToken({ token });
    return gfetch(url, opciones, false);
  }
  if (!res.ok) {
    const cuerpo = await res.text();
    const err = new Error(`Google respondió ${res.status}: ${cuerpo.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

export const rango = (hoja, celdas) => `'${hoja.replace(/'/g, "''")}'!${celdas}`;

export async function titulosDeHojas(id) {
  const r = await gfetch(`${SHEETS}/${id}?fields=properties.title,sheets.properties.title`);
  return { titulo: r.properties.title, hojas: r.sheets.map(s => s.properties.title) };
}

// ---------- Sheet maestro de temas ----------

export const ENCABEZADOS_TEMAS = [
  'Cliente', 'Tema', 'Palabras clave', 'Excluir', 'Contexto para la IA', 'Activo', 'Hashtags', 'Cuentas a vigilar',
  'IDs de tema EFINFO'
];

export async function leerTemas(id) {
  const { hojas } = await titulosDeHojas(id);
  const hoja = hojas.find(h => normalizar(h) === 'temas') || hojas[0];
  const r = await gfetch(`${SHEETS}/${id}/values/${encodeURIComponent(rango(hoja, 'A1:Z5000'))}`);
  const filas = r.values || [];
  if (filas.length < 2) return [];

  const enc = filas[0].map(normalizar);
  const col = nombre => enc.findIndex(e => e.startsWith(nombre));
  const iCliente = col('cliente');
  const iTema = col('tema');
  const iPalabras = col('palabras');
  const iExcluir = col('excluir');
  const iContexto = col('contexto');
  const iActivo = col('activo');
  const iHashtags = col('hashtags');
  const iCuentas = col('cuentas');
  const iTemasEfinfo = enc.findIndex(e => e.includes('id') && e.includes('tema'));
  if (iCliente < 0 || iPalabras < 0) {
    throw new Error(`La hoja "${hoja}" debe tener columnas "Cliente" y "Palabras clave".`);
  }

  const celda = (fila, i) => (i >= 0 ? (fila[i] || '').toString().trim() : '');
  const temas = [];
  filas.slice(1).forEach((fila, n) => {
    const cliente = celda(fila, iCliente);
    const palabras = separarLista(celda(fila, iPalabras));
    if (!cliente || !palabras.length) return;
    const activo = normalizar(celda(fila, iActivo));
    if (['no', 'n', 'false', '0', 'inactivo'].includes(activo)) return;
    temas.push({
      fila: n + 2,
      cliente,
      tema: celda(fila, iTema) || palabras[0],
      palabras,
      excluir: separarLista(celda(fila, iExcluir)),
      contexto: celda(fila, iContexto),
      hashtags: separarLista(celda(fila, iHashtags)).map(h => h.replace(/^#/, '')),
      cuentas: separarLista(celda(fila, iCuentas)).map(c => c.replace(/^@/, '')),
      temasEfinfo: separarLista(celda(fila, iTemasEfinfo)).map(Number).filter(n => Number.isInteger(n) && n > 0)
    });
  });
  return temas;
}

export async function crearPlantillaTemas() {
  const nuevo = await gfetch(SHEETS, {
    method: 'POST',
    body: JSON.stringify({
      properties: { title: 'EFINFO - Temas de clientes para menciones en redes', locale: 'es_MX' },
      sheets: [{ properties: { title: 'Temas', gridProperties: { frozenRowCount: 1 } } }]
    })
  });
  const valores = [
    ENCABEZADOS_TEMAS,
    ['CHANGAN', 'Lanzamientos Changan', 'Changan, Deepal, Avatr', 'Chang An Road',
      'Lanzamientos, presentaciones y preventas de nuevos modelos de la marca de autos Changan en México', 'sí',
      'changan, changanmexico, deepal', ''],
    ['CLIENTE EJEMPLO', 'Marca principal', 'Marca X, @marcax, #MarcaX', '', 'Menciones de la marca X (empresa de ...)', 'no', 'marcax', 'marcax_oficial']
  ];
  await escribir(nuevo.spreadsheetId, rango('Temas', 'A1'), valores);
  await formatoEncabezado(nuevo.spreadsheetId, nuevo.sheets[0].properties.sheetId);
  return { id: nuevo.spreadsheetId, url: nuevo.spreadsheetUrl };
}

// ---------- Sheet diario de resultados ----------

// Columnas que llena el botón "Revisar perfiles" (al final de la hoja de cada cliente).
export const COLUMNAS_PERFIL = ['Seguidores', 'Más de 1,000', 'Ubicación del perfil', '¿México?', 'Motivo país', 'Candidata a subir'];

// Columnas para subir al sistema: la IA propone encabezado, síntesis y calificación; una persona
// las revisa y marca "Subir". El botón "Subir marcadas" llena el estado y el id de la nota.
export const COLUMNAS_SUBIDA = ['Subir', 'Encabezado', 'Síntesis', 'Calificación', 'Estado de subida', 'ID nota'];

export const COLUMNAS = [
  'Fecha publicación', 'Tema', 'Cuenta', 'Texto', 'Liga', 'Tipo', 'Encontrada en', 'Palabras encontradas',
  'Me gusta', 'Comentarios', 'Revisión IA', 'Motivo IA', 'Capturada',
  'En el sistema', 'Detalle en el sistema',
  ...COLUMNAS_PERFIL,
  ...COLUMNAS_SUBIDA
];
export const COL_LIGA = 'E';
export const HOJA_DESCARTADAS = 'Descartadas por IA';
export const COLUMNAS_DESCARTADAS = ['Cliente', ...COLUMNAS];
export const COL_LIGA_DESCARTADAS = 'F';
export const HOJA_RESUMEN = 'Resumen';
export const COLUMNAS_RESUMEN = [
  'Corrida', 'Cliente', 'Tema', 'Encontradas', 'Relevantes', 'Descartadas', 'Nuevas en el Sheet', 'Observaciones',
  'Ya en el sistema'
];

// Un Sheet por red y por día. Si ya existe el de hoy, se reutiliza.
export async function sheetDelDia(red, fecha, carpetaId, avisar = () => {}, etiqueta = '') {
  const clave = `diario_${red}_${fecha}${etiqueta ? `_${etiqueta}` : ''}`;
  const guardado = (await chrome.storage.local.get(clave))[clave];
  if (guardado) {
    try {
      const { hojas } = await titulosDeHojas(guardado.id);
      await escribir(guardado.id, rango(HOJA_RESUMEN, 'A1'), [COLUMNAS_RESUMEN]);
      return { ...guardado, hojas: new Set(hojas) };
    } catch (e) {
      if (e.status !== 404 && e.status !== 403) throw e;
    }
  }
  const nuevo = await gfetch(SHEETS, {
    method: 'POST',
    body: JSON.stringify({
      properties: { title: `Menciones ${red} - ${fecha}${etiqueta ? ` (${etiqueta})` : ''}`, locale: 'es_MX' },
      sheets: [{ properties: { title: HOJA_RESUMEN, gridProperties: { frozenRowCount: 1 } } }]
    })
  });
  const info = { id: nuevo.spreadsheetId, url: nuevo.spreadsheetUrl };
  await escribir(info.id, rango(HOJA_RESUMEN, 'A1'), [COLUMNAS_RESUMEN]);
  await formatoEncabezado(info.id, nuevo.sheets[0].properties.sheetId);
  if (carpetaId) {
    try {
      await gfetch(`${DRIVE}/${info.id}?addParents=${carpetaId}&removeParents=root&supportsAllDrives=true`, {
        method: 'PATCH',
        body: '{}'
      });
    } catch (e) {
      avisar(`No se pudo mover el Sheet a la carpeta de Drive (${e.message.slice(0, 120)}). Quedó en "Mi unidad".`);
    }
  }
  await chrome.storage.local.set({ [clave]: info });
  return { ...info, hojas: new Set([HOJA_RESUMEN]) };
}

export async function asegurarHoja(diario, titulo, encabezados) {
  await asegurarHojaBase(diario, titulo, encabezados);
  // En las hojas de cliente, la fila se pinta de verde si ya está en el sistema EFINFO.
  if (encabezados === COLUMNAS) {
    if (!diario.colorListo) diario.colorListo = new Set();
    if (!diario.colorListo.has(titulo)) {
      await asegurarColorSistema(diario.id, titulo, encabezados);
      diario.colorListo.add(titulo);
    }
  }
}

export const letraColumna = i => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};

// Formato condicional: fila verde cuando "En el sistema" es Sí o Probable; las demás quedan en blanco.
// Se agrega una sola vez por hoja (si ya existe la regla, no se repite).
async function asegurarColorSistema(id, titulo, encabezados) {
  const col = encabezados.indexOf('En el sistema');
  if (col < 0) return;
  const meta = await gfetch(`${SHEETS}/${id}?fields=` + encodeURIComponent(
    'sheets(properties(sheetId,title),conditionalFormats(booleanRule(condition(values))))'));
  const hoja = (meta.sheets || []).find(s => s.properties.title === titulo);
  if (!hoja) return;
  const yaTiene = (hoja.conditionalFormats || []).some(r =>
    JSON.stringify(r).includes('Probable'));
  if (yaTiene) return;
  const letra = letraColumna(col);
  await gfetch(`${SHEETS}/${id}:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({
      requests: [{
        addConditionalFormatRule: {
          index: 0,
          rule: {
            ranges: [{ sheetId: hoja.properties.sheetId, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: encabezados.length }],
            booleanRule: {
              condition: {
                type: 'CUSTOM_FORMULA',
                values: [{ userEnteredValue: `=OR($${letra}2="Sí",$${letra}2="Probable")` }]
              },
              format: { backgroundColor: { red: 0.788, green: 0.918, blue: 0.773 } }
            }
          }
        }
      }]
    })
  });
}

async function asegurarHojaBase(diario, titulo, encabezados) {
  if (diario.hojas.has(titulo)) {
    // Hojas creadas con una versión anterior: poner al día el encabezado (las columnas nuevas van al final).
    if (!diario.encabezadoAlDia) diario.encabezadoAlDia = new Set();
    if (!diario.encabezadoAlDia.has(titulo)) {
      await escribir(diario.id, rango(titulo, 'A1'), [encabezados]);
      diario.encabezadoAlDia.add(titulo);
    }
    return;
  }
  const r = await gfetch(`${SHEETS}/${diario.id}:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({
      requests: [{ addSheet: { properties: { title: titulo, gridProperties: { frozenRowCount: 1 } } } }]
    })
  });
  const sheetId = r.replies[0].addSheet.properties.sheetId;
  await escribir(diario.id, rango(titulo, 'A1'), [encabezados]);
  await formatoEncabezado(diario.id, sheetId);
  diario.hojas.add(titulo);
}

// Todas las filas de una hoja (valores formateados; con crudo, casillas como true/false y números como número).
export async function leerHoja(id, hoja, { crudo = false } = {}) {
  const r = await gfetch(`${SHEETS}/${id}/values/${encodeURIComponent(rango(hoja, 'A1:ZZ'))}` +
    (crudo ? '?valueRenderOption=UNFORMATTED_VALUE' : ''));
  return r.values || [];
}

// Escribe varios rangos de una vez: [{ range: "'Hoja'!A2", values: [[...]] }]
export async function escribirCeldas(id, datos) {
  if (!datos.length) return;
  await gfetch(`${SHEETS}/${id}/values:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({ valueInputOption: 'RAW', data: datos })
  });
}

// Fila en amarillo cuando "Candidata a subir" = Sí (no está en el sistema, es de México y tiene +1,000 seguidores).
// La fórmula lleva la marca "candidata" para reconocerla y no repetirla.
export async function asegurarColorCandidata(id, titulo, colCandidata, totalColumnas) {
  const meta = await gfetch(`${SHEETS}/${id}?fields=` + encodeURIComponent(
    'sheets(properties(sheetId,title),conditionalFormats(booleanRule(condition(values))))'));
  const hoja = (meta.sheets || []).find(s => s.properties.title === titulo);
  if (!hoja || JSON.stringify(hoja.conditionalFormats || []).includes('candidata')) return;
  const letra = letraColumna(colCandidata);
  await gfetch(`${SHEETS}/${id}:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({
      requests: [{
        addConditionalFormatRule: {
          index: 0,
          rule: {
            ranges: [{ sheetId: hoja.properties.sheetId, startRowIndex: 1, startColumnIndex: 0, endColumnIndex: totalColumnas }],
            booleanRule: {
              condition: { type: 'CUSTOM_FORMULA', values: [{ userEnteredValue: `=AND($${letra}2="Sí","candidata"<>"")` }] },
              format: { backgroundColor: { red: 1, green: 0.949, blue: 0.8 } }
            }
          }
        }
      }]
    })
  });
}

// Casillas de verificación en la columna "Subir" (una sola vez por hoja).
export async function asegurarCasillas(id, titulo, col) {
  const meta = await gfetch(`${SHEETS}/${id}?fields=` + encodeURIComponent('sheets(properties(sheetId,title))'));
  const hoja = (meta.sheets || []).find(s => s.properties.title === titulo);
  if (!hoja) return;
  await gfetch(`${SHEETS}/${id}:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({
      requests: [{
        setDataValidation: {
          range: { sheetId: hoja.properties.sheetId, startRowIndex: 1, endRowIndex: 5000, startColumnIndex: col, endColumnIndex: col + 1 },
          rule: { condition: { type: 'BOOLEAN' }, showCustomUi: true }
        }
      }]
    })
  });
}

export async function leerColumna(id, hoja, letra) {
  const r = await gfetch(`${SHEETS}/${id}/values/${encodeURIComponent(rango(hoja, `${letra}:${letra}`))}`);
  return new Set((r.values || []).map(f => f[0]).filter(Boolean));
}

export async function agregarFilas(id, hoja, filas) {
  if (!filas.length) return;
  const url = `${SHEETS}/${id}/values/${encodeURIComponent(rango(hoja, 'A1'))}:append` +
    '?valueInputOption=RAW&insertDataOption=INSERT_ROWS';
  await gfetch(url, { method: 'POST', body: JSON.stringify({ values: filas }) });
}

async function escribir(id, celdas, valores) {
  await gfetch(`${SHEETS}/${id}/values/${encodeURIComponent(celdas)}?valueInputOption=RAW`, {
    method: 'PUT',
    body: JSON.stringify({ values: valores })
  });
}

async function formatoEncabezado(id, sheetId) {
  await gfetch(`${SHEETS}/${id}:batchUpdate`, {
    method: 'POST',
    body: JSON.stringify({
      requests: [{
        repeatCell: {
          range: { sheetId, startRowIndex: 0, endRowIndex: 1 },
          cell: {
            userEnteredFormat: {
              textFormat: { bold: true, foregroundColor: { red: 1, green: 1, blue: 1 } },
              backgroundColor: { red: 0.11, green: 0.27, blue: 0.53 }
            }
          },
          fields: 'userEnteredFormat(textFormat,backgroundColor)'
        }
      }]
    })
  });
}

export { nombreHoja };
