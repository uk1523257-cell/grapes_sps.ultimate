# GRAPES SPS - Modular Web Telemetry Monitor (HTML / CSS / JS)

## Project Files
1. `index.html`: Clean HTML5 structure for the 4-channel telemetry monitor and PNG archive modals.
2. `style.css`: Modular CSS styling (ICU dark monitor theme, 25% equal row layout, status badges, and modals).
3. `app.js`: JavaScript telemetry engine (Firebase Cloud sync, ESP32 connection status detection, 51 PNG chart generator, IndexedDB local archive, ZIP/CSV export).

## Important Behavior Fix
- When the ESP32 is disconnected and no experiment data exists, all digital displays show `---` with `NO SENSOR SIGNAL — ESP32 DISCONNECTED` and blank waveform canvases (no placeholder numbers).
- Live numbers and moving waveforms appear automatically as soon as your ESP32 pushes telemetry to Firebase or when you test using the `DEMO LIVE` button.