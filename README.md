# MenorPrecio — MVP inicial

## Qué hace
- Busca productos importados por nombre, marca, modelo o EAN.
- Importa catálogos CSV desde el navegador.
- Agrupa por EAN; si falta, usa marca + modelo.
- Ordena ofertas por precio + envío cuando el envío está informado.
- Muestra métricas de productos, ofertas y tiendas.

## Cómo probarlo
1. Abre `index.html` en un navegador moderno.
2. Pulsa **Cargar catálogo de prueba** para ver el comparador.
3. Prueba búsquedas como `iPhone`, `Samsung` o `Galaxy`.
4. Usa **Importar catálogo CSV** para cargar otro archivo.
5. La plantilla `catalogo-ejemplo.csv` muestra el formato esperado.

## Columnas CSV
`ean, brand, model, title, store, price, shipping, url, updated_at`

Una fila representa una oferta de una tienda. `store`, `title` y `price` son obligatorios.
Para el precio final, `shipping` debe contener un importe numérico. Si no se conoce, dejarlo vacío (el MVP lo trata como 0; antes de usar datos reales habrá que cambiarlo para distinguir envío desconocido de envío gratis).

## Límites deliberados
- No consulta tiendas ni APIs.
- Los datos de demostración son ficticios.
- No tiene backend, usuarios, alertas, historial persistente ni afiliación.
- La agrupación sin EAN es provisional y requiere revisión para evitar mezclar variantes.
- No está publicado en Internet.

## Siguiente desarrollo
1. Distinguir envío gratis de envío desconocido.
2. Añadir importadores específicos para cada formato de feed autorizado.
3. Añadir validación de variantes, disponibilidad y fechas.
4. Persistir catálogo e histórico en un backend gratuito con límites conocidos.
