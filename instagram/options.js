import { getConfig, saveConfig, parseSheetId, parseFolderId, MODELOS_SUGERIDOS } from './lib/config.js';
import { sesionEfinfo, iniciarSesionEfinfo, cerrarSesionEfinfo } from './lib/efinfo-notas.js';

const $ = id => document.getElementById(id);

function placeholderModelo() {
  const p = $('proveedor').value;
  $('modelo').placeholder = MODELOS_SUGERIDOS[p] ? `Sugerido: ${MODELOS_SUGERIDOS[p]}` : '—';
  $('modelo').disabled = $('clave').disabled = p === 'none';
}

async function cargar() {
  const c = await getConfig();
  $('sheet').value = c.masterSheetId ? `https://docs.google.com/spreadsheets/d/${c.masterSheetId}/edit` : '';
  $('carpeta').value = c.driveFolderId;
  $('ventana').value = c.ventana;
  $('rangoDesde').value = c.rangoDesde;
  $('rangoHasta').value = c.rangoHasta;
  verRango();
  $('idioma').value = c.idioma;
  $('max').value = c.maxPorTema;
  $('proveedor').value = c.aiProvider;
  $('modelo').value = c.aiModel;
  $('clave').value = c.aiKey;
  $('efinfoKey').value = c.efinfoApiKey;
  $('efinfoUrl').value = c.efinfoApiUrl;
  $('genPub').value = c.idGeneroPublicacion || '';
  $('genReel').value = c.idGeneroReel || '';
  placeholderModelo();
}

async function guardar() {
  await saveConfig({
    masterSheetId: parseSheetId($('sheet').value),
    driveFolderId: parseFolderId($('carpeta').value),
    ventana: $('ventana').value,
    rangoDesde: $('rangoDesde').value,
    rangoHasta: $('rangoHasta').value,
    idioma: $('idioma').value,
    maxPorTema: Math.max(10, Math.min(1000, parseInt($('max').value, 10) || 100)),
    aiProvider: $('proveedor').value,
    aiModel: $('modelo').value.trim(),
    aiKey: $('clave').value.trim(),
    efinfoApiKey: $('efinfoKey').value.trim(),
    idGeneroPublicacion: $('genPub').value.trim(),
    idGeneroReel: $('genReel').value.trim(),
    efinfoApiUrl: $('efinfoUrl').value.trim() || 'https://pmedia.efinf.com/apisc/rs/Notas/checkDuplicates'
  });
  $('msgGuardar').textContent = 'Guardado ✓';
  setTimeout(() => { $('msgGuardar').textContent = ''; }, 2500);
}

function mostrar(id, texto, clase = '') {
  $(id).className = `msg ${clase}`;
  $(id).textContent = texto;
}

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function verRango() {
  $('rango').style.display = $('ventana').value === 'rango' ? 'flex' : 'none';
}
$('ventana').onchange = verRango;
$('proveedor').onchange = placeholderModelo;
$('guardar').onclick = guardar;

$('probarTemas').onclick = async () => {
  await guardar();
  mostrar('msgTemas', 'Leyendo…');
  const r = await chrome.runtime.sendMessage({ tipo: 'probarTemas' });
  if (!r.ok) return mostrar('msgTemas', r.error, 'error');
  const clientes = new Set(r.temas.map(t => t.cliente)).size;
  $('msgTemas').className = 'msg ok';
  $('msgTemas').innerHTML = `${r.temas.length} temas activos de ${clientes} clientes.` +
    '<table><tr><th>Cliente</th><th>Tema</th><th>Palabras</th><th>Excluir</th></tr>' +
    r.temas.slice(0, 50).map(t =>
      `<tr><td>${esc(t.cliente)}</td><td>${esc(t.tema)}</td><td>${esc(t.palabras.join(', '))}</td>` +
      `<td>${esc(t.excluir.join(', '))}</td></tr>`).join('') +
    '</table>' + (r.temas.length > 50 ? '<small>(mostrando 50)</small>' : '');
};

$('plantilla').onclick = async () => {
  mostrar('msgTemas', 'Creando Sheet…');
  const r = await chrome.runtime.sendMessage({ tipo: 'crearPlantilla' });
  if (!r.ok) return mostrar('msgTemas', r.error, 'error');
  await cargar();
  $('msgTemas').className = 'msg ok';
  $('msgTemas').innerHTML = `Sheet creado y configurado: <a href="${esc(r.url)}" target="_blank">abrir</a>. ` +
    'Llena una fila por tema de cada cliente.';
};

$('probarIA').onclick = async () => {
  await guardar();
  mostrar('msgIA', 'Consultando a la IA…');
  const r = await chrome.runtime.sendMessage({ tipo: 'probarIA' });
  if (!r.ok) return mostrar('msgIA', r.error, 'error');
  mostrar('msgIA', r.resultado.map(x =>
    `${x.relevante === true ? '✔ Relevante' : x.relevante === false ? '✘ Descartada' : '? Sin revisar'} — "${x.texto}"\n   ${x.motivo}`).join('\n'), 'ok');
};

cargar();

// ---------- Sesión del sistema EFINFO ----------
async function pintarSesion() {
  const s = await sesionEfinfo();
  $('sesionEstado').className = 'msg ' + (s ? 'ok' : '');
  $('sesionEstado').textContent = s
    ? `Sesión iniciada como ${s.usuario}; vence el ${new Date(s.vence).toLocaleString('es-MX')}.`
    : 'Sin sesión del sistema.';
}
$('efLogin').onclick = async () => {
  $('sesionEstado').className = 'msg';
  $('sesionEstado').textContent = 'Iniciando sesión…';
  try {
    // Usa la clave del sistema escrita en el formulario aunque todavía no se haya guardado
    const cfg = { ...(await getConfig()), efinfoApiKey: $('efinfoKey').value.trim(), efinfoApiUrl: $('efinfoUrl').value.trim() };
    await iniciarSesionEfinfo(cfg, $('efUsuario').value.trim(), $('efContrasena').value);
    $('efContrasena').value = '';
    await pintarSesion();
  } catch (e) {
    $('sesionEstado').className = 'msg error';
    $('sesionEstado').textContent = `No se pudo iniciar sesión: ${e.message}`;
  }
};
$('efLogout').onclick = async () => { await cerrarSesionEfinfo(); await pintarSesion(); };
pintarSesion();
