# EFINFO · Menciones en Instagram (extensión de Chrome)

Hermana de la extensión de X: usa el mismo Sheet maestro de temas, la misma IA y entrega un Google Sheet
("Menciones Instagram - AAAA-MM-DD", o con el periodo en el nombre) con una hoja por cliente, Resumen y
Descartadas por IA.

> **Estado: primera versión.** Recolección (búsqueda, hashtags, perfiles) y lectura de publicaciones probadas
> contra Instagram real con sesión iniciada; falta la primera corrida completa de punta a punta.


> **ID fijo de esta extensión:** `pcinlgoplkepfiblgfndmgdkmdjephka` (lo fija el campo `key` del manifest; es el mismo en todas las PCs).
> El cliente de OAuth en Google Cloud se da de alta una sola vez con este ID. Ver el README principal.

## Qué revisa por cada tema

Instagram no tiene una búsqueda "más reciente" como X, así que cada tema se revisa en tres tipos de fuente:

| Fuente | De dónde sale | Página |
|---|---|---|
| **Búsqueda** | Cada palabra clave que no empieza con @ ni # | `instagram.com/explore/search/keyword/?q=…` |
| **Hashtag** | Columna **Hashtags**; si está vacía, se arman con las palabras clave (`Deepal S07` → `#deepals07`) | `instagram.com/explore/tags/…` (Instagram la redirige a la búsqueda con "#") |
| **Cuenta** | Columna **Cuentas a vigilar** y las palabras clave que empiezan con @ | `instagram.com/<cuenta>/` |

Búsqueda y hashtags muestran lo que Instagram considera "destacado", no todo en orden de fecha. Por eso:

- La extensión saca la **fecha de publicación del código de cada publicación**, sin abrirla, y descarta lo
  que queda fuera del periodo.
- Las cuentas a vigilar sí van en orden de fecha y se revisan hasta llegar al inicio del periodo. Es la fuente
  más confiable para cuentas oficiales, medios e influencers del cliente.

Después abre cada publicación nueva del periodo (con pausas de 1.5–3 s) para leer cuenta, texto, me gusta y
comentarios, filtra idioma y palabras excluidas, pasa el resto por la IA y escribe el Sheet.

## Sheet maestro de temas

Las mismas columnas que la extensión de X, más dos opcionales (la extensión de X las ignora):

| Cliente | Tema | Palabras clave | Excluir | Contexto para la IA | Activo | Hashtags | Cuentas a vigilar |
|---|---|---|---|---|---|---|---|
| CHANGAN | Lanzamientos Changan | Changan, Deepal, Avatr | Chang An Road | Lanzamientos de nuevos modelos de Changan en México | sí | changan, changanmexico, deepal | changan.mx, deepal.mx |

Los hashtags van sin `#` y las cuentas sin `@` (también se aceptan con ellos).

## Columnas del Sheet de resultados

Fecha publicación · Tema · Cuenta · Texto · Liga · Tipo (Publicación/Reel) · Encontrada en (qué búsqueda,
hashtag o cuenta la trajo) · Palabras encontradas · Me gusta · Comentarios · Revisión IA · Motivo IA · Capturada.

La fecha sale del código de la publicación y puede diferir unos minutos de la que muestra Instagram.

## Idioma

Instagram no marca el idioma de cada publicación. Con "Solo español" la extensión estima el idioma por las
palabras más frecuentes del texto; los textos que son solo hashtags o emojis se aceptan y la IA decide.

## Instalación

Igual que la de X (ver `../x/README.md`), con una diferencia: **esta extensión tiene su propio ID**, así que
necesita su propio ID de cliente de OAuth.

1. `chrome://extensions` → Modo de desarrollador → **Cargar descomprimida** → esta carpeta. Copia el ID.
2. En Google Cloud, en el mismo proyecto, **Google Auth Platform → Clientes → Crear cliente → Extensión de Chrome**
   con ese ID.
3. Pega el ID de cliente en `manifest.json` (`oauth2.client_id`) y recarga la extensión.
4. En Opciones pega el **mismo Sheet maestro** que usa la de X, el proveedor de IA y su clave.

## Uso

1. Inicia sesión en instagram.com en ese Chrome, con una **cuenta de trabajo**.
2. Ícono → **Buscar menciones**. Se abre una ventana aparte: déjala **visible**, porque Instagram no carga
   más publicaciones en una ventana oculta.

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

## Primero se pregunta al sistema

Antes de abrir cada publicación, la extensión manda sus ligas al sistema EFINFO (checkDuplicates).
Las que ya están (**Sí** o **Probable**, por ejemplo las que trajo Determ) no se abren: se escriben en
la hoja en verde con el texto "(ya estaba en el sistema; no se abrió)". Solo se abren las que faltan, así
Instagram recibe muchas menos consultas. Si no hay clave del sistema en Opciones, se abren todas.

## Subir al sistema (con revisión)

Para las menciones relevantes que **no están en el sistema**, la IA propone la ficha de la nota en las
columnas **Encabezado**, **Síntesis** y **Calificación** (positivo, negativo o neutro para el cliente).

1. Una persona revisa la ficha, la corrige si hace falta y marca la casilla **Subir**.
2. En el popup, **Subir marcadas al sistema** (usa el Sheet de la última corrida o el que pegues en el campo).
3. Por cada fila marcada, la extensión manda la liga a la caché del sistema (`POST rs/cache-metadata`):
   **la API de EFINFO baja el testigo** (imagen o video original) y arma la pre-nota con medio, autor y género.
   La extensión no descarga nada de Instagram.
4. Crea la nota (`POST rs/notas`) con el encabezado, la síntesis, el texto de la publicación como
   transcripción, me gusta y comentarios, y los temas de la columna "IDs de tema EFINFO" del Sheet maestro con
   la calificación. Liga la caché con la nota (`PATCH rs/cache-metadata`, `POST rs/nota-usage-cache-metadata`).
5. Anota **Estado de subida** e **ID nota**; la fila pasa a "En el sistema = Sí" (verde). Los errores quedan
   escritos en "Estado de subida" y la fila se puede volver a intentar.

Si se repite una subida que falló a medias, la extensión usa la misma clave de idempotencia y el sistema no
duplica la nota.

Requiere en Opciones la clave del sistema (x-api-key) e **iniciar sesión** con tu usuario y contraseña de EFINFO (aplicación Redes sociales). La sesión dura 3 días; la contraseña no se guarda, solo el token, y al caducar la extensión pide volver a iniciar sesión. Si la caché no trae
el género de la publicación, se usa el id que pongas en Opciones.

## Revisar perfiles (botón aparte)

En el popup, **Revisar perfiles** toma el Sheet de la última corrida (o el que pegues en el campo de al lado) y,
para cada mención con **En el sistema = No** o **No confirmado**, visita el perfil de la cuenta y llena al final de
la hoja de cada cliente:

| Columna | Qué es |
|---|---|
| Seguidores | Cifra del perfil. |
| Más de 1,000 | Sí / No. |
| Ubicación del perfil | Lo que declara la cuenta (dirección de la cuenta de empresa, si la tiene). |
| ¿México? | Sí / No / Incierto. Lo decide la IA con la bio, el nombre, la categoría, la dirección y los textos de sus publicaciones. |
| Motivo país | Por qué. |
| Candidata a subir | Sí si no está en el sistema, es de México y tiene más de 1,000 seguidores. La fila se pinta de **amarillo**. |

- Cada cuenta se visita una sola vez por corrida y el resultado se guarda 30 días: si vuelve a aparecer, no se
  visita otra vez.
- Las filas ya revisadas (con *¿México?* lleno) no se vuelven a revisar; para repetir una, borra esa celda.
- "Incierto" significa que no hay datos suficientes: revisar a mano.

## Riesgo de bloqueo

Meta es más estricto que X con la automatización. Todo lo del README de X aplica con más razón:

- Cuenta de trabajo exclusiva para esto, con algo de uso normal antes de ponerla a buscar.
- Pocas corridas al día y pocos temas al principio; sube poco a poco.
- Si Instagram pide verificación o "inténtalo más tarde", la extensión hace una pausa de 3 minutos o se detiene
  y lo anota en la bitácora. Resuelve la verificación a mano antes de volver a correr.
- Mantén bajo el **máximo por fuente** (80 por defecto): cada publicación nueva del periodo se abre una vez.
