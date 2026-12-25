# Untrue 2.0

Bot de WhatsApp no oficial con Baileys 7.0.0-rc14, Node.js 22 y Docker. Una sola instancia, sin dominio público obligatorio. Mantiene comandos de uso cotidiano; no publica estados ni procesa contenido de visualización única.

## Comandos

| Comando | Función |
|---|---|
| #menu, #help, #info | Menú |
| #ping | Latencia |
| #stats | Estadísticas, solo propietario |
| #tt, #tta, #ttaud | TikTok video/fotos o audio |
| #reel, #r | Instagram Reel |
| #post, #p [posición] | Instagram post o carrusel |
| #fb, #tw, #pin | Facebook, X, Pinterest |
| #ytv, #ytvid | YouTube video |
| #yta, #ytaud, #music | YouTube audio |
| #ytinfo | Información YouTube |
| #sc, #soundcloud | SoundCloud |
| #s, #sticker | Sticker de imagen, GIF, video o WebP |
| #sm, #smedia | Sticker a PNG/MP4, con audio si disponible |
| #toa, #toaud | Extraer MP3 |
| #toi, #toimg [página] | PDF, Word o Excel a imagen |
| #tot, #totext [idioma] | OCR o transcripción |
| #traducir, #trans destino [origen] | Traducción de texto citado |
| #ia [pregunta] | Asistente de IA (OpenRouter); también responde a un mensaje citado |
| #qr [texto] | QR de texto/enlace |
| #bcv, #usdt | Cotizaciones compactas |

Las descargas admiten enlaces citados; YouTube y SoundCloud también búsquedas. Los comandos de conversión y utilidades usan reacciones ⏳, ✅ y ❌; se mantienen resultados y errores útiles. Menú, ping y estadísticas no generan reacciones. Las reacciones son best effort.

## Railway y configuración

1. Conectar el repositorio, seleccionar la rama de despliegue y utilizar Dockerfile/railway.toml.
2. Mantener una réplica y un volumen persistente (habitualmente /data). Conservar AUTH_DIR y el directorio de sesión ya validados. Nunca arrancar dos bots con la misma sesión.
3. Revisar .env.example. Railway asigna PORT. No publicar dominio si no se necesita.
4. Vincular únicamente si es necesario, desde logs privados. Por defecto se muestra un QR; si se define PAIRING_PHONE (código de país + número, solo dígitos) se muestra un código de 8 caracteres para "Vincular con número de teléfono" (máximo 5 códigos por arranque). No compartir QR, código ni archivos de credenciales.
5. /health verifica liveness aun sin vinculación. /ready responde 503 hasta la conexión. Reiniciar y confirmar persistencia.
6. Para rollback, volver a la última imagen/commit estable con el mismo volumen y una sola instancia. No borrar ni modificar la sesión automáticamente.

| Variable | Uso |
|---|---|
| AUTH_DIR, RAILWAY_VOLUME_MOUNT_PATH | Sesión persistente |
| TEMP_DIR | Temporales por trabajo (no usar directorio de sesión) |
| MAX_MEDIA_JOBS | Concurrencia multimedia, valor actual del operador; defecto 2 |
| MAX_MEDIA_MB | Límite global, defecto 100 MiB |
| LOG_LEVEL, BAILEYS_LOG_LEVEL | Logs; info/warn por defecto |
| BOT_OWNER_JID | Teléfono internacional (solo dígitos, + opcional), JID PN o LID autorizado para estadísticas |
| ASSEMBLYAI_KEY | Transcripción externa, opcional |
| OPENROUTER_API_KEY, OPENROUTER_MODEL, IA_COOLDOWN_SECONDS, IA_DAILY_LIMIT, IA_MAX_TOKENS | Comando #ia: la clave es obligatoria, el resto opcional. Envía el texto a OpenRouter y a proveedores de modelos gratuitos |
| EXPERIMENTAL_SOUND_STICKERS | true habilita audio experimental |
| INSTAGRAM_POST_PROVIDER, APIDIRECT_API_KEY | Alternativa opcional para publicaciones |
| STICKER_LEGACY_MAX_KIB | 1024 habilita presupuesto histórico solo para candidato de video; por defecto 500 |
| FFMPEG_PATH, FFPROBE_PATH, YTDLP_PATH, GALLERY_PYTHON, LIBREOFFICE_PATH | Rutas de herramientas, opcionales |
| TZ | Zona horaria del proceso; tasas usan America/Caracas explícitamente |

No cambiar valores validados al actualizar. Cobalt, OCR.Space, ExchangeRate-API y cookies de Instagram ya no se usan. Pueden retirarse de Railway únicamente si ningún otro servicio las comparte. No se revocan claves ni modifican variables desde este PR. Si cookies o claves se expusieron en el historial/logs, revocarlas en origen; eliminarlas de la rama no borra el historial.

### Instalación local
Node.js >=22, npm >=10, FFmpeg/FFprobe, yt-dlp con EJS y runtime Node, gallery-dl, LibreOffice Writer/Calc, Poppler, Tesseract con spa+eng y fuentes. Para compilar Canvas/Sharp cuando no haya binarios compatibles, instalar bibliotecas del Dockerfile. Ejecutar npm ci y npm start. Docker es la referencia de producción. No utilizar dependencias FFmpeg antiguas ni cookies versionadas.

## Multimedia y stickers

Lienzo 512×512, recorte centrado, hasta 15 s y 450 cuadros; estáticos hasta 100 KiB, animados hasta 500 KiB en el motor principal. Ajuste gradual de calidad, detalle y FPS (hasta 30 según fuente; reserva puede bajar a 6). Los videos complejos pueden superar el presupuesto y fallar con un mensaje explícito. No se recorta automáticamente el contenido. WebP validado por estructura y muestras decodificadas.

Se conserva íntegra la implementación validada del PR #26: una vez obtenido un resultado válido de video opaco con recorte, si detalle <384 o calidad <50, se puede intentar el perfil histórico libwebp a resolución completa, sin reducir FPS frente al resultado principal. Temporales separados, hasta 12 s dentro del presupuesto global. Si falla, se conserva el resultado válido. STICKER_LEGACY_MAX_KIB=1024 permite 1 MiB solo para ese candidato; supera la recomendación de paquetes de stickers animados. La aceptación por todos los clientes no está garantizada. Los 15 s también exceden los 10 s documentados para paquetes oficiales. El operador confirmó reproducción PC/móvil, nitidez, movimiento, sonido y recuperación en PR #26; no se garantiza ausencia de artefactos para todos los clips.

El audio experimental usa una extensión en memoria del campo 26 StickerMessage en Baileys, con Opus y subida cifrada. No usa fork ni cambia la sesión. Se habilita con EXPERIMENTAL_SOUND_STICKERS=true. Compatible en privado y grupos según pruebas del operador. El wrapper 134 no se implementa. #sm recupera audio presente en la cita o referencia de caché del mismo chat, ID y hash; hasta 512 entradas y una hora, sin persistencia. No recupera sonido ausente de WebP por sí solo. MP4 H.264, AAC cuando hay audio, fondo negro para alfa y decodificación por lotes. Metadatos UntrueBot y fecha sin nombre de usuario. #toa extrae MP3 de audio/video hasta 10 min.

## Descargas

YouTube y SoundCloud: yt-dlp local 2026.11.23, EJS y Node; MP4 H.264/AAC hasta 720p, MP3 192 kbps, video 30 min/audio 60 min. Sin directos ni playlists; verificación FFprobe, presupuesto de 120 s de yt-dlp y vigilancia aproximada de almacenamiento temporal. No garantiza formatos externos ni acceso desde Railway.

Redes sociales: yt-dlp para video TikTok, Reel y Facebook; gallery-dl 1.32.21 para galerías TikTok, Instagram y Pinterest, adaptador TikTok en proceso separado como respaldo, PinResource/metadatos del pin exacto, BK9/embed público para Instagram y FxTwitter para X. No se confunden portadas con videos. Carruseles máximo 20 elementos, MAX_MEDIA_MB acumulado, preparación hasta 180 s, dominios y redirecciones restringidos, envío después de validar archivos. Fallback solo por indisponibilidad, timeout o formato; no por restricciones explícitas ni tras envío parcial. Video compatible se conserva; los demás se normalizan. Pinterest MP4 faststart y decodificación comprobada. Solo contenido autorizado y público, sin credenciales para eludir acceso.

Instagram Post: si INSTAGRAM_POST_PROVIDER=apidirect y APIDIRECT_API_KEY, se intenta primero API Direct. El contador preventivo de 40 intentos/mes UTC es por proceso, no una cuota global persistente; comprobar condiciones y consumo en cuenta del proveedor. No configurar facturación para el uso gratuito. La clave se envía solo al endpoint fijo y no a CDN. HTTP 429 activa pausa de al menos 15 min en memoria, respetando Retry-After mayor, sin reintentar otro proveedor por restricción. El resto usa proveedores públicos. No se garantiza disponibilidad.

## Convertidores y utilidades

- #toi: PDF/DOC/DOCX/XLS/XLSX, hasta 50 MiB de entrada (también MAX_MEDIA_MB), 20 páginas por solicitud o una específica. LibreOffice usa perfil temporal y configuración restrictiva de macros/enlaces; Poppler hasta 2200 px. No constituye una sandbox completa.
- #tot: OCR local Tesseract spa+eng para imágenes; audio/video hasta 10 min por AssemblyAI universal-2, idioma automático o explícito. El servicio externo recibe audio; borrado remoto best effort, sujeto a retención y tarifas del proveedor. OCR no requiere clave. Textos extensos como TXT.
- #traducir: Google no oficial; MyMemory como alternativa para idioma de origen explícito y <=500 bytes. Envía texto a servicios externos. #qr local, hasta 1000 bytes.
- #bcv: DolarApi /v1/cotizaciones, datos de fuente BCV, USD y EUR; caché 15 min. No usa referencias históricas como vigentes.
- #usdt: Binance P2P vía CriptoYa, promedio de compra/venta, cotización reciente, caché 60 s. Ambos comandos muestran cuatro decimales, dd/mm/aaaa America/Caracas y dominio de fuente sin vista previa.

## Seguridad, operación y límites

Sesión Baileys con escritura atómica por archivo, codec compatible con claves LID y categorías nuevas; no se eliminan credenciales corruptas. Logs del protocolo sanitizados, guardia de console libsignal, no imprimir contenidos ni claves. Se mantienen tiempos de consultas, reconexión con backoff, deduplicación, colas acotadas, caché temporal de mensajes y audio. Se omite historial RECENT después de sincronización de identidad. Diagnóstico: incomingAgeMs, queueMs, ms y retraso event loop. No registrar ni compartir QR fuera de logs privados. No reusar sesión en procesos simultáneos. No se cambia la gestión de sesión ni el motor multimedia en la consolidación.

Los procesos externos tienen límites y temporales aislados; la mayoría de proveedores y conversiones documentales usan entorno restringido. Las herramientas multimedia no equivalen a aislamiento completo de procesos o cuota estricta de disco. Los límites y redirecciones de aplicación no sustituyen políticas de red y control de recursos de infraestructura. El uso de Baileys y proveedores públicos no garantiza continuidad ni soporte de Meta. Revisar logs/consumo en Railway después del deploy; el repositorio no proporciona acceso a métricas de producción.

## CI y mantenimiento

- npm run verify: sintaxis JS. npm test: pruebas unitarias sin conexión a WhatsApp.
- Docker build y npm ls de dependencias de producción; smoke tests reales de Baileys sin conexión, stickers/sonido, música, redes y documentos/OCR con fixtures y proveedores simulados. No publica mensajes reales.
- Artefacto untrue-audit: árbol instalado, tamaño de imagen en bytes y npm audit (JSON, stderr, código de salida). Audit informativo; comprobar resultados, no confundir un fallo de red con ausencia de vulnerabilidades. No actualizar automáticamente versiones ni usar npm audit fix --force.
- Antes de fusionar: todos los checks verdes. Después: validar comandos, stickers HD/no HD en PC/móvil y audio, tasas, carruseles, documentos, reconexión y métricas.

## Consolidación 2.0

Se retiran descargadores anteriores no referenciados, wrapper de YouTube, auxiliares históricos de tasas sin consumidores y dependencias directas obsoletas. Se conservan versiones bloqueadas y dependencias transitivas requeridas, incluidas Canvas/TikTok y los peers de Baileys. Se retira ImageMagick, no invocado por los motores actuales; se mantienen herramientas nativas necesarias para OCR, Office, Poppler, FFmpeg y compilación. No se modifica ningún motor de stickers, música, redes sociales, almacenamiento de sesión, cola o protocolo. Historial técnico: PR #3–#26 y commits anteriores. La versión 2.0.0 del paquete se propone en este PR; etiqueta/release definitivo solo después de verificar CI y producción.

### Recuperación de vinculación ante código 405 (mantenimiento)
Si WhatsApp rechaza la versión incluida en Baileys con código 405, Untrue conserva la sesión y consulta la revisión vigente mediante fetchLatestWaWebVersion de la versión instalada (timeout 8 s, sin redirecciones, sin registrar errores crudos). Se usa solo una revisión numérica válida marcada isLatest; se conserva en RAM hasta reiniciar el proceso. La conexión normal no consulta versiones externas. Después de dos intentos de recuperación, un tercer 405 deja requires_attention y detiene la reconexión automática para evitar bucles; no elimina credenciales ni intenta superar otras restricciones. El código 405 también puede tener otras causas. Revisar los registros y reiniciar después de resolverlas. Para una sesión realmente cerrada, usar un AUTH_DIR nuevo en el volumen existente y vincular por QR privado. No actualizar Baileys ni variar sus opciones de protocolo automáticamente fuera de este mecanismo. Pruebas unitarias simuladas; la generación real de QR y vinculación requieren Railway y WhatsApp.

### Recuperación de desconexiones 500
Baileys rc14 también usa 500 para errores de stream desconocidos; no equivale necesariamente a desvinculación. Tras 500 se intenta reconectar con el mismo AUTH_DIR y la revisión de WhatsApp Web en memoria, con esperas de 5, 15 y 30 s. Un cuarto 500 sin una conexión estable de al menos cinco minutos deja requires_attention y conserva la sesión; conexiones breves no reinician el presupuesto. El log añade categoría fija (stream_ack, stream_error, connection_failure, websocket_error o unknown), tiempo conectado, intento y espera, sin mensaje crudo, nodos ni claves. Los códigos 401/403/411/440 y AUTH_CORRUPT conservan el tratamiento anterior; el mecanismo 405 no cambia. Si se agota el presupuesto, comprobar Dispositivos vinculados y reiniciar con el mismo AUTH_DIR antes de considerar nueva vinculación. No garantiza corregir el origen de errores internos de Baileys ni detectar sockets silenciosos. Pruebas unitarias simuladas y CI; confirmar reconexión real en Railway.

### Recepción después de conectar (PR #30)
Baileys rc14 puede abrir un socket sin completar las notificaciones pendientes. Incidencias upstream #2858 y #2908, propuesta #2866. Se registra CB:status mediante el sendMessageAck expuesto por rc14, solo si no existe un listener; confirma transporte de eventos de estado (no lee, descarga, publica ni emite comandos de estados). No modifica node_modules ni el lockfile. Se distingue socket abierto de finalización de notificaciones pendientes; /ready solo indica esta última junto a socket abierto, no prueba entrega extremo a extremo. Se mantiene ejecución de comandos notify tras abrir, incluso durante sincronización. Si no llega receivedPendingNotifications en 120 s se intenta reconectar dos veces como máximo por episodio; después se conserva el socket en synchronizing hasta que complete o se revise manualmente. El contador vuelve a cero al completar la fase. Se registra el primer mensaje notify entrante sin contenido ni identificadores. No se toca AUTH_DIR ni se borra sesión. Los logs actuales no demuestran que falte un ack de status en esta cuenta; validar en Railway. Pruebas simuladas y CI no reproducen el servidor WhatsApp real.

### Compilaciones y tiempos de despliegue (PR #31)
GitHub Actions utiliza Buildx y reutiliza capas de la caché de GitHub (scope untrue-ci). Los PR leen la caché de main; solo los pushes a main la publican. El resultado se carga localmente como untrue-ci:latest, sin publicar imágenes ni utilizar credenciales adicionales. Todas las pruebas, npm ls, medición de tamaño e informe npm audit se mantienen. npm ci omite su auditoría automática porque el paso informativo posterior sigue ejecutando npm audit. No se modifica package-lock.json ni versiones.
Docker separa la instalación de Debian, yt-dlp y gallery-dl; las dependencias npm siguen aisladas del código. README.md, .github y .gitignore quedan fuera del contexto. Los scripts y tests se conservan para CI. Primer build tras cambio de Dockerfile/caché puede ser frío; la mejora debe medirse en ejecuciones posteriores con caché disponible. Los registros Buildx indican CACHED cuando se reutiliza una capa; el resumen de build muestra duración y utilización de caché.
Railway construye su propia imagen, no usa automáticamente la caché de GitHub. Mantener NO_CACHE sin definir (o no activado), Wait for CI si ya se usa, volumen y healthcheck actuales. Revisar Build Logs, no solo Deploy Logs, y distinguir espera de CI, build, subida de imagen y arranque. Si se desea evitar deploys de cambios exclusivamente documentales, configurar Watch Paths en el servicio con patrones gitignore documentados, sin excluir cambios de Dockerfile, .dockerignore, package-lock.json, configuración, código, assets o scripts. No se cambia railway.toml ni la configuración del dashboard en este PR. No activar entornos PR con la misma sesión. Si Railway sigue reconstruyendo capas por falta de caché, evaluar en un PR independiente imágenes preconstruidas verificadas; no migrar producción sin plan de rollback.
Referencia previa (main 78be5e8, Actions 46678137748): 259 s totales, docker build ~134 s (instalación sistema/Python 72 s, exportación 51 s), stickers ~88 s, 56 pruebas unitarias correctas. No se dispone de Build Logs de Railway, por lo que no se promete una reducción concreta de su tiempo de deploy. Comparar primer build y siguiente cambio pequeño en código, mantener todas las verificaciones verdes.

### Arranque y cierre ordenado (PR #32)
La revisión pública recuperada tras 405 solo se guarda después de recibir socket abierto y notificaciones pendientes, en wa-web-version-rc14.json dentro del AUTH_DIR actual (escritura atómica, permiso 0600). No contiene JID, QR, claves o tokens. Se acepta durante siete días desde la última confirmación, se ignoran archivos inválidos/expirados y se invalida ante 405. No se consulta WhatsApp Web en arranques normales; si no hay caché válida se usa el valor incluido en Baileys y se conserva la recuperación 405 del PR #28. No cambiar AUTH_DIR ni eliminar el volumen. Un error del archivo opcional no detiene la conexión. La caché se separa de los archivos de autenticación; al actualizar Baileys revisar su compatibilidad y nombre.
Railway: overlapSeconds=0 y drainingSeconds=15 en railway.toml. El proceso deja de aceptar comandos, espera sock.end(undefined) (no logout), termina escrituras pendientes y caché de revisión, limpia temporizadores y finaliza. Presupuesto interno de 10 s con salida de error si se agota. No espera a terminar trabajos multimedia largos, ni garantiza persistencia ante SIGKILL, OOM o fallos de disco. El despliegue con volumen puede tener una pausa; no ejecutar dos instancias con las mismas credenciales. /health conserva liveness para permitir QR, /ready conserva la comprobación de sincronización. No se modifica Baileys, autenticación, recuperación 500, ACK de status, motores ni CI de #31. El primer despliegue con este código aún puede recibir 405; en el siguiente reinicio, si se confirmó la revisión y el volumen conserva el archivo, el log indica que se recuperó del volumen. Revisar ambas secuencias y #ping. No se promete evitar revocaciones legítimas de WhatsApp o desconexiones externas.

### Consolidación operativa (PR #33)
- Dos colas independientes: multimedia conserva MAX_MEDIA_JOBS y 12 pendientes, espera máxima 180 s; ligeros (ping, menú, stats, tasas) 4 activos, 12 pendientes, espera máxima 30 s. FIFO dentro de cada cola; saturación y caducidad informan al usuario. Al cerrar socket se descartan pendientes de esa generación; al apagar se cierran ambas colas antes del cierre de WhatsApp. Los trabajos activos no se interrumpen artificialmente ni se reenvían; pueden finalizar con error si pierden el socket. No es una cuota por usuario ni una garantía de latencia.
- Cada cinco minutos: resumen de RSS, heap, external, CPU Node (100% equivale a un núcleo, puede superar 100), uptime, procesos directos activos iniciados por run, colas, temporales y espacio libre del sistema de archivos. Solo logs agregados; no añade endpoint ni registra JID, archivos o credenciales. CPU/RAM de procesos hijos no se incluyen en las métricas Node; contrastar con Railway. Aviso de espacio libre bajo 512 MiB, no límite de disco ni reinicio automático.
- TEMP_DIR no puede coincidir, contener ni estar dentro de AUTH_DIR, incluidas rutas resueltas por enlaces. Cada trabajo conserva su mkdtemp independiente. Si falla una limpieza, conserva el resultado/error original y reintenta hasta 64 rutas propias registradas en memoria, sin escanear ni borrar sesiones o directorios de otros procesos. No elimina residuos de ejecuciones anteriores; revisar manualmente si TEMP_DIR es persistente. No usar volumen de sesión para temporales. El límite de salida de subprocesos se aplica a bytes y se decodifica UTF-8 al final; no se crea un proceso si su señal ya está cancelada. Los tiempos y grupos de procesos existentes no cambian.
- #stats mantiene hasta 10.000 identificadores únicos por proceso; si se supera, indica ≥ 10.000; el conteo de comandos sigue completo. No persiste identificadores nuevos.
- Mantener un solo contenedor, AUTH_DIR, Baileys rc14, revisión confirmada, ACK, recuperación 405/500, Docker y railway.toml del PR #32. No logout, migración de credenciales ni cambios de motores. No activar reinicios por métricas. Validar en CI y después en Railway: reinicio con misma sesión, #ping durante multimedia, comandos simultáneos, stickers/audio, descargas, documentos y logs de cinco minutos. Observar consumo del contenedor durante varios días. La sesión no puede garantizarse frente a cambios de WhatsApp, fallos de disco, OOM, SIGKILL o fallos no reproducidos; rollback al PR #32 con el mismo volumen si aparece una regresión.

### Autorización de estadísticas (PR #34)
Configurar BOT_OWNER_JID en Variables del servicio de Railway, con el teléfono internacional del creador (código de país, sin espacios ni guiones, + opcional). También se admite el JID PN o LID explícito ya configurado. #stats y #stats reset verifican el remitente real, no el grupo ni contenido citado. Si el mensaje solo contiene LID y el propietario está configurado por teléfono, se consulta únicamente la correspondencia inversa local de Baileys rc14 (signalRepository.lidMapping.getPNForLID); no se hacen consultas de red ni se adivina el teléfono a partir del LID. Si no existe correspondencia y no llega PN alternativo, el acceso se deniega; un LID conocido y verificado por el operador puede configurarse como alternativa. Sin valor o ante errores de correspondencia, acceso denegado. No se imprime el número ni se modifica la sesión, las colas o los motores. Los mensajes propios siguen excluidos como antes. Probar desde el creador y desde otra cuenta en privado y grupo; tener presente que la respuesta en un grupo es visible a sus miembros.
