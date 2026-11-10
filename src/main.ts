import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { save, open } from "@tauri-apps/plugin-dialog";
import { readImage } from "@tauri-apps/plugin-clipboard-manager";

// ----------------------------------------------------
// 0. 상수 및 전역 상태 선언
// ----------------------------------------------------
const FAVICON_SIZES = [
  { name: "favicon-16x16.png", size: 16, desc: "Browser tab" },
  { name: "favicon-32x32.png", size: 32, desc: "Desktop icon" },
  { name: "favicon-48x48.png", size: 48, desc: "Windows icon" },
  { name: "apple-touch-icon.png", size: 180, desc: "Apple Touch" },
  { name: "android-chrome-192.png", size: 192, desc: "Android App" },
  { name: "android-chrome-512.png", size: 512, desc: "PWA Splash" },
];

type TabType = "viewer" | "paint" | "resizer" | "compressor" | "remover" | "favicon";
type PaintTool = "pen" | "line" | "arrow" | "rect" | "circle" | "text" | "mosaic" | "crop";

let currentTab: TabType = "viewer";
let originalImg: HTMLImageElement | null = null;
let originalFileBlob: Blob | null = null;
let originalFileSize = 0;
let aspectRatio = 1;

let compressedBlob: Blob | null = null;
let removedBgBlob: Blob | null = null;

// ACDSee 뷰어용 플레이리스트 상태
interface ViewerItem {
  name: string;
  path?: string;
  loadBlob: () => Promise<Blob>;
}
let viewerList: ViewerItem[] = [];
let viewerIdx = 0;
let isViewerZoomed = false;
let isViewerWheelThrottled = false;

// 그림판 상태
let currentPaintTool: PaintTool = "pen";
let paintColor = "#ef4444";
let paintStroke = 4;
let isDrawing = false;
let startX = 0;
let startY = 0;
let paintHistory: ImageData[] = [];
let snapshotBeforeDrag: ImageData | null = null;

// DOM 참조
const emptyDropZone = document.getElementById("emptyDropZone")!;
const activeWorkspace = document.getElementById("activeWorkspace")!;
const hiddenFileInput = document.getElementById("hiddenFileInput") as HTMLInputElement;
const openFileBtn = document.getElementById("openFileBtn")!;
const openFolderBtn = document.getElementById("openFolderBtn")!;
const pasteTriggerBtn = document.getElementById("pasteTriggerBtn")!;

// 뷰어 DOM
const viewerFileName = document.getElementById("viewerFileName")!;
const viewerRes = document.getElementById("viewerRes")!;
const viewerIndex = document.getElementById("viewerIndex")!;
const viewerStage = document.getElementById("viewerStage")!;
const viewerImg = document.getElementById("viewerImg") as HTMLImageElement;
const prevImgBtn = document.getElementById("prevImgBtn")!;
const nextImgBtn = document.getElementById("nextImgBtn")!;
const sendToPaintBtn = document.getElementById("sendToPaintBtn")!;

// 그림판 DOM
const paintCanvas = document.getElementById("paintCanvas") as HTMLCanvasElement;
paintCanvas.style.touchAction = "none";
paintCanvas.setAttribute("draggable", "false");
const paintCtx = paintCanvas.getContext("2d", { willReadFrequently: true })!;
const paintResInfo = document.getElementById("paintResInfo")!;
const textInputWrap = document.getElementById("textInputWrap")!;
const paintTextInput = document.getElementById("paintTextInput") as HTMLInputElement;
const customColorPicker = document.getElementById("customColorPicker") as HTMLInputElement;
const strokeRange = document.getElementById("strokeRange") as HTMLInputElement;
const strokeVal = document.getElementById("strokeVal")!;
const paintUndoBtn = document.getElementById("paintUndoBtn")!;
const paintResetBtn = document.getElementById("paintResetBtn")!;
const applyPaintToOrigBtn = document.getElementById("applyPaintToOrigBtn")!;

// 4대 도구 DOM
const widthInput = document.getElementById("widthInput") as HTMLInputElement;
const heightInput = document.getElementById("heightInput") as HTMLInputElement;
const lockAspect = document.getElementById("lockAspect") as HTMLInputElement;
const resizerCanvas = document.getElementById("resizerCanvas") as HTMLCanvasElement;
const resStats = document.getElementById("resStats")!;

const qualityRange = document.getElementById("qualityRange") as HTMLInputElement;
const qualityVal = document.getElementById("qualityVal")!;
const formatSelect = document.getElementById("formatSelect") as HTMLSelectElement;
const compOrigImg = document.getElementById("compOrigImg") as HTMLImageElement;
const compResultImg = document.getElementById("compResultImg") as HTMLImageElement;
const compSizeText = document.getElementById("compSizeText")!;
const savedPctText = document.getElementById("savedPctText")!;

const remOrigImg = document.getElementById("remOrigImg") as HTMLImageElement;
const remResultImg = document.getElementById("remResultImg") as HTMLImageElement;
const remPlaceholder = document.getElementById("remPlaceholder")!;
const runRemoverBtn = document.getElementById("runRemoverBtn")!;
const loadingOverlay = document.getElementById("loadingOverlay")!;
const loadingStatusText = document.getElementById("loadingStatusText")!;
const progressBar = document.getElementById("progressBar")!;

const faviconGrid = document.getElementById("faviconGrid")!;
const copyMetaBtn = document.getElementById("copyMetaBtn")!;

const saveFileBtn = document.getElementById("saveFileBtn")!;
const copyClipboardBtn = document.getElementById("copyClipboardBtn")!;

// ----------------------------------------------------
// 1. 탭 전환
// ----------------------------------------------------
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const tab = (btn as HTMLElement).dataset.tab as TabType;
    switchTab(tab);
  });
});

function switchTab(tab: TabType) {
  currentTab = tab;
  document.querySelectorAll(".tab-btn").forEach((b) => {
    const isTarget = (b as HTMLElement).dataset.tab === tab;
    b.className = isTarget
      ? "tab-btn px-2.5 py-1.5 rounded-lg text-xs font-bold bg-cyan-950 text-cyan-400 border border-cyan-800 transition"
      : "tab-btn px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-400 hover:text-slate-200 hover:bg-slate-800 transition";
  });

  document.querySelectorAll(".tool-view").forEach((v) => {
    v.classList.add("hidden");
    v.classList.remove("flex");
  });
  document.querySelectorAll(".tool-panel").forEach((p) => p.classList.add("hidden"));

  const activeView = document.getElementById(`view-${tab}`);
  if (activeView) {
    activeView.classList.remove("hidden");
    if (tab !== "favicon") activeView.classList.add("flex");
  }
  document.getElementById(`panel-${tab}`)?.classList.remove("hidden");

  // 탭 전환 시에만 필요한 탭 동기화 (뷰어 스크롤 렉 방지 Lazy Update)
  if (originalImg) {
    if (tab === "paint") {
      initPaintCanvas(originalImg);
    } else if (tab === "resizer") {
      widthInput.value = String(originalImg.width);
      heightInput.value = String(originalImg.height);
      renderResizer();
    } else if (tab === "compressor") {
      compOrigImg.src = viewerImg.src;
      runCompressor();
    } else if (tab === "remover") {
      remOrigImg.src = viewerImg.src;
      remResultImg.classList.add("hidden");
      remPlaceholder.classList.remove("hidden");
    } else if (tab === "favicon") {
      generateFavicons(originalImg);
    }
  }
}

// ----------------------------------------------------
// 2. ACDSee 스타일 빠른 뷰어 (초경량 캐싱 + 프리로딩)
// ----------------------------------------------------
function preloadSiblingImages(centerIdx: number) {
  const offsets = [-2, -1, 1, 2];
  offsets.forEach((offset) => {
    const targetIdx = (centerIdx + offset + viewerList.length) % viewerList.length;
    const target = viewerList[targetIdx];
    if (target?.path) {
      const img = new Image();
      img.src = convertFileSrc(target.path);
    }
  });
}

async function loadSingleFileAndScanFolder(selectedPath: string, autoSwitchToViewer = true) {
  try {
    const siblingPaths = await invoke<string[]>("list_folder_images", { filePath: selectedPath });

    if (siblingPaths && siblingPaths.length > 0) {
      // 자연 정렬 (1, 2, 10)
      siblingPaths.sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }));

      viewerList = siblingPaths.map((p) => {
        const name = p.split(/[\\/]/).pop() || "image.png";
        return {
          name,
          path: p,
          loadBlob: async () => {
            const res = await fetch(convertFileSrc(p));
            return await res.blob();
          },
        };
      });

      const normSelected = selectedPath.replace(/\\/g, "/").toLowerCase();
      const foundIdx = siblingPaths.findIndex((p) => p.replace(/\\/g, "/").toLowerCase() === normSelected);
      viewerIdx = foundIdx >= 0 ? foundIdx : 0;

      if (autoSwitchToViewer) switchTab("viewer");
      await navigateViewer(0);
      return;
    }
  } catch (err) {
    console.warn("폴더 스캔 실패, 단일 파일로 로드:", err);
  }

  const res = await fetch(convertFileSrc(selectedPath));
  const blob = await res.blob();
  const name = selectedPath.split(/[\\/]/).pop() || "image.png";
  if (autoSwitchToViewer) switchTab("viewer");
  loadFromBlob(blob, name, true);
}

async function navigateViewer(delta: number) {
  if (viewerList.length === 0) return;
  viewerIdx = (viewerIdx + delta + viewerList.length) % viewerList.length;
  const item = viewerList[viewerIdx];

  viewerFileName.innerText = item.name;
  viewerIndex.innerText = `${viewerIdx + 1} / ${viewerList.length}`;

  // 드롭존 숨기고 작업 영역 활성화 (필수 표시)
  emptyDropZone.classList.add("hidden");
  activeWorkspace.classList.remove("hidden");

  if (item.path) {
    const srcUrl = convertFileSrc(item.path);
    const img = new Image();
    img.onload = () => {
      viewerImg.src = srcUrl;
      viewerRes.innerText = `${img.width} x ${img.height} px`;
      originalImg = img;
      aspectRatio = img.width / img.height;
    };
    img.src = srcUrl;

    preloadSiblingImages(viewerIdx);
  } else {
    const blob = await item.loadBlob();
    loadFromBlob(blob, item.name, false);
  }
}

viewerStage.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    if (viewerList.length <= 1 || isViewerWheelThrottled) return;

    isViewerWheelThrottled = true;
    navigateViewer(e.deltaY > 0 ? 1 : -1);

    setTimeout(() => {
      isViewerWheelThrottled = false;
    }, 120);
  },
  { passive: false }
);

viewerStage.addEventListener("dblclick", () => {
  isViewerZoomed = !isViewerZoomed;
  viewerImg.style.transform = isViewerZoomed ? "scale(1.85)" : "scale(1)";
});

prevImgBtn.addEventListener("click", () => navigateViewer(-1));
nextImgBtn.addEventListener("click", () => navigateViewer(1));
sendToPaintBtn.addEventListener("click", () => {
  if (originalImg) initPaintCanvas(originalImg);
  switchTab("paint");
});

// ----------------------------------------------------
// 3. 그림판 어노테이션 & 편집기 로직
// ----------------------------------------------------
function initPaintCanvas(img: HTMLImageElement) {
  paintCanvas.width = img.width;
  paintCanvas.height = img.height;
  paintCtx.clearRect(0, 0, img.width, img.height);
  paintCtx.drawImage(img, 0, 0);
  paintHistory = [paintCtx.getImageData(0, 0, img.width, img.height)];
  paintResInfo.innerText = `${img.width} x ${img.height} px`;
}

function pushPaintHistory() {
  if (paintHistory.length >= 20) paintHistory.shift();
  paintHistory.push(paintCtx.getImageData(0, 0, paintCanvas.width, paintCanvas.height));
}

document.querySelectorAll(".ptool-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    currentPaintTool = (btn as HTMLElement).dataset.ptool as PaintTool;
    document.querySelectorAll(".ptool-btn").forEach((b) => {
      const active = (b as HTMLElement).dataset.ptool === currentPaintTool;
      b.className = active
        ? "ptool-btn py-1.5 px-2 bg-cyan-950 text-cyan-400 border border-cyan-800 rounded font-bold text-left"
        : "ptool-btn py-1.5 px-2 bg-slate-950 text-slate-300 border border-slate-800 rounded text-left";
    });
    textInputWrap.classList.toggle("hidden", currentPaintTool !== "text");
  });
});

document.querySelectorAll(".pcolor-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    paintColor = (btn as HTMLElement).dataset.color || "#ef4444";
    customColorPicker.value = paintColor;
    document.querySelectorAll(".pcolor-btn").forEach((b) => b.classList.remove("ring-2", "ring-white"));
    btn.classList.add("ring-2", "ring-white");
  });
});

customColorPicker.addEventListener("input", () => {
  paintColor = customColorPicker.value;
});

strokeRange.addEventListener("input", () => {
  paintStroke = parseInt(strokeRange.value);
  strokeVal.innerText = `${paintStroke}px`;
});

function getCanvasCoords(e: PointerEvent | MouseEvent) {
  const rect = paintCanvas.getBoundingClientRect();
  const scaleX = paintCanvas.width / (rect.width || 1);
  const scaleY = paintCanvas.height / (rect.height || 1);
  return {
    x: (e.clientX - rect.left) * scaleX,
    y: (e.clientY - rect.top) * scaleY,
  };
}

function applyAxisSnap(x1: number, y1: number, x2: number, y2: number, isSnapPressed: boolean, tool: PaintTool) {
  if (!isSnapPressed) return { x: x2, y: y2 };
  const dx = x2 - x1;
  const dy = y2 - y1;

  if (tool === "line" || tool === "arrow") {
    if (Math.abs(dx) >= Math.abs(dy)) {
      return { x: x2, y: y1 };
    } else {
      return { x: x1, y: y2 };
    }
  } else if (tool === "rect" || tool === "circle" || tool === "crop") {
    const size = Math.max(Math.abs(dx), Math.abs(dy));
    return {
      x: x1 + (dx >= 0 ? size : -size),
      y: y1 + (dy >= 0 ? size : -size),
    };
  }
  return { x: x2, y: y2 };
}

paintCanvas.addEventListener("dragstart", (e) => e.preventDefault());

paintCanvas.addEventListener("pointerdown", (e: PointerEvent) => {
  if (!originalImg || e.button !== 0) return;
  e.preventDefault();
  paintCanvas.setPointerCapture(e.pointerId);

  const pos = getCanvasCoords(e);
  startX = pos.x;
  startY = pos.y;

  const scaleFactor = Math.max(1, Math.round(Math.max(paintCanvas.width, paintCanvas.height) / 900));
  const effectiveStroke = paintStroke * scaleFactor;

  if (currentPaintTool === "text") {
    let txt = paintTextInput.value.trim();
    if (!txt) {
      txt = prompt("캔버스에 삽입할 텍스트를 입력하세요:", "강조 텍스트") || "";
      paintTextInput.value = txt;
    }
    if (!txt) return;

    const fontSize = Math.max(20, effectiveStroke * 6);
    paintCtx.font = `bold ${fontSize}px sans-serif`;
    paintCtx.fillStyle = paintColor;
    paintCtx.textBaseline = "top";
    paintCtx.fillText(txt, startX, startY);
    pushPaintHistory();
    return;
  }

  isDrawing = true;
  snapshotBeforeDrag = paintCtx.getImageData(0, 0, paintCanvas.width, paintCanvas.height);

  if (currentPaintTool === "pen") {
    paintCtx.beginPath();
    paintCtx.moveTo(startX, startY);
    paintCtx.lineTo(startX + 0.1, startY + 0.1);
    paintCtx.strokeStyle = paintColor;
    paintCtx.lineWidth = effectiveStroke;
    paintCtx.lineCap = "round";
    paintCtx.lineJoin = "round";
    paintCtx.stroke();
  }
});

paintCanvas.addEventListener("pointermove", (e: PointerEvent) => {
  if (!isDrawing || !snapshotBeforeDrag) return;
  e.preventDefault();
  const rawPos = getCanvasCoords(e);
  const isSnap = e.shiftKey || e.altKey;
  const pos = applyAxisSnap(startX, startY, rawPos.x, rawPos.y, isSnap, currentPaintTool);

  const scaleFactor = Math.max(1, Math.round(Math.max(paintCanvas.width, paintCanvas.height) / 900));
  const effectiveStroke = paintStroke * scaleFactor;

  if (currentPaintTool === "pen") {
    paintCtx.lineTo(rawPos.x, rawPos.y);
    paintCtx.stroke();
    return;
  }

  if (currentPaintTool === "mosaic") {
    const blockSize = Math.max(12, effectiveStroke * 3);
    const bx = Math.max(0, Math.min(paintCanvas.width - 1, Math.floor(rawPos.x / blockSize) * blockSize));
    const by = Math.max(0, Math.min(paintCanvas.height - 1, Math.floor(rawPos.y / blockSize) * blockSize));
    const pixel = paintCtx.getImageData(bx, by, 1, 1).data;
    paintCtx.fillStyle = `rgb(${pixel[0]}, ${pixel[1]}, ${pixel[2]})`;
    paintCtx.fillRect(bx - blockSize / 2, by - blockSize / 2, blockSize * 1.5, blockSize * 1.5);
    return;
  }

  paintCtx.putImageData(snapshotBeforeDrag, 0, 0);
  paintCtx.strokeStyle = paintColor;
  paintCtx.lineWidth = effectiveStroke;
  paintCtx.lineCap = "round";
  paintCtx.lineJoin = "round";

  const w = pos.x - startX;
  const h = pos.y - startY;

  if (currentPaintTool === "line") {
    paintCtx.beginPath();
    paintCtx.moveTo(startX, startY);
    paintCtx.lineTo(pos.x, pos.y);
    paintCtx.stroke();
  } else if (currentPaintTool === "arrow") {
    drawArrow(paintCtx, startX, startY, pos.x, pos.y, effectiveStroke);
  } else if (currentPaintTool === "rect") {
    paintCtx.strokeRect(startX, startY, w, h);
  } else if (currentPaintTool === "circle") {
    paintCtx.beginPath();
    paintCtx.ellipse(startX + w / 2, startY + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
    paintCtx.stroke();
  } else if (currentPaintTool === "crop") {
    paintCtx.save();
    paintCtx.strokeStyle = "#22d3ee";
    paintCtx.lineWidth = Math.max(2, scaleFactor * 2);
    paintCtx.setLineDash([8 * scaleFactor, 6 * scaleFactor]);
    paintCtx.strokeRect(startX, startY, w, h);
    paintCtx.restore();
  }
});

paintCanvas.addEventListener("pointerup", (e: PointerEvent) => {
  if (!isDrawing) return;
  isDrawing = false;
  try {
    paintCanvas.releasePointerCapture(e.pointerId);
  } catch {}

  if (currentPaintTool === "crop" && snapshotBeforeDrag) {
    const rawPos = getCanvasCoords(e);
    const pos = applyAxisSnap(startX, startY, rawPos.x, rawPos.y, e.shiftKey || e.altKey, "crop");
    const cw = Math.abs(pos.x - startX);
    const ch = Math.abs(pos.y - startY);
    const cx = Math.max(0, Math.min(startX, pos.x));
    const cy = Math.max(0, Math.min(startY, pos.y));

    paintCtx.putImageData(snapshotBeforeDrag, 0, 0);
    if (cw > 10 && ch > 10) {
      const cropped = paintCtx.getImageData(cx, cy, cw, ch);
      paintCanvas.width = Math.round(cw);
      paintCanvas.height = Math.round(ch);
      paintCtx.putImageData(cropped, 0, 0);
      paintResInfo.innerText = `${paintCanvas.width} x ${paintCanvas.height} px`;
    }
  }
  pushPaintHistory();
});

function drawArrow(ctx: CanvasRenderingContext2D, x1: number, y1: number, x2: number, y2: number, width: number) {
  const headLen = Math.max(16, width * 4);
  const angle = Math.atan2(y2 - y1, x2 - x1);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(x2, y2);
  ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
  ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
  ctx.closePath();
  ctx.fillStyle = paintColor;
  ctx.fill();
}

paintUndoBtn.addEventListener("click", () => {
  if (paintHistory.length > 1) {
    paintHistory.pop();
    const prev = paintHistory[paintHistory.length - 1];
    paintCanvas.width = prev.width;
    paintCanvas.height = prev.height;
    paintCtx.putImageData(prev, 0, 0);
    paintResInfo.innerText = `${prev.width} x ${prev.height} px`;
  }
});

paintResetBtn.addEventListener("click", () => {
  if (originalImg) initPaintCanvas(originalImg);
});

applyPaintToOrigBtn.addEventListener("click", () => {
  paintCanvas.toBlob((blob) => {
    if (blob) {
      loadFromBlob(blob, "edited-image.png", false);
      alert("편집된 이미지가 원본으로 반영되었습니다! 이제 리사이저/압축기 탭에서도 편집본이 적용됩니다.");
    }
  }, "image/png");
});

// ----------------------------------------------------
// 4. 리사이저 / 압축기 / AI 누끼 / 파비콘
// ----------------------------------------------------
widthInput.addEventListener("input", () => {
  if (lockAspect.checked && originalImg) {
    heightInput.value = String(Math.round(Number(widthInput.value) / aspectRatio));
  }
  renderResizer();
});

heightInput.addEventListener("input", () => {
  if (lockAspect.checked && originalImg) {
    widthInput.value = String(Math.round(Number(heightInput.value) * aspectRatio));
  }
  renderResizer();
});

document.querySelectorAll(".preset-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (!originalImg) return;
    const scale = parseFloat((btn as HTMLElement).dataset.scale || "1");
    widthInput.value = String(Math.round(originalImg.width * scale));
    heightInput.value = String(Math.round(originalImg.height * scale));
    renderResizer();
  });
});

function renderResizer() {
  if (!originalImg) return;
  const targetW = Math.max(1, parseInt(widthInput.value) || 1);
  const targetH = Math.max(1, parseInt(heightInput.value) || 1);

  resizerCanvas.width = targetW;
  resizerCanvas.height = targetH;
  resizerCanvas.getContext("2d")!.drawImage(originalImg, 0, 0, targetW, targetH);
  resStats.innerText = `${targetW} x ${targetH} px`;
}

qualityRange.addEventListener("input", runCompressor);
formatSelect.addEventListener("change", runCompressor);

function runCompressor() {
  if (!originalImg) return;
  const quality = parseInt(qualityRange.value) / 100;
  const format = formatSelect.value;
  qualityVal.innerText = `${qualityRange.value}%`;

  const tempCanvas = document.createElement("canvas");
  tempCanvas.width = originalImg.width;
  tempCanvas.height = originalImg.height;
  tempCanvas.getContext("2d")!.drawImage(originalImg, 0, 0);

  tempCanvas.toBlob(
    (blob) => {
      if (!blob) return;
      compressedBlob = blob;
      compResultImg.src = URL.createObjectURL(blob);
      const cSize = blob.size;
      compSizeText.innerText = `${(cSize / 1024).toFixed(1)} KB`;
      const saved = Math.max(0, ((originalFileSize - cSize) / originalFileSize) * 100);
      savedPctText.innerText = `-${saved.toFixed(1)}%`;
    },
    format,
    quality
  );
}

runRemoverBtn.addEventListener("click", async () => {
  let targetBlob = originalFileBlob;
  if (!targetBlob && viewerList[viewerIdx]) {
    targetBlob = await viewerList[viewerIdx].loadBlob();
    originalFileBlob = targetBlob;
  }
  if (!targetBlob) return;

  loadingOverlay.classList.remove("hidden");
  loadingStatusText.innerText = "AI 모델 메모리 로드 중...";
  progressBar.style.width = "35%";

  try {
    // @ts-ignore
    const module = await import(/* @vite-ignore */ "https://esm.sh/@imgly/background-removal@1.4.5?bundle");
    const removeBackground = module.default || module.removeBackground;

    loadingStatusText.innerText = "피사체 윤곽선 및 투명 픽셀 정밀 추출 중...";
    progressBar.style.width = "75%";

    const resultBlob: Blob = await removeBackground(targetBlob);
    removedBgBlob = resultBlob;

    remResultImg.src = URL.createObjectURL(resultBlob);
    remPlaceholder.classList.add("hidden");
    remResultImg.classList.remove("hidden");
    progressBar.style.width = "100%";
  } catch (err: any) {
    alert("배경 제거 중 오류 발생: " + (err?.message || err));
  } finally {
    setTimeout(() => loadingOverlay.classList.add("hidden"), 300);
  }
});

function generateFavicons(img: HTMLImageElement) {
  faviconGrid.innerHTML = "";
  FAVICON_SIZES.forEach((item) => {
    const c = document.createElement("canvas");
    c.width = item.size;
    c.height = item.size;
    c.getContext("2d")!.drawImage(img, 0, 0, item.size, item.size);
    const dataUrl = c.toDataURL("image/png");

    const card = document.createElement("div");
    card.className = "bg-slate-900 border border-slate-800 p-3 rounded-xl flex flex-col items-center text-center";
    card.innerHTML = `
      <div class="w-12 h-12 bg-slate-950 rounded-lg flex items-center justify-center p-1.5 mb-2 border border-slate-800">
        <img src="${dataUrl}" class="max-h-full max-w-full object-contain" />
      </div>
      <span class="text-xs font-bold text-white">${item.size}x${item.size}</span>
      <span class="text-[10px] text-slate-500 mb-2">${item.desc}</span>
    `;

    const dlBtn = document.createElement("button");
    dlBtn.className = "w-full py-1 bg-slate-800 hover:bg-slate-700 text-cyan-400 rounded text-[11px] font-semibold border border-slate-700 transition";
    dlBtn.innerText = "개별 저장";
    dlBtn.onclick = () => {
      c.toBlob((b) => b && saveBlobToDisk(b, item.name), "image/png");
    };

    card.appendChild(dlBtn);
    faviconGrid.appendChild(card);
  });
}

copyMetaBtn.addEventListener("click", () => {
  const code = document.getElementById("metaSnippet")!.innerText;
  navigator.clipboard.writeText(code);
  copyMetaBtn.innerText = "복사 완료!";
  setTimeout(() => (copyMetaBtn.innerText = "태그 복사"), 1500);
});

// ----------------------------------------------------
// 5. 저장 & 복사 통합 출력
// ----------------------------------------------------
async function getActiveOutputBlob(): Promise<{ blob: Blob; defaultName: string } | null> {
  if (!originalImg) return null;

  if (currentTab === "viewer") {
    let b = originalFileBlob;
    if (!b && viewerList[viewerIdx]) {
      b = await viewerList[viewerIdx].loadBlob();
    }
    return b ? { blob: b, defaultName: viewerFileName.innerText || "image.png" } : null;
  } else if (currentTab === "paint") {
    return new Promise((resolve) => {
      paintCanvas.toBlob((b) => {
        resolve(b ? { blob: b, defaultName: `annotated-${Date.now()}.png` } : null);
      }, "image/png");
    });
  } else if (currentTab === "resizer") {
    return new Promise((resolve) => {
      resizerCanvas.toBlob((b) => {
        resolve(b ? { blob: b, defaultName: `resized-${resizerCanvas.width}x${resizerCanvas.height}.png` } : null);
      }, "image/png");
    });
  } else if (currentTab === "compressor" && compressedBlob) {
    const ext = formatSelect.value === "image/webp" ? "webp" : formatSelect.value === "image/png" ? "png" : "jpg";
    return { blob: compressedBlob, defaultName: `compressed.${ext}` };
  } else if (currentTab === "remover") {
    if (!removedBgBlob) {
      alert("먼저 [AI 배경 제거 실행] 버튼을 눌러 배경을 제거해주세요.");
      return null;
    }
    return { blob: removedBgBlob, defaultName: `cutout-nobg.png` };
  } else if (currentTab === "favicon") {
    return new Promise((resolve) => {
      const c = document.createElement("canvas");
      c.width = 32;
      c.height = 32;
      c.getContext("2d")!.drawImage(originalImg!, 0, 0, 32, 32);
      c.toBlob((b) => resolve(b ? { blob: b, defaultName: "favicon-32x32.png" } : null), "image/png");
    });
  }
  return null;
}

async function saveBlobToDisk(blob: Blob, defaultName: string) {
  try {
    const filePath = await save({
      defaultPath: defaultName,
      filters: [{ name: "Image", extensions: ["png", "jpg", "jpeg", "webp"] }],
    });

    if (!filePath) {
      console.log("저장 취소됨");
      return;
    }

    const reader = new FileReader();
    reader.onloadend = async () => {
      try {
        const dataUrl = reader.result as string;
        const base64Data = dataUrl.split(",")[1];
        if (!base64Data) {
          alert("이미지 변환 데이터가 비어 있습니다.");
          return;
        }

        await invoke("save_file_base64", {
          filePath: filePath,
          base64Data: base64Data,
        });

        alert("파일이 성공적으로 저장되었습니다!\n경로: " + filePath);
      } catch (invokeErr: any) {
        alert("Rust 저장 실패:\n" + invokeErr);
      }
    };
    reader.readAsDataURL(blob);
  } catch (err: any) {
    alert("다이얼로그 처리 실패:\n" + err);
  }
}

saveFileBtn.addEventListener("click", async () => {
  const output = await getActiveOutputBlob();
  if (output) await saveBlobToDisk(output.blob, output.defaultName);
});

copyClipboardBtn.addEventListener("click", async () => {
  const output = await getActiveOutputBlob();
  if (!output) return;
  try {
    const imgUrl = URL.createObjectURL(output.blob);
    const img = new Image();
    img.src = imgUrl;
    await new Promise((r) => (img.onload = r));
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    c.getContext("2d")!.drawImage(img, 0, 0);
    const pngBlob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/png"));
    if (pngBlob) {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
      const origText = copyClipboardBtn.innerText;
      copyClipboardBtn.innerText = "✅ 클립보드 복사됨!";
      setTimeout(() => (copyClipboardBtn.innerText = origText), 1500);
    }
  } catch (err) {
    alert("클립보드 복사 실패: " + err);
  }
});

// ----------------------------------------------------
// 6. 파일 입출력 & 무결점 클립보드 붙여넣기
// ----------------------------------------------------
emptyDropZone.addEventListener("click", () => openFileBtn.click());

hiddenFileInput.addEventListener("change", (e) => {
  const files = (e.target as HTMLInputElement).files;
  if (files && files.length > 0) handleMultipleFiles(Array.from(files));
});

function handleMultipleFiles(files: File[]) {
  const imgFiles = files.filter((f) => f.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name));
  if (imgFiles.length === 0) return;

  viewerList = imgFiles.map((f) => ({
    name: f.name,
    loadBlob: async () => f,
  }));
  viewerIdx = 0;
  switchTab("viewer");
  navigateViewer(0);
}

openFileBtn.addEventListener("click", async () => {
  try {
    const selected = await open({
      multiple: false,
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "gif"] }],
    });
    if (selected && typeof selected === "string") {
      await loadSingleFileAndScanFolder(selected, true);
    }
  } catch {
    hiddenFileInput.click();
  }
});

openFolderBtn.addEventListener("click", async () => {
  try {
    const selected = await open({
      multiple: false,
      filters: [{ name: "Images", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "gif"] }],
    });
    if (selected && typeof selected === "string") {
      await loadSingleFileAndScanFolder(selected, true);
    }
  } catch {
    hiddenFileInput.click();
  }
});

async function triggerClipboardPaste(showErrorAlert = false) {
  try {
    const items = await navigator.clipboard.read();
    for (const item of items) {
      const imgType = item.types.find((t) => t.startsWith("image/"));
      if (imgType) {
        const blob = await item.getType(imgType);
        switchTab("viewer");
        loadFromBlob(blob, "clipboard.png", true);
        return;
      }
    }
  } catch {}

  try {
    const clipImg = await readImage();
    const rgba = await clipImg.rgba();
    const size = await clipImg.size();
    const c = document.createElement("canvas");
    c.width = size.width;
    c.height = size.height;
    const ctx = c.getContext("2d")!;
    ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), size.width, size.height), 0, 0);
    c.toBlob((blob) => {
      if (blob) {
        switchTab("viewer");
        loadFromBlob(blob, "clipboard.png", true);
      }
    }, "image/png");
  } catch {
    if (showErrorAlert) {
      alert("클립보드에 복사된 이미지가 없습니다.");
    }
  }
}

pasteTriggerBtn.addEventListener("click", () => triggerClipboardPaste(true));

window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
    handleMultipleFiles(Array.from(e.dataTransfer.files));
  }
});

window.addEventListener("paste", (e: ClipboardEvent) => {
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) {
        switchTab("viewer");
        loadFromBlob(file, "clipboard.png", true);
        return;
      }
    }
  }
});

window.addEventListener("keydown", async (e) => {
  if (currentTab === "viewer" && viewerList.length > 1) {
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      navigateViewer(1);
      return;
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      navigateViewer(-1);
      return;
    }
  }

  if (e.ctrlKey && e.key.toLowerCase() === "z" && currentTab === "paint") {
    e.preventDefault();
    paintUndoBtn.click();
  } else if (e.ctrlKey && e.key.toLowerCase() === "s") {
    e.preventDefault();
    saveFileBtn.click();
  } else if (e.ctrlKey && e.key.toLowerCase() === "c" && document.activeElement?.tagName !== "INPUT") {
    e.preventDefault();
    copyClipboardBtn.click();
  }
});

function loadFromBlob(blob: Blob, fileName = "image.png", resetViewerList = true) {
  originalFileBlob = blob.type ? blob : new Blob([blob], { type: "image/png" });
  originalFileSize = originalFileBlob.size;
  removedBgBlob = null;

  if (resetViewerList) {
    viewerList = [{ name: fileName, loadBlob: async () => originalFileBlob! }];
    viewerIdx = 0;
    viewerFileName.innerText = fileName;
    viewerIndex.innerText = "1 / 1";
  }

  const url = URL.createObjectURL(originalFileBlob);
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.onload = () => {
    originalImg = img;
    aspectRatio = img.width / img.height;

    emptyDropZone.classList.add("hidden");
    activeWorkspace.classList.remove("hidden");

    viewerImg.src = url;
    viewerRes.innerText = `${img.width} x ${img.height} px`;
    isViewerZoomed = false;
    viewerImg.style.transform = "scale(1)";
  };
  img.src = url;
}

try {
  getCurrentWebview()
    .onDragDropEvent(async (event) => {
      if (event.payload.type === "drop" && event.payload.paths.length > 0) {
        await loadSingleFileAndScanFolder(event.payload.paths[0], true);
      }
    })
    .catch(() => {});
} catch {}