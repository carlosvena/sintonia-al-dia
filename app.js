/* =====================================================================
   Sintonía al Día FM/AM — versión web (PWA)
   Diseñada y desarrollada por Carlos Vena.

   Sin publicidad, sin registro: todo se guarda en localStorage.
   Directorio: Radio Browser (API pública con CORS, sin API key),
   con radios de Argentina priorizadas y filtrado de señales caídas.
   ===================================================================== */

"use strict";

// ---------- Estado ----------
const LS_FAVORITES = "sintonia.favoritos";
const LS_THEME = "sintonia.tema";
const API = "https://de1.api.radio-browser.info/json";

let favorites = JSON.parse(localStorage.getItem(LS_FAVORITES) || "[]");
let current = null;          // emisora activa
let sleepTimer = null;       // { endsAt, timeoutId, fadeId }
let searchAbort = null;

const $ = (id) => document.getElementById(id);
const audio = $("audio");

// =====================================================================
// Reproductor
// =====================================================================
function play(station) {
  current = station;
  audio.src = station.streamUrl;
  audio.volume = 1;
  audio.play().catch(() => setStatus("No se pudo conectar. Reintentando…"));
  renderPlayer();
  renderFavorites();
}

function togglePlay() {
  if (!current) return;
  if (audio.paused) {
    // Radio en vivo: recargamos el stream para no reproducir búfer viejo
    play(current);
  } else {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
    renderPlayer();
  }
}

// Reconexión automática simple ante cortes de red
audio.addEventListener("error", () => {
  if (!current || audio.paused) return;
  setStatus("Reconectando…");
  setTimeout(() => { if (current) play(current); }, 3000);
});
audio.addEventListener("playing", () => setStatus("● En vivo"));
audio.addEventListener("waiting", () => setStatus("Cargando…"));
audio.addEventListener("pause", () => renderPlayer());

function setStatus(text) {
  $("playerStatus").textContent = text;
}

function renderPlayer() {
  const name = $("playerName"), detail = $("playerDetail"),
        logo = $("playerLogo"), fallback = $("playerLogoFallback"),
        btn = $("btnPlay");

  if (!current) {
    name.textContent = "Elegí una radio";
    detail.textContent = "";
    setStatus("");
    logo.hidden = true; fallback.hidden = false;
    btn.textContent = "▶"; btn.classList.remove("playing");
    return;
  }

  name.textContent = current.name;
  const parts = [];
  if (current.frequency) parts.push(current.frequency);
  if (current.location) parts.push(current.location);
  if (current.genre) parts.push(current.genre);
  if (current.bitrateKbps) parts.push(current.bitrateKbps + " kbps");
  detail.textContent = parts.join(" · ");

  if (current.logoUrl) {
    logo.src = current.logoUrl;
    logo.hidden = false; fallback.hidden = true;
    logo.onerror = () => { logo.hidden = true; fallback.hidden = false; };
  } else {
    logo.hidden = true; fallback.hidden = false;
  }

  const playing = !audio.paused;
  btn.textContent = playing ? "■" : "▶";
  btn.classList.toggle("playing", playing);
  if (!playing) setStatus("");
}

$("btnPlay").addEventListener("click", togglePlay);

// =====================================================================
// Mis Radios (favoritos en localStorage, orden del usuario, sin límite)
// =====================================================================
function saveFavorites() {
  localStorage.setItem(LS_FAVORITES, JSON.stringify(favorites));
}

function isFavorite(id) {
  return favorites.some((s) => s.id === id);
}

function toggleFavorite(station) {
  if (isFavorite(station.id)) {
    favorites = favorites.filter((s) => s.id !== station.id);
  } else {
    favorites.push(station); // se agrega al final: respeta el orden de guardado
  }
  saveFavorites();
  renderFavorites();
}

function logoOrFallback(station, cls) {
  if (station.logoUrl) {
    return `<img src="${escapeAttr(station.logoUrl)}" alt="" loading="lazy"
      onerror="this.outerHTML='<div class=&quot;logo-fallback ${cls}&quot;>${escapeHtml(initialOf(station))}</div>'">`;
  }
  return `<div class="logo-fallback ${cls}">${escapeHtml(initialOf(station))}</div>`;
}

function initialOf(s) { return (s.name || "📻").charAt(0).toUpperCase(); }

function renderFavorites() {
  const grid = $("favGrid");
  $("favEmpty").hidden = favorites.length > 0;
  grid.innerHTML = "";
  favorites.forEach((station) => {
    const item = document.createElement("div");
    item.className = "grid-item" + (current && current.id === station.id ? " active" : "");
    item.innerHTML = `
      ${logoOrFallback(station, "")}
      <div class="name">${escapeHtml(station.name)}</div>
      <button class="remove" title="Quitar">✕</button>`;
    item.addEventListener("click", () => play(station));
    item.querySelector(".remove").addEventListener("click", (e) => {
      e.stopPropagation();
      toggleFavorite(station);
    });
    grid.appendChild(item);
  });
}

// =====================================================================
// Explorar: búsqueda en tiempo real con Argentina priorizada
// =====================================================================
function mapStation(raw) {
  // Misma normalización que la app Android (frecuencia detectada del nombre)
  const fmMatch = raw.name.match(/\b(\d{2,3}[.,]\d)\b/);
  const amMatch = raw.name.match(/\bAM\s?(\d{3,4})\b/i);
  return {
    id: raw.stationuuid,
    name: raw.name.trim(),
    streamUrl: raw.url_resolved,
    logoUrl: raw.favicon || "",
    frequency: fmMatch ? "FM " + fmMatch[1].replace(",", ".")
             : amMatch ? "AM " + amMatch[1] : "",
    location: [raw.state, raw.country].filter(Boolean).join(", "),
    country: raw.countrycode || "??",
    genre: (raw.tags || "").split(",")[0]?.trim() || "",
    bitrateKbps: raw.bitrate || 0,
    sortOrder: 0
  };
}

function dedupeAndSort(list) {
  const seen = new Set();
  return list
    .filter((s) => s.lastcheckok === 1 && s.url_resolved && s.name) // señales vivas
    .filter((s) => !seen.has(s.url_resolved) && seen.add(s.url_resolved)) // sin duplicados
    .map(mapStation)
    .sort((a, b) => (b.country === "AR") - (a.country === "AR")); // AR primero
}

async function searchStations(term) {
  if (searchAbort) searchAbort.abort();
  searchAbort = new AbortController();
  const status = $("searchStatus");
  status.hidden = false;
  status.textContent = "Buscando…";
  try {
    const url = term
      ? `${API}/stations/search?name=${encodeURIComponent(term)}&limit=60&hidebroken=true&order=clickcount&reverse=true`
      : `${API}/stations/bycountrycodeexact/AR?limit=60&hidebroken=true&order=clickcount&reverse=true`;
    const res = await fetch(url, { signal: searchAbort.signal });
    const data = await res.json();
    const stations = dedupeAndSort(data);
    renderResults(stations);
    status.hidden = stations.length > 0;
    status.textContent = "Sin resultados. Probá con otro término.";
  } catch (e) {
    if (e.name !== "AbortError") {
      status.hidden = false;
      status.textContent = "Sin conexión con el directorio.";
    }
  }
}

function renderResults(stations) {
  const box = $("searchResults");
  box.innerHTML = "";
  stations.forEach((station) => {
    const row = document.createElement("div");
    row.className = "result-row";
    const detail = [station.frequency, station.location, station.genre,
      station.bitrateKbps ? station.bitrateKbps + " kbps" : ""]
      .filter(Boolean).join(" · ");
    row.innerHTML = `
      ${logoOrFallback(station, "")}
      <div class="result-info">
        <div class="result-name">${escapeHtml(station.name)}</div>
        <div class="result-detail">${escapeHtml(detail)}</div>
      </div>
      <button class="fav-btn ${isFavorite(station.id) ? "on" : ""}">★</button>`;
    row.addEventListener("click", () => play(station));
    row.querySelector(".fav-btn").addEventListener("click", (e) => {
      e.stopPropagation();
      toggleFavorite(station);
      e.target.classList.toggle("on", isFavorite(station.id));
    });
    box.appendChild(row);
  });
}

// Debounce de 400 ms para no saturar la API
let searchDebounce = null;
$("searchInput").addEventListener("input", (e) => {
  clearTimeout(searchDebounce);
  searchDebounce = setTimeout(() => searchStations(e.target.value.trim()), 400);
});

// =====================================================================
// Temporizador de apagado con fade-out de 60 s
// =====================================================================
const dialog = $("timerDialog");

$("btnTimer").addEventListener("click", () => {
  refreshTimerDialog();
  dialog.showModal();
});
$("btnTimerClose").addEventListener("click", () => dialog.close());

document.querySelectorAll("#timerDialog [data-min]").forEach((btn) => {
  btn.addEventListener("click", () => {
    startSleepTimer(parseInt(btn.dataset.min, 10));
    dialog.close();
  });
});

$("btnTimerCancel").addEventListener("click", () => {
  cancelSleepTimer();
  dialog.close();
});

function startSleepTimer(minutes) {
  cancelSleepTimer();
  const totalMs = minutes * 60000;
  const fadeMs = 60000; // último minuto: bajada de volumen gradual
  const endsAt = Date.now() + totalMs;

  const timeoutId = setTimeout(() => {
    // Fade-out suave para no despertar al usuario
    const steps = 60;
    let step = 0;
    const startVol = audio.volume;
    const fadeId = setInterval(() => {
      step++;
      audio.volume = Math.max(0, startVol * (1 - step / steps));
      if (step >= steps) {
        clearInterval(fadeId);
        audio.pause();
        audio.volume = 1;
        sleepTimer = null;
        $("btnTimer").classList.remove("active");
        renderPlayer();
      }
    }, fadeMs / steps);
    sleepTimer.fadeId = fadeId;
  }, Math.max(0, totalMs - fadeMs));

  sleepTimer = { endsAt, timeoutId, fadeId: null };
  $("btnTimer").classList.add("active");
}

function cancelSleepTimer() {
  if (!sleepTimer) return;
  clearTimeout(sleepTimer.timeoutId);
  if (sleepTimer.fadeId) clearInterval(sleepTimer.fadeId);
  audio.volume = 1;
  sleepTimer = null;
  $("btnTimer").classList.remove("active");
}

function refreshTimerDialog() {
  const status = $("timerStatus"), cancel = $("btnTimerCancel");
  if (sleepTimer) {
    const hora = new Date(sleepTimer.endsAt)
      .toLocaleTimeString("es-AR", { hour: "2-digit", minute: "2-digit" });
    status.textContent = `La radio se apagará a las ${hora} (con bajada de volumen suave).`;
    status.hidden = false;
    cancel.hidden = false;
  } else {
    status.hidden = true;
    cancel.hidden = true;
  }
}

// =====================================================================
// Backup .json (compatible con la app Android)
// =====================================================================
$("btnExport").addEventListener("click", () => {
  const payload = JSON.stringify({
    app: "Sintonía al Día FM/AM",
    author: "Carlos Vena",
    version: 1,
    stations: favorites
  }, null, 2);
  const blob = new Blob([payload], { type: "application/json" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "sintonia-al-dia-favoritos.json";
  a.click();
  URL.revokeObjectURL(a.href);
});

$("btnImport").addEventListener("click", () => $("fileImport").click());
$("fileImport").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  if (!file) return;
  try {
    const data = JSON.parse(await file.text());
    const stations = Array.isArray(data.stations) ? data.stations : [];
    // Deduplicación por URL de stream, orden del backup preservado
    const seen = new Set();
    favorites = stations.filter((s) =>
      s && s.streamUrl && !seen.has(s.streamUrl) && seen.add(s.streamUrl));
    saveFavorites();
    renderFavorites();
    alert(`Backup importado: ${favorites.length} radios`);
  } catch {
    alert("El archivo no es un backup válido.");
  }
  e.target.value = "";
});

// =====================================================================
// Tema claro / oscuro (oscuro por defecto)
// =====================================================================
if (localStorage.getItem(LS_THEME) === "light") document.body.classList.add("light");
$("btnTheme").addEventListener("click", () => {
  document.body.classList.toggle("light");
  localStorage.setItem(LS_THEME,
    document.body.classList.contains("light") ? "light" : "dark");
});

// =====================================================================
// Navegación de pestañas
// =====================================================================
document.querySelectorAll(".tabbtn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tabbtn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
    btn.classList.add("active");
    $("tab-" + btn.dataset.tab).classList.add("active");
    // Al entrar a Explorar sin búsqueda previa: top de Argentina
    if (btn.dataset.tab === "explorar" && !$("searchResults").children.length) {
      searchStations("");
    }
  });
});

// ---------- Utilidades ----------
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function escapeAttr(s) { return escapeHtml(s); }

// ---------- Media Session: controles del sistema / pantalla bloqueada ----------
if ("mediaSession" in navigator) {
  audio.addEventListener("playing", () => {
    if (!current) return;
    navigator.mediaSession.metadata = new MediaMetadata({
      title: current.name,
      artist: [current.frequency, current.location].filter(Boolean).join(" · "),
      artwork: current.logoUrl ? [{ src: current.logoUrl }] : []
    });
  });
  navigator.mediaSession.setActionHandler("play", () => togglePlay());
  navigator.mediaSession.setActionHandler("pause", () => togglePlay());
  navigator.mediaSession.setActionHandler("stop", () => togglePlay());
}

// ---------- Arranque ----------
renderFavorites();
renderPlayer();
