// ==========================================
// 1. INDEXEDDB STORAGE (for 288x288 images)
// ==========================================
const DB_NAME = "PokefanGridDB";
const DB_VERSION = 1;
const STORE_BINDERS = "binders";
const CUSTOM_POKEMON_KEY = "pokefan_custom_pokemon_v1";

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_BINDERS)) {
        db.createObjectStore(STORE_BINDERS, { keyPath: "id" });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function dbGetAllBinders() {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BINDERS, "readonly");
    const req = tx.objectStore(STORE_BINDERS).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
}

async function dbSaveBinder(binder) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BINDERS, "readwrite");
    tx.objectStore(STORE_BINDERS).put(binder);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function dbDeleteBinder(id) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_BINDERS, "readwrite");
    tx.objectStore(STORE_BINDERS).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

// ==========================================
// 2. APP STATE & HELPERS
// ==========================================
let binders = [];
let activeBinderId = null;
let selectedSlotForModal = null;
let recoloredCenterCanvas = null;

// Queue for uploaded sprites whose filename isn't XXX.XXX.png
let pendingAskQueue = [];
let currentAskItem = null;
let draggedBinderId = null;
let binderSortAsc = true;

function getCustomPokemon() {
  try {
    return JSON.parse(localStorage.getItem(CUSTOM_POKEMON_KEY) || "[]");
  } catch {
    return [];
  }
}

function saveCustomPokemon(list) {
  localStorage.setItem(CUSTOM_POKEMON_KEY, JSON.stringify(list));
}

function getAllPokemon() {
  return [...PIF_POKEMON, ...getCustomPokemon()].sort((a, b) => a.dex - b.dex);
}

function getPokemonNameByDex(dex) {
  const found = getAllPokemon().find((p) => Number(p.dex) === Number(dex));
  return found ? found.name : `#${dex}`;
}

/**
 * Parses filenames like "1.1.png", "025.094.png", "1.4a.png"
 */
function parseFusionFilename(filename) {
  const match = filename.match(/^(\d+)\.(\d+)(?:[a-zA-Z_-][a-zA-Z0-9_-]*)?\.(png|webp|jpe?g)$/i);
  if (!match) return null;
  return {
    headDex: parseInt(match[1], 10),
    bodyDex: parseInt(match[2], 10)
  };
}

/**
 * Parses typed fusion codes like "1.1" or "25.94"
 */
function parseFusionCodeInput(text) {
  const match = text.trim().match(/^(\d+)\.(\d+)$/);
  if (!match) return null;
  return {
    headDex: parseInt(match[1], 10),
    bodyDex: parseInt(match[2], 10)
  };
}

function getFusionLabel(slotData) {
  if (!slotData) return "";
  if (slotData.customLabel) return slotData.customLabel;
  if (slotData.headDex != null && slotData.bodyDex != null) {
    return `${getPokemonNameByDex(slotData.headDex)}/${getPokemonNameByDex(slotData.bodyDex)}`;
  }
  return "";
}

function slugifyName(name) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function getActiveBinder() {
  return binders.find((b) => b.id === activeBinderId) || null;
}

function showToast(msg) {
  const toast = document.getElementById("toast");
  toast.textContent = msg;
  toast.classList.remove("hidden");
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => toast.classList.add("hidden"), 3200);
}

function hexToRgb(hex) {
  const clean = hex.replace("#", "");
  const num = parseInt(clean, 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255
  };
}

function createTypePill(typeName) {
  const span = document.createElement("span");
  span.className = "type-pill";
  span.textContent = typeName;
  span.style.backgroundColor = TYPE_COLORS[typeName] || "#666";
  return span;
}

// ==========================================
// 3. IMAGE LOADING & 288x288 / OUTLINE LOGIC
// ==========================================
function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = () => resolve({ img, dataUrl: reader.result });
      img.onerror = reject;
      img.src = reader.result;
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

function loadImageFromUrl(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

function upscale96To288(img) {
  const canvas = document.createElement("canvas");
  canvas.width = 288;
  canvas.height = 288;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(img, 0, 0, 288, 288);
  return canvas.toDataURL("image/png");
}

async function processSpriteFile(file) {
  const { img, dataUrl } = await loadImageFromFile(file);
  const allowScale96 = document.getElementById("autoScale96").checked;

  if (img.width === 288 && img.height === 288) {
    return dataUrl;
  }
  if (allowScale96 && img.width === 96 && img.height === 96) {
    return upscale96To288(img);
  }
  throw new Error(
    `"${file.name}" is ${img.width}×${img.height}. Please upload a 288×288 image.`
  );
}

function recolorOutlineToCanvas(img, lineColorHex) {
  const canvas = document.createElement("canvas");
  canvas.width = img.width;
  canvas.height = img.height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0);

  const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const data = imageData.data;
  const { r: lr, g: lg, b: lb } = hexToRgb(lineColorHex);

  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3];
    if (a === 0) continue;

    const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
    if (lum > 240) {
      data[i + 3] = 0;
      continue;
    }

    const darknessAlpha = 1 - lum / 255;
    data[i] = lr;
    data[i + 1] = lg;
    data[i + 2] = lb;
    data[i + 3] = Math.round(a * darknessAlpha);
  }

  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

// ==========================================
// 4. RENDERING
// ==========================================
function sortBindersArray() {
  binders.sort((a, b) => {
    const ao = a.order ?? Number.MAX_SAFE_INTEGER;
    const bo = b.order ?? Number.MAX_SAFE_INTEGER;
    if (ao !== bo) return ao - bo;
    return b.updatedAt - a.updatedAt;
  });
}

async function persistBinderOrder() {
  binders.forEach((b, idx) => {
    b.order = idx;
  });
  await Promise.all(binders.map((b) => dbSaveBinder(b)));
}

function clearDropIndicators() {
  document.querySelectorAll(".binder-card").forEach((el) => {
    el.classList.remove("drop-before", "drop-after");
  });
}

function renderBinderList() {
  const listEl = document.getElementById("binderList");
  listEl.innerHTML = "";

  if (binders.length === 0) {
    listEl.innerHTML = `<p class="hint">No binders yet. Click "+ New Pokémon Binder" above.</p>`;
    return;
  }

  sortBindersArray();

  const searchInput = document.getElementById("binderSearchInput");
  const query = searchInput ? searchInput.value.trim().toLowerCase() : "";

  const filtered = binders.filter((b) => {
    if (!query) return true;
    const paddedDex = String(b.dex).padStart(3, "0");
    return (
      b.pokemonName.toLowerCase().includes(query) ||
      String(b.dex).includes(query) ||
      paddedDex.includes(query)
    );
  });

  if (filtered.length === 0) {
    const emptyMsg = document.createElement("p");
    emptyMsg.className = "hint";
    emptyMsg.textContent = `No binders matching "${query}".`;
    listEl.appendChild(emptyMsg);
    return;
  }

  filtered.forEach((binder) => {
    const card = document.createElement("div");
    card.className = "binder-card" + (binder.id === activeBinderId ? " active" : "");
    card.draggable = true;
    card.dataset.binderId = binder.id;

    const type1Color = TYPE_COLORS[binder.types[0]] || "#777";
    const type2Color = TYPE_COLORS[binder.types[1]] || type1Color;
    card.style.setProperty("--type-1", type1Color);
    if (binder.types[1]) {
      card.style.borderLeft = "none";
      card.style.boxShadow =
        binder.id === activeBinderId
          ? `inset 5px 0 0 ${type1Color}, 0 0 0 1px #ffffff44`
          : `inset 5px 0 0 ${type1Color}`;
      card.style.backgroundImage = `linear-gradient(90deg, ${type1Color}18 0%, ${type2Color}14 40%, transparent 100%)`;
    }

    const filledCount = Object.keys(binder.slots || {}).length;

    card.innerHTML = `
      <div class="binder-card-top">
        <div class="binder-card-title-group">
          <span class="drag-handle" title="Drag to reorder">⋮⋮</span>
          <span class="binder-card-name">#${String(binder.dex).padStart(3, "0")} ${binder.pokemonName}</span>
        </div>
        <span class="binder-card-count">${filledCount}/50</span>
      </div>
      <div class="binder-card-types"></div>
    `;

    const typesWrap = card.querySelector(".binder-card-types");
    binder.types.forEach((t) => typesWrap.appendChild(createTypePill(t)));

    card.addEventListener("click", () => {
      activeBinderId = binder.id;
      renderApp();
    });

    // Drag & drop events
    card.addEventListener("dragstart", (e) => {
      draggedBinderId = binder.id;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", binder.id);
      requestAnimationFrame(() => card.classList.add("dragging"));
    });

    card.addEventListener("dragover", (e) => {
      e.preventDefault();
      if (!draggedBinderId || draggedBinderId === binder.id) return;
      e.dataTransfer.dropEffect = "move";

      const rect = card.getBoundingClientRect();
      const isAfter = e.clientY > rect.top + rect.height / 2;

      clearDropIndicators();
      card.classList.add(isAfter ? "drop-after" : "drop-before");
    });

    card.addEventListener("dragleave", () => {
      card.classList.remove("drop-before", "drop-after");
    });

    card.addEventListener("drop", async (e) => {
      e.preventDefault();
      if (!draggedBinderId || draggedBinderId === binder.id) return;

      const rect = card.getBoundingClientRect();
      const isAfter = e.clientY > rect.top + rect.height / 2;

      const fromIndex = binders.findIndex((b) => b.id === draggedBinderId);
      let toIndex = binders.findIndex((b) => b.id === binder.id);
      if (fromIndex === -1 || toIndex === -1) return;

      const [moved] = binders.splice(fromIndex, 1);
      if (fromIndex < toIndex) toIndex--;
      const insertIndex = isAfter ? toIndex + 1 : toIndex;
      binders.splice(insertIndex, 0, moved);

      clearDropIndicators();
      await persistBinderOrder();
      renderBinderList();
    });

    card.addEventListener("dragend", () => {
      draggedBinderId = null;
      card.classList.remove("dragging");
      clearDropIndicators();
    });

    listEl.appendChild(card);
  });
}

function applyGridCssVariables(settings) {
  const root = document.documentElement;
  root.style.setProperty("--grid-bg", settings.bgColor);
  root.style.setProperty("--grid-header-bg", settings.headerBgColor);
  root.style.setProperty("--grid-border", settings.borderColor);
  root.style.setProperty("--grid-number", settings.numberColor);
}

async function renderCenterArtwork(centerPanel, binder) {
  centerPanel.innerHTML = "";
  recoloredCenterCanvas = null;
  const corsWarning = document.getElementById("corsWarning");
  corsWarning.classList.add("hidden");

  const src = binder.customOutlineDataUrl || binder.outlinePath;
  if (!src) {
    centerPanel.innerHTML = `<div class="center-placeholder">No outline path set</div>`;
    return;
  }

  try {
    const img = await loadImageFromUrl(src);
    try {
      const coloredCanvas = recolorOutlineToCanvas(img, binder.settings.lineColor);
      recoloredCenterCanvas = coloredCanvas;
      centerPanel.appendChild(coloredCanvas);
    } catch (securityErr) {
      corsWarning.classList.remove("hidden");
      const fallbackImg = document.createElement("img");
      fallbackImg.src = src;
      centerPanel.appendChild(fallbackImg);
    }
  } catch {
    centerPanel.innerHTML = `
      <div class="center-placeholder">
        Place black outline at:<br/><code>${binder.outlinePath}</code>
      </div>
    `;
  }
}

function renderGrid(binder) {
  const grid = document.getElementById("pokefanGrid");
  grid.innerHTML = "";

  const centerPanel = document.createElement("div");
  centerPanel.className = "center-panel";
  grid.appendChild(centerPanel);
  renderCenterArtwork(centerPanel, binder);

  for (let i = 1; i <= 50; i++) {
    const slotKey = String(i);
    const slotData = binder.slots[slotKey];
    const fusionLabel = getFusionLabel(slotData);
    const slotNumStr = `${String(i).padStart(2, "0")}.`;

    const cell = document.createElement("div");
    cell.className = "grid-slot";
    cell.title = slotData
      ? `${slotNumStr} ${fusionLabel || "(No fusion name)"} — Click to manage`
      : `Slot ${i}: Empty`;

    const numBar = document.createElement("div");
    numBar.className = "slot-number";

    const idxSpan = document.createElement("span");
    idxSpan.className = "slot-idx";
    idxSpan.textContent = slotNumStr;
    numBar.appendChild(idxSpan);

    if (fusionLabel) {
      const nameSpan = document.createElement("span");
      nameSpan.className = "slot-fusion-name";
      nameSpan.textContent = fusionLabel;
      numBar.appendChild(nameSpan);
    }

    const body = document.createElement("div");
    body.className = "slot-body";

    if (slotData) {
      const img = document.createElement("img");
      img.src = slotData.dataUrl;
      img.alt = fusionLabel || `Slot ${i}`;
      body.appendChild(img);
    }

    cell.appendChild(numBar);
    cell.appendChild(body);

    cell.addEventListener("click", () => {
      if (slotData) {
        openSlotModal(i, slotData);
      } else {
        showToast(`Slot ${String(i).padStart(2, "0")} is empty. Upload a 288×288 image to auto-fill!`);
      }
    });

    grid.appendChild(cell);
  }
}

function renderWorkspace() {
  const binder = getActiveBinder();
  const emptyState = document.getElementById("emptyState");
  const workspace = document.getElementById("workspace");

  if (!binder) {
    emptyState.classList.remove("hidden");
    workspace.classList.add("hidden");
    return;
  }

  emptyState.classList.add("hidden");
  workspace.classList.remove("hidden");

  document.getElementById("activePokemonDex").textContent = `#${String(binder.dex).padStart(3, "0")}`;
  document.getElementById("activePokemonTitle").textContent = binder.pokemonName;

  const typesEl = document.getElementById("activePokemonTypes");
  typesEl.innerHTML = "";
  binder.types.forEach((t) => typesEl.appendChild(createTypePill(t)));

  const count = Object.keys(binder.slots || {}).length;
  document.getElementById("slotCounter").textContent = `${count} / 50 Sprites`;

  document.getElementById("outlinePathInput").value = binder.outlinePath || "";
  document.getElementById("bgColorInput").value = binder.settings.bgColor;
  document.getElementById("headerBgColorInput").value = binder.settings.headerBgColor;
  document.getElementById("lineColorInput").value = binder.settings.lineColor;
  document.getElementById("borderColorInput").value = binder.settings.borderColor;
  document.getElementById("numberColorInput").value = binder.settings.numberColor;

  applyGridCssVariables(binder.settings);
  renderGrid(binder);
}

function renderApp() {
  renderBinderList();
  renderWorkspace();
}

// ==========================================
// 5. BINDER ACTIONS & AUTO-NEXT-SLOT UPLOAD
// ==========================================
async function createBinderForPokemon(pokemon) {
  const primaryColor = TYPE_COLORS[pokemon.types[0]] || "#ff4d1a";
  const secondaryColor = TYPE_COLORS[pokemon.types[1]] || "#f2c94c";
  const imageFile = pokemon.imageFile || `${pokemon.dex}.png`;

  const binder = {
    id: `binder_${pokemon.dex}_${Date.now()}`,
    dex: pokemon.dex,
    pokemonName: pokemon.name,
    types: pokemon.types,
    outlinePath: `pokemonimages/${imageFile}`,
    customOutlineDataUrl: null,
    order: 0,
    settings: {
      bgColor: "#3e3e3e",
      headerBgColor: "#3e3e3e",
      lineColor: primaryColor,
      borderColor: pokemon.types[1] ? secondaryColor : "#f2c94c",
      numberColor: pokemon.types[1] ? secondaryColor : "#f2c94c"
    },
    slots: {},
    updatedAt: Date.now()
  };

  sortBindersArray();
  binders.unshift(binder);
  await persistBinderOrder();
  activeBinderId = binder.id;
  renderApp();
  showToast(`Created ${pokemon.name} binder!`);
}

function getNextEmptySlotNumber(binder) {
  for (let i = 1; i <= 50; i++) {
    if (!binder.slots[String(i)]) return i;
  }
  return null;
}

async function addSpriteToNextSlot(binder, spriteObj) {
  const nextSlot = getNextEmptySlotNumber(binder);
  if (!nextSlot) {
    showToast("This binder already has all 50 slots filled!");
    return false;
  }
  binder.slots[String(nextSlot)] = spriteObj;
  binder.updatedAt = Date.now();
  await dbSaveBinder(binder);
  return nextSlot;
}

function openNextAskFusionModal() {
  const binder = getActiveBinder();
  if (!binder || pendingAskQueue.length === 0) {
    currentAskItem = null;
    document.getElementById("askFusionModal").classList.add("hidden");
    renderApp();
    return;
  }

  const nextSlot = getNextEmptySlotNumber(binder);
  if (!nextSlot) {
    pendingAskQueue = [];
    currentAskItem = null;
    document.getElementById("askFusionModal").classList.add("hidden");
    showToast("This binder already has all 50 slots filled!");
    renderApp();
    return;
  }

  currentAskItem = pendingAskQueue.shift();
  document.getElementById("askFusionPreview").src = currentAskItem.dataUrl;
  document.getElementById("askFusionSubtitle").textContent =
    `"${currentAskItem.name}" doesn't match XXX.XXX.png. Enter its fusion numbers for Slot ${String(nextSlot).padStart(2, "0")}:`;
  document.getElementById("askFusionCodeInput").value = "";
  document.getElementById("askFusionCustomInput").value = "";
  document.getElementById("askFusionResolved").textContent = "";
  document.getElementById("askFusionModal").classList.remove("hidden");
  document.getElementById("askFusionCodeInput").focus();
}

async function handleSpriteUpload(fileList) {
  const binder = getActiveBinder();
  if (!binder) return;

  const files = Array.from(fileList);
  let autoAdded = 0;

  for (const file of files) {
    if (!getNextEmptySlotNumber(binder)) {
      showToast("This binder already has all 50 slots filled!");
      break;
    }

    try {
      const dataUrl = await processSpriteFile(file);
      const parsed = parseFusionFilename(file.name);

      if (parsed) {
        const addedSlot = await addSpriteToNextSlot(binder, {
          dataUrl,
          name: file.name,
          headDex: parsed.headDex,
          bodyDex: parsed.bodyDex,
          customLabel: ""
        });
        if (addedSlot) autoAdded++;
      } else {
        // Queue for user prompt
        pendingAskQueue.push({
          dataUrl,
          name: file.name
        });
      }
    } catch (err) {
      showToast(err.message);
    }
  }

  if (autoAdded > 0) {
    renderApp();
    showToast(`Added ${autoAdded} sprite(s) automatically!`);
  }

  if (pendingAskQueue.length > 0 && !currentAskItem) {
    openNextAskFusionModal();
  }
}

// ==========================================
// 6. EXPORT CHART TO PNG
// ==========================================
async function exportBinderPng() {
  const binder = getActiveBinder();
  if (!binder) return;

  const spriteSize = Number(document.getElementById("exportSizeSelect").value) || 288;
  const scale = spriteSize / 96;
  const headerH = Math.round(14 * scale);
  const border = Math.round(2 * scale);
  const cellW = spriteSize;
  const cellH = headerH + border + spriteSize;

  const totalW = 8 * cellW + 9 * border;
  const totalH = 7 * cellH + 8 * border;

  const canvas = document.createElement("canvas");
  canvas.width = totalW;
  canvas.height = totalH;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = false;

  ctx.fillStyle = binder.settings.borderColor;
  ctx.fillRect(0, 0, totalW, totalH);

  const positions = [];
  for (let r = 0; r < 7; r++) {
    for (let c = 0; c < 8; c++) {
      if (r >= 2 && r <= 4 && c >= 3 && c <= 4) continue;
      positions.push({ r, c });
    }
  }

  for (let i = 0; i < 50; i++) {
    const { r, c } = positions[i];
    const x = border + c * (cellW + border);
    const y = border + r * (cellH + border);
    const slotData = binder.slots[String(i + 1)];

    // Header bar
    ctx.fillStyle = binder.settings.headerBgColor;
    ctx.fillRect(x, y, cellW, headerH);

    // Slot number + fusion name
    const slotNumText = `${String(i + 1).padStart(2, "0")}.`;
    const fusionLabel = getFusionLabel(slotData);
    const fullHeaderText = fusionLabel ? `${slotNumText} ${fusionLabel}` : slotNumText;

    ctx.fillStyle = binder.settings.numberColor;
    ctx.textBaseline = "middle";
    const padX = Math.round(4 * scale);
    const maxTextW = cellW - padX * 2;
    let fontSize = Math.round(9.5 * scale);
    ctx.font = `bold ${fontSize}px "Courier New", monospace`;

    while (fontSize > Math.round(5.5 * scale) && ctx.measureText(fullHeaderText).width > maxTextW) {
      fontSize -= 1;
      ctx.font = `bold ${fontSize}px "Courier New", monospace`;
    }

    ctx.fillText(fullHeaderText, x + padX, y + headerH / 2 + 1, maxTextW);

    // Sprite area
    const bodyY = y + headerH + border;
    ctx.fillStyle = binder.settings.bgColor;
    ctx.fillRect(x, bodyY, cellW, spriteSize);

    if (slotData) {
      const img = await loadImageFromUrl(slotData.dataUrl);
      ctx.drawImage(img, x, bodyY, spriteSize, spriteSize);
    }
  }

  const cx = border + 3 * (cellW + border);
  const cy = border + 2 * (cellH + border);
  const cw = 2 * cellW + border;
  const ch = 3 * cellH + 2 * border;

  ctx.fillStyle = binder.settings.bgColor;
  ctx.fillRect(cx, cy, cw, ch);

  if (recoloredCenterCanvas) {
    const pad = Math.round(8 * scale);
    const availW = cw - pad * 2;
    const availH = ch - pad * 2;
    const ratio = Math.min(availW / recoloredCenterCanvas.width, availH / recoloredCenterCanvas.height);
    const drawW = recoloredCenterCanvas.width * ratio;
    const drawH = recoloredCenterCanvas.height * ratio;
    const dx = cx + (cw - drawW) / 2;
    const dy = cy + (ch - drawH) / 2;
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(recoloredCenterCanvas, dx, dy, drawW, drawH);
  }

  const link = document.createElement("a");
  link.download = `pokefan_${binder.dex}_${slugifyName(binder.pokemonName)}_grid.png`;
  link.href = canvas.toDataURL("image/png");
  link.click();
  showToast("Chart PNG downloaded!");
}

// ==========================================
// 7. MODALS & EVENT LISTENERS
// ==========================================
function populateTypeSelects() {
  const types = Object.keys(TYPE_COLORS);
  const filterSel = document.getElementById("typeFilterSelect");
  const t1Sel = document.getElementById("customType1Select");
  const t2Sel = document.getElementById("customType2Select");

  types.forEach((t) => {
    filterSel.add(new Option(t, t));
    t1Sel.add(new Option(t, t));
    t2Sel.add(new Option(t, t));
  });
}

function renderPokemonPicker() {
  const query = document.getElementById("pokemonSearchInput").value.trim().toLowerCase();
  const typeFilter = document.getElementById("typeFilterSelect").value;
  const grid = document.getElementById("pokemonPickerGrid");
  grid.innerHTML = "";

  const list = getAllPokemon().filter((p) => {
    const matchesText = p.name.toLowerCase().includes(query) || String(p.dex).includes(query);
    const matchesType = !typeFilter || p.types.includes(typeFilter);
    return matchesText && matchesType;
  });

  list.forEach((pokemon) => {
    const card = document.createElement("div");
    card.className = "picker-card";
    card.style.setProperty("--type-1", TYPE_COLORS[pokemon.types[0]] || "#777");

    card.innerHTML = `
      <span class="picker-dex">#${String(pokemon.dex).padStart(3, "0")}</span>
      <span class="picker-name">${pokemon.name}</span>
      <div class="binder-card-types"></div>
    `;
    const typesWrap = card.querySelector(".binder-card-types");
    pokemon.types.forEach((t) => typesWrap.appendChild(createTypePill(t)));

    card.addEventListener("click", async () => {
      document.getElementById("newBinderModal").classList.add("hidden");
      await createBinderForPokemon(pokemon);
    });

    grid.appendChild(card);
  });
}

function openNewBinderModal() {
  document.getElementById("pokemonSearchInput").value = "";
  document.getElementById("typeFilterSelect").value = "";
  renderPokemonPicker();
  document.getElementById("newBinderModal").classList.remove("hidden");
}

function updateResolvedPreview(codeText, previewEl) {
  const parsed = parseFusionCodeInput(codeText);
  if (!parsed) {
    previewEl.textContent = codeText.trim() ? "Format: XXX.XXX (e.g. 1.1)" : "";
    return;
  }
  previewEl.textContent = `→ ${getPokemonNameByDex(parsed.headDex)}/${getPokemonNameByDex(parsed.bodyDex)}`;
}

function openSlotModal(slotNum, slotData) {
  selectedSlotForModal = slotNum;
  document.getElementById("slotModalTitle").textContent = `Slot ${String(slotNum).padStart(2, "0")}`;
  document.getElementById("slotModalPreview").src = slotData.dataUrl;

  const codeStr =
    slotData.headDex != null && slotData.bodyDex != null
      ? `${slotData.headDex}.${slotData.bodyDex}`
      : "";
  document.getElementById("slotCodeInput").value = codeStr;
  document.getElementById("slotCustomLabelInput").value = slotData.customLabel || "";
  updateResolvedPreview(codeStr, document.getElementById("slotResolvedPreview"));

  document.getElementById("slotDetailModal").classList.remove("hidden");
}

async function init() {
  populateTypeSelects();
  binders = await dbGetAllBinders();
  if (binders.length > 0) {
    sortBindersArray();
    activeBinderId = binders[0].id;
  }
  renderApp();

  document.getElementById("newBinderBtn").addEventListener("click", openNewBinderModal);
  document.getElementById("emptyNewBinderBtn").addEventListener("click", openNewBinderModal);
  document.getElementById("closeNewBinderModal").addEventListener("click", () => {
    document.getElementById("newBinderModal").classList.add("hidden");
  });
  document.getElementById("pokemonSearchInput").addEventListener("input", renderPokemonPicker);
  document.getElementById("typeFilterSelect").addEventListener("change", renderPokemonPicker);

  document.getElementById("addCustomPokemonBtn").addEventListener("click", () => {
    document.getElementById("customPokemonModal").classList.remove("hidden");
  });
  document.getElementById("closeCustomPokemonModal").addEventListener("click", () => {
    document.getElementById("customPokemonModal").classList.add("hidden");
  });
  document.getElementById("customPokemonForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const dex = Number(document.getElementById("customDexInput").value);
    const name = document.getElementById("customNameInput").value.trim();
    const t1 = document.getElementById("customType1Select").value;
    const t2 = document.getElementById("customType2Select").value;
    const imgInput = document.getElementById("customImageInput").value.trim();

    const types = t2 && t2 !== t1 ? [t1, t2] : [t1];
    const imageFile = imgInput || `${dex}.png`;

    const customList = getCustomPokemon();
    customList.push({ dex, name, types, imageFile });
    saveCustomPokemon(customList);

    e.target.reset();
    document.getElementById("customPokemonModal").classList.add("hidden");
    renderApp();
    showToast(`${name} (#${dex}) added! Using pokemonimages/${imageFile}.`);
  });

  // Upload sprites
  const uploadInput = document.getElementById("uploadSpriteInput");
  const dropZone = document.getElementById("uploadDropZone");

  uploadInput.addEventListener("change", (e) => {
    if (e.target.files.length) handleSpriteUpload(e.target.files);
    e.target.value = "";
  });

  dropZone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropZone.classList.add("drag-over");
  });
  dropZone.addEventListener("dragleave", () => dropZone.classList.remove("drag-over"));
  dropZone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropZone.classList.remove("drag-over");
    if (e.dataTransfer.files.length) handleSpriteUpload(e.dataTransfer.files);
  });

  // Ask Fusion IDs modal events
  document.getElementById("askFusionCodeInput").addEventListener("input", (e) => {
    updateResolvedPreview(e.target.value, document.getElementById("askFusionResolved"));
  });

  document.getElementById("askFusionForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const binder = getActiveBinder();
    if (!binder || !currentAskItem) return;

    const codeText = document.getElementById("askFusionCodeInput").value.trim();
    const customLabel = document.getElementById("askFusionCustomInput").value.trim();
    const parsed = parseFusionCodeInput(codeText);

    if (!parsed && !customLabel) {
      showToast("Please enter fusion numbers like 1.1 or a custom label.");
      return;
    }

    await addSpriteToNextSlot(binder, {
      dataUrl: currentAskItem.dataUrl,
      name: currentAskItem.name,
      headDex: parsed ? parsed.headDex : null,
      bodyDex: parsed ? parsed.bodyDex : null,
      customLabel
    });

    openNextAskFusionModal();
  });

  document.getElementById("skipAskFusionBtn").addEventListener("click", async () => {
    const binder = getActiveBinder();
    if (binder && currentAskItem) {
      await addSpriteToNextSlot(binder, {
        dataUrl: currentAskItem.dataUrl,
        name: currentAskItem.name,
        headDex: null,
        bodyDex: null,
        customLabel: ""
      });
    }
    openNextAskFusionModal();
  });

  document.getElementById("closeAskFusionModal").addEventListener("click", () => {
    pendingAskQueue = [];
    currentAskItem = null;
    document.getElementById("askFusionModal").classList.add("hidden");
    renderApp();
  });

  // Center outline controls
  document.getElementById("outlinePathInput").addEventListener("change", async (e) => {
    const binder = getActiveBinder();
    if (!binder) return;
    binder.outlinePath = e.target.value.trim();
    binder.customOutlineDataUrl = null;
    binder.updatedAt = Date.now();
    await dbSaveBinder(binder);
    renderGrid(binder);
  });

  document.getElementById("uploadOutlineInput").addEventListener("change", async (e) => {
    const binder = getActiveBinder();
    if (!binder || !e.target.files[0]) return;
    const { dataUrl } = await loadImageFromFile(e.target.files[0]);
    binder.customOutlineDataUrl = dataUrl;
    binder.updatedAt = Date.now();
    await dbSaveBinder(binder);
    renderGrid(binder);
    e.target.value = "";
  });

  document.getElementById("clearCustomOutlineBtn").addEventListener("click", async () => {
    const binder = getActiveBinder();
    if (!binder) return;
    binder.customOutlineDataUrl = null;
    await dbSaveBinder(binder);
    renderGrid(binder);
  });

  const colorBindings = [
    ["bgColorInput", "bgColor"],
    ["headerBgColorInput", "headerBgColor"],
    ["lineColorInput", "lineColor"],
    ["borderColorInput", "borderColor"],
    ["numberColorInput", "numberColor"]
  ];

  colorBindings.forEach(([inputId, settingKey]) => {
    document.getElementById(inputId).addEventListener("input", async (e) => {
      const binder = getActiveBinder();
      if (!binder) return;
      binder.settings[settingKey] = e.target.value;
      applyGridCssVariables(binder.settings);
      if (settingKey === "lineColor") {
        const centerPanel = document.querySelector(".center-panel");
        if (centerPanel) renderCenterArtwork(centerPanel, binder);
      }
      await dbSaveBinder(binder);
    });
  });

  document.getElementById("applyTypeColorsBtn").addEventListener("click", async () => {
    const binder = getActiveBinder();
    if (!binder) return;
    const t1 = TYPE_COLORS[binder.types[0]] || "#ff4d1a";
    const t2 = TYPE_COLORS[binder.types[1]] || t1;
    binder.settings.lineColor = t1;
    binder.settings.borderColor = t2;
    binder.settings.numberColor = t2;
    await dbSaveBinder(binder);
    renderWorkspace();
  });

  document.getElementById("presetDarkBtn").addEventListener("click", async () => {
    const binder = getActiveBinder();
    if (!binder) return;
    binder.settings.bgColor = "#3e3e3e";
    binder.settings.headerBgColor = "#3e3e3e";
    binder.settings.borderColor = "#f2c94c";
    binder.settings.numberColor = "#f2c94c";
    await dbSaveBinder(binder);
    renderWorkspace();
  });

  document.getElementById("presetLightBtn").addEventListener("click", async () => {
    const binder = getActiveBinder();
    if (!binder) return;
    binder.settings.bgColor = "#d3d3d3";
    binder.settings.headerBgColor = "#9f9f9f";
    binder.settings.borderColor = "#000000";
    binder.settings.numberColor = "#000000";
    await dbSaveBinder(binder);
    renderWorkspace();
  });

  // Slot detail modal
  document.getElementById("closeSlotModal").addEventListener("click", () => {
    document.getElementById("slotDetailModal").classList.add("hidden");
  });

  document.getElementById("slotCodeInput").addEventListener("input", (e) => {
    updateResolvedPreview(e.target.value, document.getElementById("slotResolvedPreview"));
  });

  document.getElementById("slotEditForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const binder = getActiveBinder();
    if (!binder || !selectedSlotForModal) return;

    const slot = binder.slots[String(selectedSlotForModal)];
    if (!slot) return;

    const codeText = document.getElementById("slotCodeInput").value.trim();
    const customLabel = document.getElementById("slotCustomLabelInput").value.trim();
    const parsed = codeText ? parseFusionCodeInput(codeText) : null;

    if (codeText && !parsed) {
      showToast("Use XXX.XXX format (e.g. 1.1) or leave blank.");
      return;
    }

    slot.headDex = parsed ? parsed.headDex : null;
    slot.bodyDex = parsed ? parsed.bodyDex : null;
    slot.customLabel = customLabel;
    binder.updatedAt = Date.now();

    await dbSaveBinder(binder);
    document.getElementById("slotDetailModal").classList.add("hidden");
    renderApp();
    showToast("Fusion name updated!");
  });

  document.getElementById("replaceSlotInput").addEventListener("change", async (e) => {
    const binder = getActiveBinder();
    if (!binder || !selectedSlotForModal || !e.target.files[0]) return;
    const file = e.target.files[0];
    try {
      const dataUrl = await processSpriteFile(file);
      const parsed = parseFusionFilename(file.name);
      const existing = binder.slots[String(selectedSlotForModal)] || {};

      binder.slots[String(selectedSlotForModal)] = {
        dataUrl,
        name: file.name,
        headDex: parsed ? parsed.headDex : existing.headDex ?? null,
        bodyDex: parsed ? parsed.bodyDex : existing.bodyDex ?? null,
        customLabel: parsed ? "" : existing.customLabel || ""
      };
      binder.updatedAt = Date.now();
      await dbSaveBinder(binder);
      document.getElementById("slotDetailModal").classList.add("hidden");
      renderApp();
    } catch (err) {
      showToast(err.message);
    }
    e.target.value = "";
  });

  document.getElementById("removeSlotBtn").addEventListener("click", async () => {
    const binder = getActiveBinder();
    if (!binder || !selectedSlotForModal) return;
    delete binder.slots[String(selectedSlotForModal)];
    binder.updatedAt = Date.now();
    await dbSaveBinder(binder);
    document.getElementById("slotDetailModal").classList.add("hidden");
    renderApp();
  });

  document.getElementById("deleteBinderBtn").addEventListener("click", async () => {
    const binder = getActiveBinder();
    if (!binder) return;
    if (!confirm(`Delete the ${binder.pokemonName} binder and its sprites?`)) return;
    await dbDeleteBinder(binder.id);
    binders = binders.filter((b) => b.id !== binder.id);
    await persistBinderOrder();
    activeBinderId = binders[0]?.id || null;
    renderApp();
  });

  document.getElementById("binderSearchInput").addEventListener("input", renderBinderList);

  document.getElementById("orderBindersByNumBtn").addEventListener("click", async () => {
    if (binders.length === 0) return;

    binders.sort((a, b) => {
      const diff = binderSortAsc ? a.dex - b.dex : b.dex - a.dex;
      return diff !== 0 ? diff : a.pokemonName.localeCompare(b.pokemonName);
    });

    await persistBinderOrder();
    binderSortAsc = !binderSortAsc;

    document.getElementById("orderBindersByNumBtn").textContent = binderSortAsc
      ? "Order by # ↑"
      : "Order by # ↓";

    renderBinderList();
    showToast(`Binders ordered by number (${binderSortAsc ? "descending" : "ascending"})!`);
  });

  document.getElementById("exportPngBtn").addEventListener("click", exportBinderPng);
}

init();