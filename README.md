# Notas IA — app de prueba

Copia de prueba del asistente de IA dentro de Notas. Paquete propio
(`com.toby.notas.ia`, nombre **Notas IA**): se instala al lado de la Notas de
Toby y no la pisa, ni comparte datos con ella.

- El botón de la chispa, arriba a la derecha en la nota, abre el asistente.
- Dos formas aprobadas: panel encima de la nota y hoja que sube desde abajo. Se
  cambia en Ajustes → "Asistente de IA".
- Lee las notas que ya están en el teléfono (solo lectura: nunca escribe, nunca
  borra, nunca toca el servidor de notas). Las carpetas "solo en este teléfono"
  quedan fuera.
- La respuesta va corta, en español, y cierra con "De esta nota: …".

El asistente corre en un Worker aparte, en la cuenta de pruebas de Cloudflare
(Workers AI por binding). El token de esa puerta no vive en el repositorio: entra
al compilar desde el secreto `IA_TOKEN`.

Todo compila en GitHub Actions. El APK queda en la rama `apk-prueba` y las
capturas del emulador en `ia-evidencia`.
