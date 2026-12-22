# MenorPrecio

Comparador estático para España. La web y sus importadores funcionan en el navegador, sin servicios externos ni dependencias comerciales.

La portada presenta el comparador, su propuesta, las categorías previstas y la fase progresiva de incorporación de catálogos. La búsqueda y el importador CSV conservan su funcionamiento actual; pegar una URL sirve para buscar coincidencias en el catálogo, no para consultar una tienda ni extraer su precio. El módulo de catálogo incorpora además lectura e importación programática de CSV, JSON y XML, sin cambios en la interfaz.

## Importación

El usuario puede cargar CSV desde **Importar catálogo CSV**. La selección de adaptador puede ser automática o explícita desde el módulo de importación:

El control **Diagnosticar CSV** analiza por separado un archivo local antes de importarlo. Devuelve `Compatible`, `Compatible con ajustes` o `No compatible`, indica delimitador y codificación, columnas reconocidas/desconocidas, presencia de campos, filas con errores y adaptaciones sugeridas. No llama al importador, no añade ofertas al catálogo ni muestra valores o URLs del archivo. La estimación aplica las opciones actuales de moneda EUR y tienda de origen. Un archivo sintácticamente válido pero truncado entre filas no se puede detectar sin metadatos de origen.

- `generic`: encabezados canónicos y alias habituales.
- `awin`: campos de producto de Awin como `product_id`, `product_name`, `deep_link`, `price`, `delcost`, `image_url` e `instock`.
- `tradedoubler`: alias como `id`, `name`, `productURL`, `imageURL`, `shippingCost`, `programName` y `modified`.
- `admitad`: alias preparados como `offer_id`, `picture`/`photo`, `vendor`, `available` y `currencyId`; cada feed concreto debe revisarse con el diagnóstico antes de importar.

Los feeds reales dependen del anunciante, de su selección de columnas y de su configuración de exportación. Los adaptadores cubren encabezados habituales, no garantizan la importación de todo CSV posible. Para un formato no reconocido se puede añadir un mapeo pequeño en `js/catalog/adapters.js`; conviene confirmar sus encabezados con el archivo concreto. La arquitectura ya incluye adaptadores separados y un contrato común; Awin `currency`/`delcost` y TradeDoubler `sourceProductId`/`productImage.url`/`shippingCost`/`modified` se normalizan a ese contrato. Las pruebas usan CSV de demostración ficticios con esos encabezados, no feeds reales.

Los adaptadores comparten el mismo contrato canónico y están registrados mediante detección de encabezados más listas de alias en `js/catalog/adapters.js`. Añadir otra red consiste en sumar un mapa de campos y una regla de detección; el parser, las validaciones, el deduplicado y la interfaz no necesitan reescritura. Las pruebas actuales usan fixtures ficticios que cubren formas CSV documentadas para ambas redes.

MenorPrecio admite exclusivamente ofertas en **EUR (€)**. Las ofertas en USD, GBP u otra moneda, y las que tengan una moneda ambigua o contradictoria, se descartan con motivo y no aparecen en los resultados. Si el CSV no trae moneda, se rechaza por defecto: quien importa debe seleccionar **Confirmar EUR (€)** solo cuando conozca que el feed o programa está configurado en euros. Esta confirmación no permite importar una moneda extranjera declarada ni un símbolo de precio contradictorio. Awin puede usar la moneda configurada en el programa cuando el campo de moneda está vacío; TradeDoubler también puede entregar el precio en la moneda de su programa de afiliación, así que hay que verificar la configuración antes de confirmar EUR.

El importador devuelve un DTO con `schemaVersion: 1`. Las ofertas mantienen los campos normalizados existentes y añaden claves deterministas de identidad:

`source, sourceProductId, sourceProgramId, sourceCatalogId, title, brand, model, gtin, variant, price, currency, shipping, shippingStatus, availability, image, store, storeKey, url, updatedAt, productKey, catalogItemKey`

- Los GTIN/EAN/UPC se validan con dígito de control antes de usarlos para agrupar.
- Sin GTIN válido, la identidad usa marca, modelo y variante/título completos. Esto prioriza mantener variantes separadas frente a unir nombres parecidos.
- El envío vacío, inválido o negativo es desconocido (`null`). Solo un 0 o un valor explícito como `gratis`/`free` produce envío gratis.
- El total solo se calcula con precio y envío conocidos.
- Disponibilidad ausente permanece `unknown`; no se infiere que haya stock.
- Los precios se formatean con convención española y dos decimales, por ejemplo `1.299,99 €`.
- Un símbolo `$` o `¥` sin código inequívoco se rechaza; una moneda declarada que contradiga el precio o el envío también se rechaza.
- `productKey` conserva la identidad de producto y variante actual. `storeKey` normaliza el nombre exacto de tienda, sin coincidencias difusas ni alias inferidos.
- `catalogItemKey` separa los ID externos por red, tienda, programa y catálogo. Solo se emite como identidad persistente cuando se proporcionan ambos ámbitos, `sourceProgramId` y `sourceCatalogId`. Si falta alguno, el ID externo se conserva como dato, pero no se usa como clave persistente de deduplicación; se recurre a la URL o a la identidad del producto. Los adaptadores actuales no conocen esos ámbitos de forma fiable.
- Los alias de tienda se aplican solo mediante pares revisados enviados en `verifiedStoreAliases`. No hay alias predeterminados ni fusiones por similitud.
- Si un ID externo con ámbito completo reaparece asociado a un GTIN o atributos estructurados incompatibles, se devuelve en `identityConflicts`, se rechaza la fila entrante y se conserva la identidad previa. El motivo de rechazo es genérico (`fila N: conflicto de identidad con un registro anterior; se conservó la identidad anterior`) y no reproduce el ID externo ni valores del catálogo; el detalle estructurado de ambos registros sigue disponible en `identityConflicts`.
- Se detectan filas repetidas por identidad de artículo externo, por URL o por clave de oferta. Al reimportar el mismo ámbito e ID se sustituye su valor anterior, de modo que la importación es idempotente y admite actualizaciones.
- Filas inválidas se omiten con el número y motivo para poder revisar el catálogo.

## Importación multiformato (CSV, JSON y XML)

`js/catalog/importer.js` expone `importCatalogText(text, options)` e `importCatalogBuffer(buffer, options)` para importar catálogos CSV, JSON o XML. La interfaz actual sigue usando la importación CSV; estas funciones son la API programática multiformato y no descargan feeds ni añaden conectores de red.

- El formato se detecta por el contenido, no por la extensión del archivo. Se admiten CSV, JSON y XML; JSONL/NDJSON, ZIP/GZIP, UTF-16/UTF-32, binarios y XML con `DOCTYPE` o entidades no admitidas se rechazan con `CatalogFormatError` (`js/catalog/errors.js`), que incluye `code` y `format`.
- La lectura se apoya en `readCatalogText()` y `readCatalogBuffer()` de `js/catalog/format.js`, y el mapeo en los perfiles declarativos versionados de `js/catalog/profiles.js`. Los perfiles integrados son `generico-csv`, `awin-csv`, `tradedoubler-csv`, `admitad-csv`, `generico-json` y `generico-xml`. Los perfiles JSON y XML son genéricos y no reproducen la estructura de ningún proveedor concreto.
- Opciones de lectura: `format` (`"auto"`, `"csv"`, `"json"` o `"xml"`), `profile` (`"auto"` o id de perfil, por ejemplo `"generico-json"`), `source` (`"auto"`, `"generic"`, `"awin"`, `"tradedoubler"` o `"admitad"`), `recordsPath` y `delimiter` (solo CSV). `limits` admite `maxBytes`, `maxCharacters`, `maxDepth`, `maxNodes` y `maxRecords`; por defecto son 50 MB, 50 millones de caracteres, profundidad 64, 1.000.000 nodos y 200.000 registros.
- Un `profile` explícito distinto de `"auto"` tiene prioridad. Si `profile` es `"auto"` y `source` es explícito, ese origen selecciona el perfil; en otro caso se detecta por cabeceras en CSV o se usa el perfil de respaldo del formato en JSON/XML. El `source` del perfil resuelto es el que se aplica a las ofertas y a la identidad.
- En JSON se selecciona el array raíz o la ruta indicada en `recordsPath`; el perfil `generico-json` usa `"$"`. En XML, `generico-xml` usa la ruta `"catalogo.producto"` salvo que se indique otra. En CSV se puede forzar `delimiter` con los separadores admitidos por el lector CSV.
- Se aceptan además las opciones de importación existentes: `defaultCurrency`, `storeFallback`, `sourceProgramId`, `sourceCatalogId`, `feedMode`, `deletions`, `snapshotIntegrity`, `verifiedStoreAliases`, el estado previo (`existing`, `existingCatalogItems`, `existingPriceObservations`, `existingCatalogImports`), `observedAt`, `observationIdFactory`, `catalogImportId`, `importStartedAt` e `importCompletedAt`.
- Los registros se mapean con `mapCatalogRecord()` y se importan mediante `importMappedRecords()` y `canonicalMappedOffer()`. Por tanto, la validación de moneda, tienda, precio y envío, la identidad, el deduplicado, el historial y la conciliación son las mismas que en CSV. El formato y el perfil no forman parte de la identidad: los mismos datos de producto, tienda, URL/ID y ámbitos producen las mismas claves en CSV, JSON y XML.
- Un archivo malformado o fuera de límites se rechaza antes de importar y no modifica el estado. Las filas inválidas se omiten individualmente como `fila N: motivo`; los conflictos de identidad usan un motivo genérico sin IDs ni valores y el código de una moneda no admitida es el único dato de fila que se conserva en los motivos por compatibilidad con el contrato existente.
- El DTO mantiene `schemaVersion: 1` y las claves existentes. Las nuevas API añaden metadatos opcionales `format` y `profile: { id, version }`; `importCatalogCSV()` e `importCatalogRows()` conservan exactamente su forma anterior. No se modifica el esquema de persistencia ni IndexedDB.

## Diagnóstico multiformato

`js/catalog/diagnostics.js` mantiene `diagnoseCatalogCSV()` y `diagnoseCatalogCSVBuffer()` sin cambios y añade `diagnoseCatalogText(text, options)` y `diagnoseCatalogBuffer(buffer, options)`. El diagnóstico CSV heredado sigue rechazando JSON, XML y ZIP; el nuevo diagnóstico multiformato es una API separada.

El diagnóstico multiformato no llama al importador, no crea ofertas ni modifica estado. Comparte con el importador el motor de lectura y mapeo (`js/catalog/engine.js`), la validación canónica (`validateMappedRecord()` en `js/catalog/validation.js`) y la construcción de ofertas e identidad (`canonicalMappedOffer()` y `findIdentityConflict()`). Acepta las mismas opciones de lectura (`format`, `profile`, `source`, `recordsPath`, `delimiter`, `limits`), de estimación (`defaultCurrency`, `storeFallback`) y de identidad (`sourceProgramId`, `sourceCatalogId`, `verifiedStoreAliases`); opcionalmente admite `existing` con las ofertas previas para detectar también conflictos contra el catálogo existente. Sin `existing` solo puede comprobar conflictos entre filas del archivo. Las filas en conflicto se informan como errores bloqueantes con su número de fila y el mismo motivo genérico que el importador, sin IDs ni valores, y el archivo deja de declararse `compatible`.

Devuelve `status` y `statusLabel` (`Compatible`, `Compatible con ajustes` o `No compatible`), `format`, `profile`, `source`, `encoding`, `delimiter`, `recordPath`, `headers`, `recognizedHeaders`, `unknownHeaders`, `fields`, `missingFields`, `rowsProcessed`, `validRows`, `rowsWithErrors`, `errors`, `warnings` y `adaptations`. Los bloqueos de archivo llevan `row: null` y los errores de fila incluyen número y motivo. Los motivos de rechazo no reproducen IDs externos, URLs ni valores de filas; la única excepción heredada es el código normalizado de una moneda no admitida (por ejemplo, `USD`), que también aparece en los motivos del importador. El resto del informe solo contiene metadatos, recuentos, motivos y nombres de cabecera o campo. Un archivo sin registros de productos se informa como no compatible.

## Observaciones de precios y envío

Cada importación aceptada añade un `PriceObservation` inmutable, con el precio, disponibilidad, hora de observación, fecha indicada por la fuente y sus `ShippingQuote`. El `CatalogItem.currentObservationId` solo avanza si la observación entrante es más reciente: se compara primero la fecha de origen cuando ambas están disponibles; si ambas faltan, se usa la hora de importación. Una observación antigua se conserva en el historial sin hacer retroceder la oferta vigente.

Cada `ShippingQuote` conserva importe, moneda, destino, método y compra mínima. Si el CSV declara condiciones, el importe queda en la cita con sus condiciones, pero la oferta plana conserva el envío como no calculable porque la interfaz actual no selecciona destino ni método. Un importe de envío desconocido permanece `null`; solo un cero explícito crea una cita gratuita.

El catálogo, los artículos canónicos, las observaciones de precio, las importaciones y los conflictos se guardan en una instantánea versionada de IndexedDB en el navegador actual. No se sincronizan ni se envían a un servidor. Si el navegador bloquea o limpia su almacenamiento, se puede perder esa copia local; exporta y conserva el CSV original como fuente de recuperación. «Vaciar catálogo» elimina también el historial local.

## Conciliación de feeds

`importCatalogCSV()` e `importCatalogRows()` aceptan `feedMode: "delta" | "full_snapshot"`; el valor predeterminado es `delta`, que nunca retira artículos por ausencia. Un delta solo retira IDs incluidos expresamente en `deletions`, y requiere red, programa y catálogo identificados.

Un `full_snapshot` solo retira artículos ausentes si tiene ámbito completo, filas válidas no vacías, ningún rechazo y todos los artículos tienen ID externo. Además, debe pasar `snapshotIntegrity.expectedRowCount` con recuento exacto, o incluir `snapshotIntegrity.complete: true` como confirmación explícita de completitud. Si el número de artículos cae por debajo del 50 % del volumen activo previo, se bloquea por defecto; `allowVolumeDrop: true` permite al llamador aceptar una reducción legítima después de verificarla.

Un `full_snapshot` que queda `blocked` es una operación nula sobre las ofertas y el historial: devuelve `offers: []` y `newObservations: []`, conserva los `catalogItems` y `priceObservations` previos y no retira ni actualiza ofertas parcialmente, aunque el intento queda registrado en `catalogImports` con `importRecord.reconciliationStatus: "blocked"` y los motivos en `reconciliation.reasons`. Un consumidor debe comprobar `reconciliation.status === "applied"` antes de tratar el resultado como snapshot completo válido. Un delta bloqueado por bajas inválidas sigue aplicando sus ofertas válidas y no aplica ninguna retirada; los deltas y `full_snapshot` válidos mantienen su comportamiento.

Las bajas marcan el `CatalogItem` como inactivo, conservan las observaciones y guardan el ID y motivo de importación en el registro `CatalogImport`. La interfaz oculta una oferta solo si no queda un `CatalogItem` activo que la respalde desde otro catálogo. La interfaz actual importa en modo delta; seleccionar snapshots y proporcionar sus metadatos de integridad queda reservado al llamador del importador.

Un CSV que parsea correctamente pero fue truncado en un límite de fila no se puede reconocer solo por su contenido. Para permitir bajas seguras, el llamador debe aportar un recuento esperado fiable o confirmar la completitud tras validar el archivo en origen. El umbral del 50 % protege contra caídas abruptas, pero no sustituye un manifiesto.

## Estructura

- `js/catalog/csv.js`: lectura CSV UTF-8 estricta con BOM, comillas escapadas y delimitadores coma, punto y coma, tabulador o barra vertical.
- `js/catalog/errors.js`: error `CatalogFormatError` con código, formato y localización.
- `js/catalog/limits.js`: límites conservadores de lectura para catálogos locales.
- `js/catalog/path.js`: selección segura de rutas en documentos JSON y XML.
- `js/catalog/json.js`: lectura JSON estricta con rutas de registros y límites de nodos, profundidad y tamaño.
- `js/catalog/xml.js`: lectura XML segura sin `DOCTYPE` ni entidades externas, con atributos, CDATA y elementos repetidos.
- `js/catalog/format.js`: detección de formato por contenido, decodificación UTF-8 estricta y lectura sin mapeo.
- `js/catalog/profiles.js`: perfiles declarativos versionados, detección, registro y mapeo de registros.
- `js/catalog/engine.js`: orquestación de lectura, perfil y mapeo compartida por importador y diagnóstico.
- `js/catalog/validation.js`: validación canónica compartida de registros mapeados.
- `js/catalog/normalize.js`: importes, GTIN, moneda, envío, disponibilidad, URL, fecha e identidad de producto.
- `js/catalog/adapters.js`: fachada CSV heredada respaldada por los perfiles versionados.
- `js/catalog/identity.js`: claves deterministas de producto, tienda, artículo externo y oferta.
- `js/catalog/history.js`: observaciones inmutables de precio, citas de envío y selección de observación vigente.
- `js/catalog/reconciliation.js`: conciliación de deltas y snapshots completos.
- `js/catalog/schema.js`: contrato versionado de los DTO de importación.
- `js/catalog/diagnostics.js`: diagnóstico CSV heredado y diagnóstico multiformato independiente.
- `js/catalog/importer.js`: validación, deduplicación, importación idempotente y API multiformato.
- `js/app.js`: conexión con la interfaz existente.
- `fixtures/`: CSV, JSON y XML de prueba identificados como ficticios.
- `test/`: pruebas automáticas del parser, adaptadores, normalización, identidad, perfiles, lectura multiformato, importación y diagnóstico.

## Pruebas

Requiere Node.js con soporte para ES modules y el test runner integrado; no se instalan paquetes.

```sh
node --test
```

Todos los nombres de productos, tiendas y precios de `catalogo-ejemplo.csv` y `fixtures/` son ficticios. El dígito de control de los GTIN de prueba es válido para probar el validador, pero no representan productos comerciales. Para ver la web local, sírvela por HTTP (los módulos ES del navegador no suelen cargarse desde `file://`), por ejemplo con `python -m http.server 8000`, y abre `http://localhost:8000`.

## Hosting y actualizaciones

GitHub Pages sirve los módulos JavaScript estáticos directamente. La importación manual no necesita backend, CORS ni credenciales y los CSV se procesan en el navegador. La página no descarga feeds desde Awin o TradeDoubler, no consulta tiendas y no expone claves.

Para futuras actualizaciones automáticas, la alternativa gratuita viable es una tarea programada de **GitHub Actions** que descargue feeds autorizados en un runner estándar, ejecute estos mismos adaptadores y genere un JSON estático para Pages. Los tokens o URLs privadas irían en **Actions secrets**, nunca en los archivos publicados. GitHub documenta uso gratuito de runners estándar para repositorios públicos: [billing de GitHub Actions](https://docs.github.com/en/actions/concepts/billing-and-usage). Antes de activarla habrá que concretar feeds autorizados, frecuencia y tratamiento de errores; esta fase no configura ese flujo ni almacena credenciales.

La generación del catálogo debe filtrar filas privadas, limitar los campos publicados y evitar commits si el feed no cambió. Pages publicaría el JSON resultante; no ofrece un proceso backend persistente. Referencias de formato: [campos y formatos CSV de Awin](https://help.awin.com/developers/docs/hosting-feeds) y [CSV y campos de productos de TradeDoubler](https://dev.tradedoubler.com/products/advertiser/).

## Límites

- Los encabezados de feeds pueden variar por comerciante y selección de columnas; los adaptadores son extensibles y deben validarse contra feeds autorizados concretos.
- La interfaz actual no ofrece todavía carga de JSON/XML ni conexión automática a redes de afiliación; la API multiformato está disponible en el módulo de catálogo para integrarla en una fase posterior.
- La lectura multiformato es local y estricta en UTF-8: rechaza ZIP/GZIP, UTF-16/UTF-32, JSONL/NDJSON, binarios, `DOCTYPE` y entidades XML no admitidas, y aplica límites configurables de tamaño, profundidad, nodos y registros.
- Los perfiles JSON y XML integrados son genéricos; no hay perfiles de proveedores concretos sin muestras reales autorizadas.
- La importación desde URL de producto no hace scraping.
- El catálogo se conserva en IndexedDB local; no se sincroniza ni se envía al servidor.
- Con datos incompletos, las ofertas sin precio total conocido se muestran sin participar en la ordenación por total.

## Presentación a tiendas e información legal

- `colabora.html` presenta la propuesta para tiendas españolas. No afirma que haya comercios colaboradores ni publica logotipos o datos de contacto inventados.
- `legal/aviso-legal.html`, `legal/privacidad.html`, `legal/cookies.html` y `legal/condiciones.html` son estructuras editoriales con marcadores pendientes. **No son textos legales definitivos ni una declaración de cumplimiento.** Hay que completar los datos reales del titular y revisar el contenido antes de presentarlo como versión final.
- La aplicación no usa cookies, `localStorage`, `sessionStorage`, analítica, iframes ni scripts externos. Usa IndexedDB para conservar localmente el catálogo y su historial entre sesiones; no se transmite al servidor. Si se importan imágenes remotas, el navegador puede solicitarlas a sus dominios; GitHub Pages y cualquier integración futura deben auditarse por separado.
- La interfaz usa tipografías del sistema y recursos locales; no necesita servicios de pago ni dependencias de terceros.
