#!/bin/bash
# Prueba del asistente de IA en el emulador: nota nueva, chispa, pregunta y
# respuesta. Deja las capturas y el registro en evidencia/.
set -uo pipefail
APP="${APP_ID:-com.toby.notas.ia}"
EV="${EVIDENCIA:-evidencia}"
mkdir -p "$EV"
anota() { echo "$*" | tee -a "$EV/registro.txt"; }
cap() { adb exec-out screencap -p > "$EV/$1.png" 2>/dev/null; anota "captura $1 ($(stat -c%s "$EV/$1.png" 2>/dev/null || echo 0) bytes)"; }
anota "arranca $(date -u)"
adb wait-for-device
adb shell settings put global window_animation_scale 0 > /dev/null 2>&1
adb shell settings put global transition_animation_scale 0 > /dev/null 2>&1
adb shell settings put global animator_duration_scale 0 > /dev/null 2>&1
adb shell settings put global hide_error_dialogs 1 > /dev/null 2>&1
if ! adb install -r apk/notas-ia-emulador.apk; then anota "no se pudo instalar"; exit 1; fi
# Audio de prueba para el microfono: una pregunta dicha en espanol. La carpeta
# de la app no existe hasta que la app corre, asi que se crea antes.
adb shell mkdir -p /sdcard/Android/data/com.toby.notas.ia/files > /dev/null 2>&1 || true
adb push ci/audio/pregunta-voz.mp3 /sdcard/Android/data/com.toby.notas.ia/files/nota-prueba 2>&1 | tee -a "$EV/registro.txt" || true
TAM=$(adb shell stat -c %s /sdcard/Android/data/com.toby.notas.ia/files/nota-prueba 2>/dev/null | tr -d '\r')
anota "audio de prueba en el telefono: ${TAM:-0} bytes"
adb logcat -c > /dev/null 2>&1 || true
SOLO="${SOLO:-}"
corre() { [ -z "$SOLO" ] || [ "$SOLO" = "$1" ]; }
if corre panel && ( cd "$EV" && MAESTRO_CLI_NO_ANALYTICS=1 timeout 480 maestro test ../flujos/ia-panel.yaml ) > "$EV/maestro-panel.log" 2>&1; then
  anota "FLUJO PANEL OK"
else
  anota "FLUJO PANEL FALLO"
fi
if corre hoja && ( cd "$EV" && MAESTRO_CLI_NO_ANALYTICS=1 timeout 300 maestro test ../flujos/ia-hoja.yaml ) > "$EV/maestro-hoja.log" 2>&1; then
  anota "FLUJO HOJA OK"
else
  anota "FLUJO HOJA FALLO"
fi
if corre voz && ( cd "$EV" && MAESTRO_CLI_NO_ANALYTICS=1 timeout 300 maestro test ../flujos/ia-voz.yaml ) > "$EV/maestro-voz.log" 2>&1; then
  anota "FLUJO VOZ OK"
else
  anota "FLUJO VOZ FALLO"
fi
tail -c 4000 "$EV/maestro-voz.log" >> "$EV/registro.txt" 2>/dev/null || true
if corre accion && ( cd "$EV" && MAESTRO_CLI_NO_ANALYTICS=1 timeout 300 maestro test ../flujos/ia-accion.yaml ) > "$EV/maestro-accion.log" 2>&1; then
  anota "FLUJO ACCION OK"
else
  anota "FLUJO ACCION FALLO"
fi
tail -c 3000 "$EV/maestro-accion.log" >> "$EV/registro.txt" 2>/dev/null || true
if corre abrir && ( cd "$EV" && MAESTRO_CLI_NO_ANALYTICS=1 timeout 300 maestro test ../flujos/ia-abrir.yaml ) > "$EV/maestro-abrir.log" 2>&1; then
  anota "FLUJO ABRIR OK"
else
  anota "FLUJO ABRIR FALLO"
fi
tail -c 3000 "$EV/maestro-abrir.log" >> "$EV/registro.txt" 2>/dev/null || true
tail -c 4000 "$EV/maestro-panel.log" >> "$EV/registro.txt" 2>/dev/null || true
tail -c 4000 "$EV/maestro-hoja.log" >> "$EV/registro.txt" 2>/dev/null || true
find "$HOME/.maestro/tests" -name '*.png' -newermt '-40 minutes' -exec cp {} "$EV"/ \; 2>/dev/null || true
adb logcat -d 2>/dev/null | grep -aiE "notas|chromium|AudioRecord|WebView" | tail -200 > "$EV/logcat.txt" || true
cap 99-final
anota "contenido: $(ls "$EV" | tr '\n' ' ')"
anota "fin"
