# Notas IA — app de prueba

Copia de prueba del asistente de IA dentro de Notas. Paquete propio
(`com.toby.notas.ia`, nombre **Notas IA**): se instala al lado de la Notas de
Toby y no la pisa.

- El botón de la chispa, arriba a la derecha en la nota, abre el asistente.
- Dos formas aprobadas: panel encima de la nota y hoja que sube desde abajo. Se
  cambia en Ajustes → "Asistente de IA".
- Lee las notas que ya están en el teléfono. Las carpetas "solo en este teléfono"
  quedan fuera y nunca se manda la nota entera: solo los trozos que importan.
- La respuesta va corta, en español, y cierra con "De esta nota: …".
- **Copia de solo lectura:** baja las notas del servidor pero no escribe nada en
  él. Ni subir, ni borrar, ni tocar el meta de la cuenta (`soloLectura` en
  `config.js`; el bloqueo está en `net.fetch`).
- **La clave del asistente no va dentro del APK.** El repositorio es público, así
  que la app la pide una vez (Ajustes → "Clave del asistente") y la guarda en el
  teléfono. El worker la valida en el encabezado `x-token`.
- El asistente contesta y ofrece **recordatorios**. No crea eventos de calendario:
  el calendario va cifrado con la llave del teléfono y el worker no la tiene, así
  que un evento viajaría sin cifrar. Mientras no haya llave, `/crear` responde 409
  `sin_llave` para eventos.

El asistente corre en un Worker aparte, en la cuenta de pruebas de Cloudflare
(Workers AI por binding). Su código está en `worker/notas-ia.mjs`; los secretos
(`IA_TOKEN`, `REC_TOKEN`) viven en el Worker, no en el repositorio.

Todo compila en GitHub Actions. El APK queda en la rama `apk-prueba` y las
capturas del emulador en `ia-evidencia`.
