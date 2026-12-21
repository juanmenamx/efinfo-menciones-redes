import { getConfig } from './lib/config.js';
import { periodo } from './lib/text.js';

const $ = id => document.getElementById(id);

function pintar(st = {}) {
  $('iniciar').disabled = !!st.corriendo;
  $('perfiles').disabled = !!st.corriendo;
  $('subir').disabled = !!st.corriendo;
  $('detener').disabled = !st.corriendo;
  const av = st.avance || { hechos: 0, total: 0 };
  const pct = av.total ? Math.round((av.hechos / av.total) * 100) : 0;
  $('barra').firstElementChild.style.width = `${pct}%`;
  $('avance').textContent = st.corriendo
    ? `En curso… ${av.hechos} de ${av.total}`
    : (av.total ? `Última corrida: ${av.hechos} de ${av.total} temas` : 'Sin búsquedas en curso.');
  if (st.hoja) {
    $('hoja').style.display = 'block';
    $('hojaLiga').href = st.hoja;
  }
  const log = $('log');
  log.innerHTML = '';
  for (const l of st.log || []) {
    const d = document.createElement('div');
    d.className = l.nivel;
    d.textContent = `${l.t}  ${l.msg}`;
    log.appendChild(d);
  }
  log.scrollTop = log.scrollHeight;
}

async function cargar() {
  const { runState } = await chrome.storage.local.get('runState');
  pintar(runState);
  const cfg = await getConfig();
  const ia = cfg.aiProvider === 'none' ? 'sin IA' : `IA: ${cfg.aiProvider}`;
  const idi = { es: 'español', en: 'inglés', pt: 'portugués', todos: 'todos los idiomas' }[cfg.idioma] || cfg.idioma;
  let per = '';
  try {
    per = periodo(cfg).etiqueta || (cfg.ventana === '24h' ? 'Últimas 24 h' : 'Desde hoy 00:00');
  } catch (e) {
    per = 'Rango sin fechas';
  }
  $('sub').textContent = `${per} · ${idi} · ${ia}`;
  if (!cfg.masterSheetId) {
    $('avance').textContent = 'Falta configurar el Sheet de temas en Opciones.';
    $('avance').className = 'aviso';
  }
}

chrome.storage.onChanged.addListener((cambios, area) => {
  if (area === 'local' && cambios.runState) pintar(cambios.runState.newValue);
});

$('iniciar').onclick = async () => {
  const r = await chrome.runtime.sendMessage({ tipo: 'iniciar' });
  if (!r.ok) alert(r.error);
};
$('perfiles').onclick = async () => {
  const r = await chrome.runtime.sendMessage({ tipo: 'revisarPerfiles', sheet: $('sheetPerfiles').value.trim() });
  if (!r.ok) alert(r.error);
};
$('subir').onclick = async () => {
  const r = await chrome.runtime.sendMessage({ tipo: 'subirMarcadas', sheet: $('sheetPerfiles').value.trim() });
  if (!r.ok) alert(r.error);
};
$('detener').onclick = () => chrome.runtime.sendMessage({ tipo: 'detener' });
$('opciones').onclick = e => { e.preventDefault(); chrome.runtime.openOptionsPage(); };

cargar();
