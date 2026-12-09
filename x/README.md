# EFINFO · Menciones en X (extensión de Chrome)

Busca en X las menciones de los temas de cada cliente y las entrega en un **Google Sheet por día**
("Menciones X - AAAA-MM-DD") con:

- **una hoja por cliente** con las menciones (fecha, tema, cuenta, texto, liga, palabras encontradas, interacciones y revisión de la IA);
- **Resumen**: cuántas encontró, cuántas pasaron el filtro y cuántas eran nuevas, por tema y por corrida;
- **Descartadas por IA**: lo que la IA consideró falso positivo, para auditar.

Si se corre varias veces el mismo día, solo agrega las menciones que no estaban (compara por liga).


> **ID fijo de esta extensión:** `cbmgmnodaghlcchihedbmapjladegepn` (lo fija el campo `key` del manifest; es el mismo en todas las PCs).
> El cliente de OAuth en Google Cloud se da de alta una sola vez con este ID. Ver el README principal.

## Cómo funciona

1. Lee los temas del **Google Sheet maestro** (hoja `Temas`).
2. Abre una ventana de Chrome aparte y, por cada tema, hace la búsqueda avanzada de X en la pestaña "Más reciente"
   con las palabras clave y exclusiones, desde el inicio del periodo y en el idioma elegido (por defecto, solo español).
3. Va bajando por los resultados a ritmo humano y lee cada publicación hasta llegar al inicio del periodo o al tope configurado.
4. Manda los textos a la IA elegida (OpenAI, Claude o Gemini) para descartar falsos positivos.
   Si la IA falla o no está configurada, nada se pierde: la mención se guarda como "Sin revisar".
5. Escribe en el Sheet del día y cierra la ventana.

Usa la sesión de X que esté abierta en ese Chrome. **Usa una cuenta de X de trabajo**, no personal:
X prohíbe la recolección automatizada en sus términos y puede limitar o bloquear cuentas que buscan mucho.

## Fuentes por tema

- **Búsqueda**: las palabras clave y los hashtags de la columna **Hashtags** van en una sola búsqueda con OR.
- **Cuentas a vigilar**: por cada cuenta de la columna **Cuentas a vigilar** se hace una búsqueda `from:cuenta`
  en el periodo (todo lo que publicó; la IA decide qué es relevante).
- La columna **Encontrada en** (al final) dice qué fuente trajo cada publicación.

## Sheet maestro de temas

| Cliente | Tema | Palabras clave | Excluir | Contexto para la IA | Activo |
|---|---|---|---|---|---|
| CHANGAN | Lanzamientos Changan | Changan, Deepal, Avatr | Chang An Road | Lanzamientos de nuevos modelos de la marca de autos Changan en México | sí |

- **Palabras clave**: separadas por coma; se buscan con OR. Frases de varias palabras se buscan exactas.
  Sirven también `@cuenta` y `#hashtag`.
- **Excluir**: términos que no deben aparecer.
- **Contexto para la IA**: una frase que explique qué cuenta como mención válida. Mejora mucho el filtro.
- **Activo**: `no` para pausar un tema sin borrarlo.
- Un cliente puede tener varias filas (varios temas); todas caen en la misma hoja del cliente.

Desde Opciones → "Crear Sheet de temas nuevo" se genera uno con este formato.

## Instalación (una sola vez)

### 1. Cargar la extensión

1. Copia la carpeta `x/` de este repositorio a la computadora (p. ej. `D:\Proyectos Codex\efinfo-menciones-x`).
2. En Chrome abre `chrome://extensions`, activa **Modo de desarrollador** y da clic en **Cargar descomprimida**; elige la carpeta.
3. Copia el **ID** que Chrome le asigna a la extensión (una cadena de 32 letras).

### 2. Dar acceso a Google Sheets (Google Cloud)

1. En <https://console.cloud.google.com> crea un proyecto (p. ej. "EFINFO extensiones").
2. **APIs y servicios → Biblioteca**: habilita **Google Sheets API** y **Google Drive API**.
3. **Pantalla de consentimiento de OAuth**: tipo **Interno** (así solo cuentas de @eficienciainformativa.com pueden usarla).
4. **Credenciales → Crear credenciales → ID de cliente de OAuth → tipo "Extensión de Chrome"**; pega el ID del paso 1.3.
5. Copia el **ID de cliente** (termina en `.apps.googleusercontent.com`) y pégalo en `manifest.json`, en `oauth2.client_id`.
6. En `chrome://extensions` da clic en el botón de recargar de la extensión.

> El ID de la extensión depende de la carpeta desde donde se carga. Para que sea el mismo en todas las
> computadoras del equipo, se puede fijar con el campo `key` del manifest (se obtiene al empaquetarla una vez
> con "Empaquetar extensión"); así basta un solo ID de cliente de OAuth.

### 3. Configurar

En el ícono de la extensión → **Opciones**:

- URL del Sheet maestro de temas (o "Crear Sheet de temas nuevo") → **Probar lectura de temas**.
- Periodo (hoy, últimas 24 h, últimos 7 días, últimos 30 días o un rango de fechas), tope por tema y, opcional,
  carpeta de Drive para los Sheets diarios.
- Proveedor de IA, modelo y clave de API → **Probar IA**.

La primera vez Google pedirá autorizar el acceso a Sheets.

## Uso

1. Asegúrate de tener sesión iniciada en x.com en ese Chrome.
2. Clic en el ícono → **Buscar menciones**. Se abre una ventana aparte: déjala **visible** (no la minimices ni la tapes por completo) mientras trabaja, porque X no carga más resultados en una ventana oculta. Puedes acomodarla a un lado de la pantalla.
3. Al terminar aparece la liga **Abrir Google Sheet del día**.

## Revisión en el sistema EFINFO

Al terminar cada tema, las menciones relevantes nuevas se revisan contra las notas y la caché del sistema
(`POST /rs/Notas/checkDuplicates`). El Sheet agrega dos columnas al final:

| En el sistema | Qué significa |
|---|---|
| **Sí** | Ya está guardada con la misma liga. |
| **Probable** | La misma publicación está guardada con otra forma de liga (por ejemplo twitter.com en vez de x.com). |
| **No** | No hay nota ni caché: candidata a subir. |
| **No confirmado** | Enlace corto o liga sin id: el sistema no puede confirmarlo sin abrir la publicación. |
| **Sin revisar** / **Error** | El sistema no alcanzó a revisarla o falló; volver a correr. |

En la hoja de cada cliente, la fila completa se pinta de **verde** cuando *En el sistema* es Sí o Probable
(formato condicional: si cambias el valor a mano, el color cambia solo); las demás quedan en blanco.

*Detalle en el sistema* trae los ids de nota y el medio, cuántas hay en caché, si la nota ya tiene el tema del
cliente y si está sin multimedia. La hoja Resumen suma cuántas ya estaban en el sistema por tema.

- La clave del sistema (x-api-key) se pega en **Opciones → Revisión en el sistema EFINFO**; se guarda solo en ese
  navegador y **no** va en el código.
- Columna opcional del Sheet maestro **IDs de tema EFINFO** (números separados por coma): con ella la revisión
  también dice si la nota existente ya tiene ese tema ("mismo tema").

## Periodos largos (7 días, 30 días, rango)

- El Sheet se nombra con el periodo, por ejemplo "Menciones X - 2026-12-08 (últimos 30 días)" o
  "Menciones X - 2026-12-08 (del 14 sep al 20 sep)", para no mezclarlo con el del día.
- Sube el **máximo de publicaciones por tema** (300–1000). Con el tope de 100 solo se leen las 100 más recientes del periodo.
- Leer más publicaciones tarda más y aumenta el riesgo de que X limite la cuenta (ver abajo). Para 30 días con
  muchos temas, conviene correrlo en horas de poco uso y por partes (desactivando temas con "Activo = no").

## Límites conocidos

- Ve lo que muestra el buscador de X; no es tan exhaustivo como una herramienta de listening con API.
- Si X cambia el diseño de su página, el extractor (`lib/x-scraper.js`) puede requerir ajuste.
- Muchos temas seguidos pueden hacer que X pida esperar; la extensión hace una pausa y continúa.

## Revisar perfiles (botón aparte)

En el popup, **Revisar perfiles** toma el Sheet de la última corrida (o el que pegues en el campo de al lado) y,
para cada mención con **En el sistema = No** o **No confirmado**, visita el perfil de la cuenta y llena al final de
la hoja de cada cliente:

| Columna | Qué es |
|---|---|
| Seguidores | Cifra del perfil. |
| Más de 1,000 | Sí / No. |
| Ubicación del perfil | Lo que declara la cuenta (ubicación del perfil; si X muestra "Cuenta basada en" en *Acerca de esta cuenta*, se usa ese país). |
| ¿México? | Sí / No / Incierto. Si la cuenta declara el país ("Cuenta basada en"), se usa directo; si no, lo decide la IA con ubicación, bio, nombre y textos. |
| Motivo país | Por qué. |
| Candidata a subir | Sí si no está en el sistema, es de México y tiene más de 1,000 seguidores. La fila se pinta de **amarillo**. |

- Cada cuenta se visita una sola vez por corrida y el resultado se guarda 30 días: si vuelve a aparecer, no se
  visita otra vez.
- Las filas ya revisadas (con *¿México?* lleno) no se vuelven a revisar; para repetir una, borra esa celda.
- "Incierto" significa que no hay datos suficientes: revisar a mano.

## Riesgo de bloqueo en X

X no puede detectar ni bloquear la extensión como tal; lo que puede hacer es **limitar o suspender la cuenta de X**
que hace las búsquedas, porque para X es esa cuenta la que navega.

### Qué puede pasar (de más a menos probable)

1. **Límite temporal** (probable si se busca mucho): X deja de cargar resultados y muestra "Algo salió mal · Reintentar".
   Se quita solo en minutos u horas. La extensión lo detecta, hace una pausa de 2 minutos, continúa y lo anota en la hoja Resumen.
2. **Verificación** (posible): X pide captcha, confirmar correo o teléfono. Se resuelve a mano y se sigue.
3. **Bloqueo temporal de la cuenta** (poco probable con uso moderado): pide verificar identidad antes de seguir usándola.
4. **Suspensión permanente** (raro): suele ocurrir con mucho volumen sostenido o si la cuenta ya tenía otros reportes.
   Los términos de X prohíben la recolección automatizada, así que el riesgo existe aunque sea bajo.

### De qué depende

- **Volumen:** temas × publicaciones leídas × corridas al día. Unos 10 temas con tope de 100, 2–3 veces al día, se parece a una
  persona que busca bastante. Cien temas cada hora, no.
- **Ritmo:** la extensión baja por los resultados con pausas aleatorias de 1.5–3 s y espera entre temas. Ayuda, pero no la vuelve invisible.
- **La cuenta:** una cuenta con antigüedad y actividad normal aguanta más que una recién creada que solo busca.

### Recomendaciones

- **Usar una cuenta de X de trabajo exclusiva para esto.** Nunca una personal ni una cuenta de un cliente o de EFINFO:
  si la limitan, no se pierde nada importante.
- **Darle uso normal antes de ponerla a buscar:** foto, algunas cuentas seguidas, unos días de actividad.
- **Correr pocas veces al día** (por ejemplo, mañana y tarde), no cada hora.
- **Escalar poco a poco:** empezar con 5–10 temas e ir subiendo mientras no haya avisos de límite en el Resumen.
- **Tener una cuenta de respaldo** por si la primera queda limitada.

### Cuándo pasar a la API oficial

Si la operación crece a muchos clientes y temas, la vía sin riesgo de bloqueo es la **API oficial de X** (de pago):
no hay riesgo para la cuenta y no se rompe cuando X cambia su página. La extensión está separada para que solo haya que
reemplazar `lib/x-scraper.js` por un lector de la API, sin tocar temas, IA ni Sheets.

## Estructura (para clonar a otras redes)

```
manifest.json        permisos, OAuth
background.js        orquesta la corrida (específico de X: URL de búsqueda y extractor)
lib/config.js        configuración                    ┐
lib/text.js          palabras clave, fechas, nombres  │ comunes: se copian tal cual
lib/google.js        Sheets maestro y diario          │ a las extensiones de otras redes
lib/ai.js            filtro con OpenAI/Claude/Gemini  ┘
lib/x-scraper.js     lectura de resultados de X (lo que cambia por red)
popup.*, options.*   interfaz
```

Para Facebook, Instagram o TikTok se reemplaza `lib/x-scraper.js`, la URL de búsqueda en `lib/text.js`,
los permisos de host del manifest y la constante `RED` de `background.js`.
