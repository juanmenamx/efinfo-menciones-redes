# EFINFO · Menciones en TikTok (extensión de Chrome)

Hermana de las extensiones de X e Instagram: usa el mismo Sheet maestro de temas, la misma IA, la misma revisión
en el sistema EFINFO y entrega un Google Sheet ("Menciones TikTok - AAAA-MM-DD", o con el periodo en el nombre) con
una hoja por cliente, Resumen y Descartadas por IA. Las filas que ya están en el sistema se pintan de verde.

> **Estado: primera versión.** Búsqueda, hashtag y perfil probados contra TikTok real; falta la primera corrida
> completa de punta a punta.


> **ID fijo de esta extensión:** `ibnckfjknjjfaljkinlnhjnaefimjohb` (lo fija el campo `key` del manifest; es el mismo en todas las PCs).
> El cliente de OAuth en Google Cloud se da de alta una sola vez con este ID. Ver el README principal.

## Qué revisa por cada tema

| Fuente | De dónde sale | Página |
|---|---|---|
| **Búsqueda** | Cada palabra clave que no empieza con @ ni # | `tiktok.com/search/video?q=…` |
| **Hashtag** | Columna **Hashtags**; si está vacía, se arman con las palabras clave | `tiktok.com/tag/…` |
| **Cuenta** | Columna **Cuentas a vigilar** y las palabras clave que empiezan con @ | `tiktok.com/@cuenta` |

- La **fecha de publicación sale del ID del video** (exacta), así que lo que queda fuera del periodo se descarta
  sin abrirlo. Búsqueda y hashtag no van en orden de fecha; el perfil sí, y se revisa hasta el inicio del periodo.
- Los datos se leen de las **tarjetas** de cada página, sin abrir cada video: texto, cuenta, nombre y la cifra que
  muestra la tarjeta (**me gusta** en la búsqueda, **vistas** en el perfil; en hashtag TikTok no muestra cifra).
  Eso hace la extensión más rápida y con menos riesgo de bloqueo que la de Instagram.

## Columnas del Sheet de resultados

Fecha publicación · Tema · Cuenta · Nombre · Texto · Liga · Encontrada en · Palabras encontradas · Vistas ·
Me gusta · Revisión IA · Motivo IA · Capturada · En el sistema · Detalle en el sistema.

## Idioma

TikTok no muestra el idioma en las tarjetas. Con "Solo español" la extensión lo estima por palabras frecuentes y
descarta textos en otro alfabeto; los que son solo hashtags o emojis se aceptan y la IA decide.

## Instalación

Igual que las otras (ver `../x/README.md`): esta extensión tiene **su propio ID**, así que necesita su propio ID de
cliente de OAuth en el mismo proyecto de Google Cloud (Clientes → Crear cliente → Extensión de Chrome). Pega ese ID
en `manifest.json`, recarga la extensión y en Opciones usa el mismo Sheet maestro, la IA y la clave del sistema EFINFO.

## Revisar perfiles (botón aparte)

En el popup, **Revisar perfiles** toma el Sheet de la última corrida (o el que pegues en el campo de al lado) y,
para cada mención con **En el sistema = No** o **No confirmado**, visita el perfil de la cuenta y llena al final de
la hoja de cada cliente:

| Columna | Qué es |
|---|---|
| Seguidores | Cifra del perfil. |
| Más de 1,000 | Sí / No. |
| Ubicación del perfil | Lo que declara la cuenta (región de la cuenta). |
| ¿México? | Sí / No / Incierto. Si TikTok trae la región de la cuenta (MX), se usa directo; si no, lo decide la IA con la bio, el nombre y los textos. |
| Motivo país | Por qué. |
| Candidata a subir | Sí si no está en el sistema, es de México y tiene más de 1,000 seguidores. La fila se pinta de **amarillo**. |

- Cada cuenta se visita una sola vez por corrida y el resultado se guarda 30 días: si vuelve a aparecer, no se
  visita otra vez.
- Las filas ya revisadas (con *¿México?* lleno) no se vuelven a revisar; para repetir una, borra esa celda.
- "Incierto" significa que no hay datos suficientes: revisar a mano.

## Uso y riesgos

- No hace falta sesión iniciada para buscar, pero con sesión TikTok pide menos verificaciones. Usa una cuenta de
  trabajo, no personal.
- Deja la ventana de búsqueda **visible**: TikTok no carga más videos en una ventana oculta.
- Si TikTok muestra un **captcha**, la bitácora lo avisa y espera un minuto: resuélvelo en la ventana de búsqueda.
- Pocas corridas al día y pocos temas al principio; sube poco a poco.
