# MenorPrecio — prototipo local

## Qué hace

- Busca productos importados por nombre, marca, modelo, EAN o texto de URL.
- Importa catálogos CSV en el navegador; no se envían a ningún servidor.
- Agrupa por EAN y, si falta, por marca y modelo.
- Muestra cada oferta en una tarjeta con producto, envío, total y enlace cuando esos datos están disponibles.
- Ordena primero los totales calculables de menor a mayor. Las ofertas con envío desconocido aparecen después, sin participar en esa clasificación.
- Muestra métricas de productos, ofertas y tiendas.

## Cómo probarlo

1. Abre `index.html` en un navegador moderno.
2. Pulsa **Ver datos de demostración** para cargar ejemplos ficticios.
3. Prueba búsquedas como `iPhone`, `Samsung` o `Galaxy`.
4. Prueba una URL: se buscará como texto en el catálogo, pero no se consultará la tienda.
5. Usa **Importar catálogo CSV** para cargar otro archivo.

## Columnas CSV

`ean, brand, model, title, store, price, shipping, url, updated_at`

Una fila representa una oferta. `store`, `title` y `price` son obligatorios. `shipping` debe contener un importe numérico para que se calcule y ordene el total. Déjalo vacío si es desconocido; escribe `0` solo si el envío es gratis. Un total desconocido nunca se interpreta como precio del producto sin envío.

## Límites

- No consulta tiendas ni APIs y no extrae información de URLs.
- Los datos de demostración son ficticios, incluidos los nombres de tienda.
- No hay backend, usuarios, alertas, historial persistente ni afiliación.
- La agrupación sin EAN es provisional y puede mezclar variantes.
- No está publicado en Internet.

El prototipo funciona localmente y no requiere servicios de pago ni dependencias externas.
