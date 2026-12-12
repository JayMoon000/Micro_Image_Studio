import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { save, open } from "@tauri-apps/plugin-dialog";
import { readImage } from "@tauri-apps/plugin-clipboard-manager";
import { openUrl } from "@tauri-apps/plugin-opener";

// ----------------------------------------------------
// 0. 상수 및 전역 상태 선언 (단일 작업 이미지 파이프라인)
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

interface WorkingImageState {
  img: HTMLImageElement;
  blob: Blob;
  url: string;
  mimeType: string;
  quality: number;
  hasAlpha: boolean;
  isCutout: boolean;
  stageLabel: string;
}

interface PaintHistoryEntry {
  marking: ImageData;
  hasMarkings: boolean;
  workingSnapshot: WorkingImageState;
}

let currentTab: TabType = "viewer";

// 원본(되돌리기용) vs 현재 활성 작업 이미지(파이프라인 단일 기준)
let sourceImage: WorkingImageState | null = null;
let workingImage: WorkingImageState | null = null;
let aspectRatio = 1;
let sessionObjectUrls: string[] = [];

// 단계별 임시 결과 및 변경 추적
let compressedBlob: Blob | null = null;
let compressedForKey = "";
let removedBgBlob: Blob | null = null;
let removerInputUrl: string | null = null;
let resizerDirty = false;
let compressorDirty = false;
let compressorRequestToken = 0;
let workingUpdateToken = 0;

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
let navigateToken = 0;

// 그림판 상태 (별도 마킹 레이어)
let currentPaintTool: PaintTool = "pen";
let paintColor = "#ef4444";
let paintStroke = 4;
let isDrawing = false;
let startX = 0;
let startY = 0;
let paintHistory: PaintHistoryEntry[] = [];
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

// 그림판 DOM (2-Layer: 베이스 캔버스 + 마킹 캔버스)
const paintViewport = document.getElementById("paintViewport")!;
const paintStageWrapper = document.getElementById("paintStageWrapper")!;
const paintBaseCanvas = document.getElementById("paintBaseCanvas") as HTMLCanvasElement;
const paintBaseCtx = paintBaseCanvas.getContext("2d", { willReadFrequently: true })!;
const paintCanvas = document.getElementById("paintCanvas") as HTMLCanvasElement;
paintCanvas.style.touchAction = "none";
paintCanvas.setAttribute("draggable", "false");
const paintCtx = paintCanvas.getContext("2d", { willReadFrequently: true })!;
const paintStageBadge = document.getElementById("paintStageBadge")!;
const paintResInfo = document.getElementById("paintResInfo")!;
const textInputWrap = document.getElementById("textInputWrap")!;
const paintTextInput = document.getElementById("paintTextInput") as HTMLInputElement;
const customColorPicker = document.getElementById("customColorPicker") as HTMLInputElement;
const strokeRange = document.getElementById("strokeRange") as HTMLInputElement;
const strokeVal = document.getElementById("strokeVal")!;
const paintUndoBtn = document.getElementById("paintUndoBtn")!;
const paintClearMarkingsBtn = document.getElementById("paintClearMarkingsBtn")!;
const paintResetBtn = document.getElementById("paintResetBtn")!;
const applyPaintToOrigBtn = document.getElementById("applyPaintToOrigBtn")!;

// 4대 도구 DOM
const widthInput = document.getElementById("widthInput") as HTMLInputElement;
const heightInput = document.getElementById("heightInput") as HTMLInputElement;
const lockAspect = document.getElementById("lockAspect") as HTMLInputElement;
const resizerCanvas = document.getElementById("resizerCanvas") as HTMLCanvasElement;
const resStats = document.getElementById("resStats")!;
const applyResizerBtn = document.getElementById("applyResizerBtn")!;
const sendResizerToPaintBtn = document.getElementById("sendResizerToPaintBtn")!;

const qualityRange = document.getElementById("qualityRange") as HTMLInputElement;
const qualityVal = document.getElementById("qualityVal")!;
const formatSelect = document.getElementById("formatSelect") as HTMLSelectElement;
const origSizeText = document.getElementById("origSizeText")!;
const compOrigImg = document.getElementById("compOrigImg") as HTMLImageElement;
const compResultImg = document.getElementById("compResultImg") as HTMLImageElement;
const compSizeText = document.getElementById("compSizeText")!;
const savedPctText = document.getElementById("savedPctText")!;
const applyCompressorBtn = document.getElementById("applyCompressorBtn")!;
const sendCompressorToPaintBtn = document.getElementById("sendCompressorToPaintBtn")!;

const remOrigImg = document.getElementById("remOrigImg") as HTMLImageElement;
const remResultImg = document.getElementById("remResultImg") as HTMLImageElement;
const remPlaceholder = document.getElementById("remPlaceholder")!;
const runRemoverBtn = document.getElementById("runRemoverBtn")!;
const remSyncNotice = document.getElementById("remSyncNotice")!;
const sendRemoverToPaintBtn = document.getElementById("sendRemoverToPaintBtn")!;
const loadingOverlay = document.getElementById("loadingOverlay")!;
const loadingStatusText = document.getElementById("loadingStatusText")!;
const progressBar = document.getElementById("progressBar")!;

const faviconGrid = document.getElementById("faviconGrid")!;
const copyMetaBtn = document.getElementById("copyMetaBtn")!;

const saveFileBtn = document.getElementById("saveFileBtn")!;
const copyClipboardBtn = document.getElementById("copyClipboardBtn")!;

// ----------------------------------------------------
// 0-1. 공통 유틸 & 작업 이미지 파이프라인 핵심 헬퍼
// ----------------------------------------------------
function registerSessionUrl(blob: Blob): string {
  const url = URL.createObjectURL(blob);
  sessionObjectUrls.push(url);
  return url;
}

function revokeSessionUrls() {
  for (const url of sessionObjectUrls) {
    try {
      URL.revokeObjectURL(url);
    } catch { }
  }
  sessionObjectUrls = [];
}

function loadImageFromUrl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = url;
  });
}

function canvasToBlob(canvas: HTMLCanvasElement, mimeType: string, quality?: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), mimeType, quality);
  });
}

function getExtensionForMime(mimeType: string): string {
  if (mimeType === "image/webp") return "webp";
  if (mimeType === "image/jpeg") return "jpg";
  return "png";
}

function hasMarkings(): boolean {
  return paintHistory.length > 0 && paintHistory[paintHistory.length - 1].hasMarkings;
}

function formatFileSizeKB(bytes: number): string {
  return `${(bytes / 1024).toFixed(1)} KB`;
}

function flashButtonLabel(btn: HTMLElement, tempText: string, durationMs = 1400) {
  const original = btn.dataset.origLabel || btn.innerText;
  btn.dataset.origLabel = original;
  btn.innerText = tempText;
  setTimeout(() => {
    btn.innerText = original;
  }, durationMs);
}

/**
 * [현재 작업 이미지] + [마킹 캔버스 레이어]를 하나의 오프스크린 캔버스로 병합한다.
 * - fillOpaqueBackground === true (JPEG 출력 등)일 때만 흰 배경을 채우며,
 *   기본값(false)에서는 투명 배경(알파 채널)을 그대로 유지한다.
 */
function createFlattenedCanvas(fillOpaqueBackground = false): HTMLCanvasElement | null {
  if (!workingImage) return null;
  const w = workingImage.img.width;
  const h = workingImage.img.height;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.clearRect(0, 0, w, h);

  if (fillOpaqueBackground) {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, w, h);
  }

  ctx.drawImage(workingImage.img, 0, 0, w, h);
  if (hasMarkings() && paintCanvas.width > 0 && paintCanvas.height > 0) {
    ctx.drawImage(paintCanvas, 0, 0, w, h);
  }
  return canvas;
}

/**
 * 병합된 결과물을 Blob으로 출력한다.
 * - 누끼(배경 제거) 적용본이나 알파 보존이 필요한 경우 기본적으로 PNG(또는 WebP)로 출력해 알파 채널을 보호한다.
 */
async function flattenWorkingAndMarkings(options?: {
  forcePng?: boolean;
  mimeType?: string;
  quality?: number;
}): Promise<{ blob: Blob; mimeType: string } | null> {
  if (!workingImage) return null;

  let targetMime = options?.forcePng
    ? "image/png"
    : options?.mimeType ||
      (workingImage.isCutout && workingImage.mimeType !== "image/webp"
        ? "image/png"
        : workingImage.mimeType === "image/jpeg" || workingImage.mimeType === "image/webp" || workingImage.mimeType === "image/png"
          ? workingImage.mimeType
          : "image/png");

  // 투명 누끼 보호: 명시적 JPEG 요청이 아닌 한 알파 지원 포맷 유지
  if (workingImage.isCutout && targetMime === "image/jpeg" && !options?.mimeType) {
    targetMime = "image/png";
  }

  const quality = options?.quality ?? workingImage.quality;
  const fillOpaque = targetMime === "image/jpeg";
  const flatCanvas = createFlattenedCanvas(fillOpaque);
  if (!flatCanvas) return null;

  const blob = await canvasToBlob(flatCanvas, targetMime, targetMime === "image/png" ? undefined : quality);
  if (!blob) return null;
  return { blob, mimeType: targetMime };
}

/**
 * 현재 활성 작업 이미지(workingImage)를 갱신하고,
 * 그림판 베이스 캔버스 및 마킹 캔버스 해상도/좌표 매핑을 자동 동기화한다.
 */
async function setWorkingImageFromBlob(
  blob: Blob,
  opts: {
    stageLabel: string;
    mimeType?: string;
    quality?: number;
    hasAlpha?: boolean;
    isCutout?: boolean;
    preserveMarkings?: boolean;
  }
): Promise<WorkingImageState | null> {
  const token = ++workingUpdateToken;
  const mimeType = opts.mimeType || blob.type || "image/png";
  const normalizedBlob = blob.type ? blob : new Blob([blob], { type: mimeType });
  const url = registerSessionUrl(normalizedBlob);
  const img = await loadImageFromUrl(url);
  if (token !== workingUpdateToken) return null;

  const nextState: WorkingImageState = {
    img,
    blob: normalizedBlob,
    url,
    mimeType,
    quality: opts.quality ?? 0.92,
    hasAlpha: opts.hasAlpha ?? (mimeType === "image/png" || mimeType === "image/webp" || mimeType === "image/gif"),
    isCutout: opts.isCutout ?? false,
    stageLabel: opts.stageLabel,
  };

  applyWorkingImageState(nextState, opts.preserveMarkings ?? true);
  return nextState;
}

function applyWorkingImageState(state: WorkingImageState, preserveMarkings: boolean) {
  workingImage = state;
  aspectRatio = state.img.width / state.img.height;

  // 베이스 캔버스 및 마킹 캔버스 픽셀 해상도 동기화
  syncPaintLayersWithWorkingImage(preserveMarkings);

  // 뷰어 표시 갱신 (마킹이 없으면 작업 이미지를 직접 표시)
  syncViewerPreview();
}

function updatePaintHeaderBadges() {
  if (!workingImage) return;
  const w = workingImage.img.width;
  const h = workingImage.img.height;
  paintResInfo.innerText = `${w} x ${h} px`;

  const alphaTag = workingImage.isCutout ? " · 투명 PNG" : "";
  paintStageBadge.innerText = `베이스: ${workingImage.stageLabel}${alphaTag}`;
}

/**
 * 베이스 이미지 해상도에 맞춰 paintBaseCanvas & paintCanvas의 실제 픽셀 크기(width/height)와
 * 화면 표시 크기(CSS width/height)를 동기화한다.
 */
function syncPaintLayersWithWorkingImage(preserveMarkings: boolean) {
  if (!workingImage) return;

  const newW = workingImage.img.width;
  const newH = workingImage.img.height;
  const prevHasMarkings = preserveMarkings && hasMarkings() && paintCanvas.width > 0 && paintCanvas.height > 0;

  let prevMarkingSnapshot: HTMLCanvasElement | null = null;
  if (prevHasMarkings) {
    prevMarkingSnapshot = document.createElement("canvas");
    prevMarkingSnapshot.width = paintCanvas.width;
    prevMarkingSnapshot.height = paintCanvas.height;
    prevMarkingSnapshot.getContext("2d")!.drawImage(paintCanvas, 0, 0);
  }

  // 1) 베이스 캔버스 갱신 (투명 배경 유지)
  paintBaseCanvas.width = newW;
  paintBaseCanvas.height = newH;
  paintBaseCtx.clearRect(0, 0, newW, newH);
  paintBaseCtx.drawImage(workingImage.img, 0, 0, newW, newH);

  // 2) 마킹 캔버스 픽셀 크기 동기화
  paintCanvas.width = newW;
  paintCanvas.height = newH;
  paintCtx.clearRect(0, 0, newW, newH);

  if (prevMarkingSnapshot) {
    // 리사이즈 등으로 해상도가 바뀐 경우 기존 마킹을 새 해상도에 비례 매핑
    paintCtx.drawImage(prevMarkingSnapshot, 0, 0, newW, newH);
  }

  // 히스토리 동기화
  try {
    const markingData = paintCtx.getImageData(0, 0, newW, newH);
    if (prevMarkingSnapshot) {
      pushPaintHistory(true, workingImage);
    } else {
      paintHistory = [
        {
          marking: markingData,
          hasMarkings: false,
          workingSnapshot: workingImage,
        },
      ];
    }
  } catch (err) {
    console.error("마킹 캔버스 동기화 실패:", err);
    paintHistory = [];
  }

  updatePaintHeaderBadges();
  syncPaintStageLayout();
  requestAnimationFrame(syncPaintStageLayout);
}

/**
 * 그림판 뷰포트 Zoom / Pan 엔진.
 * - paintStageWrapper 는 항상 "이미지 실제 픽셀 크기(CSS px)"로 두고,
 *   transform: translate(panX, panY) scale(paintZoom) (origin 0 0) 으로만 확대/이동한다.
 * - 마킹 좌표는 canvas.getBoundingClientRect()(변환 반영된 실제 화면 영역)로 역산하므로
 *   어떤 배율/이동 상태에서도 포인터와 1:1 일치한다.
 * - 저장/복사/병합은 캔버스 내부 픽셀(원본 해상도)만 사용하므로 Zoom 과 무관하다.
 */
const PAINT_ZOOM_MIN = 0.1;
const PAINT_ZOOM_MAX = 5;
const PAINT_ZOOM_STEP = 1.25;
let paintZoom = 1;
let paintPanX = 0;
let paintPanY = 0;
let paintFitMode = true;
let paintLayoutW = 0;
let paintLayoutH = 0;
let isSpaceDown = false;
let isPanning = false;
let panPointerId = -1;
let panLastX = 0;
let panLastY = 0;

const paintZoomOutBtn = document.getElementById("paintZoomOutBtn")!;
const paintZoomInBtn = document.getElementById("paintZoomInBtn")!;
const paintZoomFitBtn = document.getElementById("paintZoomFitBtn")!;

function getPaintFitScale(w: number, h: number) {
  const style = getComputedStyle(paintViewport);
  const padX = (parseFloat(style.paddingLeft) || 0) + (parseFloat(style.paddingRight) || 0);
  const padY = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
  const availW = Math.max(1, paintViewport.clientWidth - padX);
  const availH = Math.max(1, paintViewport.clientHeight - padY);
  return Math.min(availW / w, availH / h, 1);
}

function clampPaintPan() {
  const vw = paintViewport.clientWidth;
  const vh = paintViewport.clientHeight;
  const sw = paintLayoutW * paintZoom;
  const sh = paintLayoutH * paintZoom;
  const margin = 48; // 최소한 이만큼은 화면에 이미지가 남도록
  if (sw <= vw) {
    paintPanX = (vw - sw) / 2;
  } else {
    paintPanX = Math.min(margin, Math.max(vw - sw - margin, paintPanX));
  }
  if (sh <= vh) {
    paintPanY = (vh - sh) / 2;
  } else {
    paintPanY = Math.min(margin, Math.max(vh - sh - margin, paintPanY));
  }
}

function applyPaintTransform() {
  clampPaintPan();
  paintStageWrapper.style.transform = `translate(${paintPanX}px, ${paintPanY}px) scale(${paintZoom})`;
  const pixelated = paintZoom >= 2 ? "pixelated" : "auto";
  paintBaseCanvas.style.imageRendering = pixelated;
  paintCanvas.style.imageRendering = pixelated;
  const pct = Math.round(paintZoom * 100);
  paintZoomFitBtn.innerText = paintFitMode ? `맞춤 ${pct}%` : `${pct}%`;
}

function fitPaintToViewport() {
  if (paintLayoutW <= 0 || paintLayoutH <= 0) return;
  paintFitMode = true;
  paintZoom = getPaintFitScale(paintLayoutW, paintLayoutH);
  paintPanX = 0;
  paintPanY = 0;
  applyPaintTransform();
}

/** (cx, cy) = 뷰포트 좌측 상단 기준 좌표(px). 해당 지점이 고정되도록 배율을 변경한다. */
function zoomPaintAt(newZoom: number, cx: number, cy: number) {
  if (paintLayoutW <= 0 || paintLayoutH <= 0) return;
  const fit = getPaintFitScale(paintLayoutW, paintLayoutH);
  const minZoom = Math.min(PAINT_ZOOM_MIN, fit);
  const z = Math.max(minZoom, Math.min(PAINT_ZOOM_MAX, newZoom));
  if (z === paintZoom) return;
  const ratio = z / paintZoom;
  paintPanX = cx - (cx - paintPanX) * ratio;
  paintPanY = cy - (cy - paintPanY) * ratio;
  paintZoom = z;
  paintFitMode = Math.abs(z - fit) < 1e-6;
  applyPaintTransform();
}

function zoomPaintByFactor(factor: number, clientX?: number, clientY?: number) {
  const r = paintViewport.getBoundingClientRect();
  const cx = clientX === undefined ? paintViewport.clientWidth / 2 : clientX - r.left - paintViewport.clientLeft;
  const cy = clientY === undefined ? paintViewport.clientHeight / 2 : clientY - r.top - paintViewport.clientTop;
  zoomPaintAt(paintZoom * factor, cx, cy);
}

function syncPaintStageLayout() {
  if (!workingImage) return;
  const w = paintCanvas.width || workingImage.img.width;
  const h = paintCanvas.height || workingImage.img.height;
  if (w <= 0 || h <= 0) return;
  if (paintViewport.clientWidth <= 0 || paintViewport.clientHeight <= 0) return;

  const sizeChanged = w !== paintLayoutW || h !== paintLayoutH;
  paintLayoutW = w;
  paintLayoutH = h;
  paintStageWrapper.style.width = `${w}px`;
  paintStageWrapper.style.height = `${h}px`;

  if (sizeChanged || paintFitMode) {
    fitPaintToViewport();
  } else {
    // 사용자가 배율을 지정한 상태: 배율은 유지하고 최소 배율/이동 범위만 재검증
    const fit = getPaintFitScale(w, h);
    paintZoom = Math.max(Math.min(PAINT_ZOOM_MIN, fit), paintZoom);
    applyPaintTransform();
  }
}

if (typeof ResizeObserver !== "undefined") {
  const paintViewportObserver = new ResizeObserver(() => {
    if (currentTab === "paint") {
      syncPaintStageLayout();
    }
  });
  paintViewportObserver.observe(paintViewport);
}
window.addEventListener("resize", () => {
  if (currentTab === "paint") syncPaintStageLayout();
});

// 마우스 휠 줌 (커서 위치 기준)
paintViewport.addEventListener(
  "wheel",
  (e: WheelEvent) => {
    if (!workingImage) return;
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
    const delta = Math.max(-300, Math.min(300, e.deltaY * unit));
    zoomPaintByFactor(Math.exp(-delta * 0.0015), e.clientX, e.clientY);
  },
  { passive: false }
);

paintZoomInBtn.addEventListener("click", () => zoomPaintByFactor(PAINT_ZOOM_STEP));
paintZoomOutBtn.addEventListener("click", () => zoomPaintByFactor(1 / PAINT_ZOOM_STEP));
paintZoomFitBtn.addEventListener("click", () => fitPaintToViewport());

// 화면 이동 (Space + 드래그 / 휠 버튼 드래그)
function updatePanCursor() {
  paintViewport.classList.toggle("paint-pan-ready", isSpaceDown && !isPanning);
  paintViewport.classList.toggle("paint-panning", isPanning);
}

paintViewport.addEventListener("mousedown", (e: MouseEvent) => {
  if (e.button === 1) e.preventDefault(); // 휠 버튼 오토스크롤 방지
});
paintViewport.addEventListener("auxclick", (e: MouseEvent) => {
  if (e.button === 1) e.preventDefault();
});

paintViewport.addEventListener("pointerdown", (e: PointerEvent) => {
  if (!workingImage || isDrawing || isPanning) return;
  const wantPan = e.button === 1 || (e.button === 0 && isSpaceDown);
  if (!wantPan) return;
  e.preventDefault();
  isPanning = true;
  panPointerId = e.pointerId;
  panLastX = e.clientX;
  panLastY = e.clientY;
  try {
    paintViewport.setPointerCapture(e.pointerId);
  } catch { }
  updatePanCursor();
});

paintViewport.addEventListener("pointermove", (e: PointerEvent) => {
  if (!isPanning || e.pointerId !== panPointerId) return;
  e.preventDefault();
  paintPanX += e.clientX - panLastX;
  paintPanY += e.clientY - panLastY;
  panLastX = e.clientX;
  panLastY = e.clientY;
  applyPaintTransform();
});

function endPaintPan(e: PointerEvent) {
  if (!isPanning || e.pointerId !== panPointerId) return;
  isPanning = false;
  panPointerId = -1;
  try {
    paintViewport.releasePointerCapture(e.pointerId);
  } catch { }
  updatePanCursor();
}
paintViewport.addEventListener("pointerup", endPaintPan);
paintViewport.addEventListener("pointercancel", endPaintPan);

function isTypingTarget(el: EventTarget | null) {
  const tag = (el as HTMLElement | null)?.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (el as HTMLElement | null)?.isContentEditable === true;
}

window.addEventListener("keydown", (e: KeyboardEvent) => {
  if (currentTab !== "paint" || !workingImage) return;

  // 줌 단축키: Ctrl + (+ / - / 0)
  if (e.ctrlKey && !e.altKey) {
    const k = e.key;
    const c = e.code;
    if (k === "+" || k === "=" || c === "NumpadAdd" || c === "Equal") {
      e.preventDefault();
      zoomPaintByFactor(PAINT_ZOOM_STEP);
      return;
    }
    if (k === "-" || k === "_" || c === "NumpadSubtract" || c === "Minus") {
      e.preventDefault();
      zoomPaintByFactor(1 / PAINT_ZOOM_STEP);
      return;
    }
    if (k === "0" || c === "Digit0" || c === "Numpad0") {
      e.preventDefault();
      fitPaintToViewport();
      return;
    }
  }

  if (e.code === "Space" && !e.ctrlKey && !e.metaKey && !isTypingTarget(e.target)) {
    e.preventDefault(); // 버튼 활성화 / 스크롤 방지
    if (!isSpaceDown) {
      isSpaceDown = true;
      updatePanCursor();
    }
  }
});

window.addEventListener("keyup", (e: KeyboardEvent) => {
  if (e.code !== "Space") return;
  if (currentTab === "paint" && !isTypingTarget(e.target)) e.preventDefault();
  if (isSpaceDown) {
    isSpaceDown = false;
    updatePanCursor();
  }
});

window.addEventListener("blur", () => {
  isSpaceDown = false;
  updatePanCursor();
});

async function syncViewerPreview() {
  if (!workingImage) return;
  viewerRes.innerText = `${workingImage.img.width} x ${workingImage.img.height} px`;

  if (hasMarkings()) {
    const flat = await flattenWorkingAndMarkings({ forcePng: true });
    if (flat) {
      viewerImg.src = registerSessionUrl(flat.blob);
      return;
    }
  }
  viewerImg.src = workingImage.url;
}

// 상단 메뉴 바 마우스 휠 가로 스크롤 지원
const topNavBar = document.getElementById("topNavBar");
if (topNavBar) {
  topNavBar.addEventListener(
    "wheel",
    (e: WheelEvent) => {
      if (topNavBar.scrollWidth <= topNavBar.clientWidth) return;
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        e.preventDefault();
        topNavBar.scrollLeft += e.deltaY;
      }
    },
    { passive: false }
  );
}

// ----------------------------------------------------
// 1. 탭 전환 (리사이즈/압축 변경분 자동 연계 지원)
// ----------------------------------------------------
document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const tab = (btn as HTMLElement).dataset.tab as TabType;
    void switchTab(tab);
  });
});

async function switchTab(tab: TabType) {
  const prevTab = currentTab;

  // 리사이저/압축기에서 옵션을 조정한 뒤 다른 편집 탭으로 이동하면 작업 이미지에 자동 반영
  if (workingImage && prevTab !== tab) {
    if (prevTab === "resizer" && resizerDirty && (tab === "paint" || tab === "compressor" || tab === "remover" || tab === "favicon")) {
      await commitResizerToWorkingImage();
    } else if (prevTab === "compressor" && compressorDirty && tab === "paint") {
      await commitCompressorToWorkingImage();
    }
  }

  currentTab = tab;
  document.querySelectorAll(".tab-btn").forEach((b) => {
    const isTarget = (b as HTMLElement).dataset.tab === tab;
    b.className = isTarget
      ? "tab-btn tl-tab-active inline-flex items-center gap-1 whitespace-nowrap shrink-0 px-2.5 py-1.5 rounded-md text-xs"
      : "tab-btn tl-tab-inactive inline-flex items-center gap-1 whitespace-nowrap shrink-0 px-2.5 py-1.5 rounded-md text-xs";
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

  if (workingImage) {
    await syncActiveTabView(tab);
  }
}

async function syncActiveTabView(tab: TabType) {
  if (!workingImage) return;

  if (tab === "viewer") {
    await syncViewerPreview();
  } else if (tab === "paint") {
    // 기존 마킹을 유지하면서 베이스 캔버스/레이아웃만 최신 상태로 동기화
    if (paintBaseCanvas.width !== workingImage.img.width || paintBaseCanvas.height !== workingImage.img.height) {
      syncPaintLayersWithWorkingImage(true);
    } else {
      paintBaseCtx.clearRect(0, 0, workingImage.img.width, workingImage.img.height);
      paintBaseCtx.drawImage(workingImage.img, 0, 0);
      updatePaintHeaderBadges();
    }
    syncPaintStageLayout();
    requestAnimationFrame(syncPaintStageLayout);
  } else if (tab === "resizer") {
    widthInput.value = String(workingImage.img.width);
    heightInput.value = String(workingImage.img.height);
    resizerDirty = false;
    renderResizer();
  } else if (tab === "compressor") {
    compressorDirty = false;
    if (hasMarkings()) {
      const flat = await flattenWorkingAndMarkings({ forcePng: true });
      compOrigImg.src = flat ? registerSessionUrl(flat.blob) : workingImage.url;
      origSizeText.innerText = formatFileSizeKB(flat ? flat.blob.size : workingImage.blob.size);
    } else {
      compOrigImg.src = workingImage.url;
      origSizeText.innerText = formatFileSizeKB(workingImage.blob.size);
    }
    await runCompressor();
  } else if (tab === "remover") {
    remOrigImg.src = removerInputUrl || workingImage.url;
    if (removedBgBlob) {
      remPlaceholder.classList.add("hidden");
      remResultImg.classList.remove("hidden");
      remSyncNotice.classList.remove("hidden");
      sendRemoverToPaintBtn.classList.remove("hidden");
    } else {
      remResultImg.classList.add("hidden");
      remPlaceholder.classList.remove("hidden");
      remSyncNotice.classList.add("hidden");
      sendRemoverToPaintBtn.classList.add("hidden");
    }
  } else if (tab === "favicon") {
    generateFavicons();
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

      if (autoSwitchToViewer) await switchTab("viewer");
      await navigateViewer(0);
      return;
    }
  } catch (err) {
    console.warn("폴더 스캔 실패, 단일 파일로 로드:", err);
  }

  const res = await fetch(convertFileSrc(selectedPath));
  const blob = await res.blob();
  const name = selectedPath.split(/[\\/]/).pop() || "image.png";
  if (autoSwitchToViewer) await switchTab("viewer");
  await loadFromBlob(blob, name, true);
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
    // asset:// 이미지를 직접 <img>로 쓰면 cross-origin 이라 canvas 가 taint 되어
    // getImageData/toBlob 이 SecurityError 를 던진다(그림판 먹통의 원인).
    // fetch 로 Blob 을 받아 동일 출처 blob: URL 로 로드해 taint 를 방지한다.
    const token = ++navigateToken;
    preloadSiblingImages(viewerIdx);
    try {
      const blob = await item.loadBlob();
      if (token !== navigateToken) return; // 더 최신 탐색이 있으면 폐기
      await loadFromBlob(blob, item.name, false);
    } catch (err) {
      console.error("이미지 로드 실패:", err);
    }
  } else {
    const blob = await item.loadBlob();
    await loadFromBlob(blob, item.name, false);
  }
}

viewerStage.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    if (viewerList.length <= 1 || isViewerWheelThrottled) return;

    isViewerWheelThrottled = true;
    void navigateViewer(e.deltaY > 0 ? 1 : -1);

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

prevImgBtn.addEventListener("click", () => void navigateViewer(-1));
nextImgBtn.addEventListener("click", () => void navigateViewer(1));
sendToPaintBtn.addEventListener("click", () => {
  void switchTab("paint");
});

// ----------------------------------------------------
// 3. 그림판 어노테이션 & 편집기 로직 (2-Layer 마킹 레이어)
// ----------------------------------------------------
function pushPaintHistory(marked: boolean, workingSnap: WorkingImageState | null = workingImage) {
  if (!workingSnap || paintCanvas.width <= 0 || paintCanvas.height <= 0) return;
  try {
    if (paintHistory.length >= 25) paintHistory.shift();
    paintHistory.push({
      marking: paintCtx.getImageData(0, 0, paintCanvas.width, paintCanvas.height),
      hasMarkings: marked,
      workingSnapshot: workingSnap,
    });
  } catch (err) {
    console.error("히스토리 저장 실패:", err);
  }
}

document.querySelectorAll(".ptool-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    currentPaintTool = (btn as HTMLElement).dataset.ptool as PaintTool;
    document.querySelectorAll(".ptool-btn").forEach((b) => {
      const active = (b as HTMLElement).dataset.ptool === currentPaintTool;
      b.className = active
        ? "ptool-btn tl-tool-active py-1.5 px-2 rounded-md text-left"
        : "ptool-btn tl-tool-inactive py-1.5 px-2 rounded-md text-left";
    });
    textInputWrap.classList.toggle("hidden", currentPaintTool !== "text");
  });
});

document.querySelectorAll(".pcolor-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    paintColor = (btn as HTMLElement).dataset.color || "#ef4444";
    customColorPicker.value = paintColor;
    document.querySelectorAll(".pcolor-btn").forEach((b) => b.classList.remove("is-selected"));
    btn.classList.add("is-selected");
  });
});

customColorPicker.addEventListener("input", () => {
  paintColor = customColorPicker.value;
});

strokeRange.addEventListener("input", () => {
  paintStroke = parseInt(strokeRange.value, 10);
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
  if (!workingImage || e.button !== 0 || isSpaceDown || isPanning) return;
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
    pushPaintHistory(true);
    return;
  }

  try {
    snapshotBeforeDrag = paintCtx.getImageData(0, 0, paintCanvas.width, paintCanvas.height);
  } catch (err) {
    console.error("getImageData 실패:", err);
    return;
  }
  isDrawing = true;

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
    // 베이스 캔버스에서 실제 픽셀 색상을 샘플링하되, 투명 픽셀 위에는 불투명 블록을 칠하지 않음
    const basePixel = paintBaseCtx.getImageData(bx, by, 1, 1).data;
    if (basePixel[3] === 0) return;
    paintCtx.fillStyle = `rgba(${basePixel[0]}, ${basePixel[1]}, ${basePixel[2]}, ${basePixel[3] / 255})`;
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
    paintCtx.strokeStyle = "#2563EB";
    paintCtx.lineWidth = Math.max(2, scaleFactor * 2);
    paintCtx.setLineDash([8 * scaleFactor, 6 * scaleFactor]);
    paintCtx.strokeRect(startX, startY, w, h);
    paintCtx.restore();
  }
});

paintCanvas.addEventListener("pointercancel", (e: PointerEvent) => {
  if (!isDrawing) return;
  isDrawing = false;
  try {
    paintCanvas.releasePointerCapture(e.pointerId);
  } catch { }
  if (snapshotBeforeDrag) {
    paintCtx.putImageData(snapshotBeforeDrag, 0, 0);
    snapshotBeforeDrag = null;
  }
});

paintCanvas.addEventListener("pointerup", async (e: PointerEvent) => {
  if (!isDrawing) return;
  isDrawing = false;
  try {
    paintCanvas.releasePointerCapture(e.pointerId);
  } catch { }

  const snapshot = snapshotBeforeDrag;
  snapshotBeforeDrag = null;

  if (currentPaintTool === "crop" && snapshot && workingImage) {
    const rawPos = getCanvasCoords(e);
    const pos = applyAxisSnap(startX, startY, rawPos.x, rawPos.y, e.shiftKey || e.altKey, "crop");
    const x1 = Math.max(0, Math.min(paintCanvas.width, startX));
    const y1 = Math.max(0, Math.min(paintCanvas.height, startY));
    const x2 = Math.max(0, Math.min(paintCanvas.width, pos.x));
    const y2 = Math.max(0, Math.min(paintCanvas.height, pos.y));
    const cx = Math.round(Math.min(x1, x2));
    const cy = Math.round(Math.min(y1, y2));
    const cw = Math.round(Math.abs(x2 - x1));
    const ch = Math.round(Math.abs(y2 - y1));

    // 점선 선택 박스 제거
    paintCtx.putImageData(snapshot, 0, 0);

    if (cw > 10 && ch > 10) {
      const hadMarkings = hasMarkings();
      const croppedBaseCanvas = document.createElement("canvas");
      croppedBaseCanvas.width = cw;
      croppedBaseCanvas.height = ch;
      croppedBaseCanvas.getContext("2d")!.drawImage(paintBaseCanvas, cx, cy, cw, ch, 0, 0, cw, ch);

      const croppedMarkingData = paintCtx.getImageData(cx, cy, cw, ch);
      const outMime = workingImage.isCutout || workingImage.hasAlpha ? "image/png" : workingImage.mimeType;
      const croppedBlob = await canvasToBlob(
        croppedBaseCanvas,
        outMime,
        outMime === "image/png" ? undefined : workingImage.quality
      );

      if (croppedBlob) {
        const url = registerSessionUrl(croppedBlob);
        const croppedImg = await loadImageFromUrl(url);
        const croppedState: WorkingImageState = {
          img: croppedImg,
          blob: croppedBlob,
          url,
          mimeType: outMime,
          quality: workingImage.quality,
          hasAlpha: workingImage.hasAlpha,
          isCutout: workingImage.isCutout,
          stageLabel: `자르기 (${cw}×${ch})`,
        };

        workingImage = croppedState;
        aspectRatio = cw / ch;

        paintBaseCanvas.width = cw;
        paintBaseCanvas.height = ch;
        paintBaseCtx.clearRect(0, 0, cw, ch);
        paintBaseCtx.drawImage(croppedImg, 0, 0, cw, ch);

        paintCanvas.width = cw;
        paintCanvas.height = ch;
        paintCtx.clearRect(0, 0, cw, ch);
        paintCtx.putImageData(croppedMarkingData, 0, 0);

        updatePaintHeaderBadges();
        syncPaintStageLayout();
        pushPaintHistory(hadMarkings, croppedState);
      }
    }
    return;
  }

  pushPaintHistory(true);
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
  if (paintHistory.length <= 1) return;
  paintHistory.pop();
  const prev = paintHistory[paintHistory.length - 1];

  // 자르기(Crop) 등으로 베이스 이미지가 달라졌다면 베이스까지 함께 복원
  if (workingImage !== prev.workingSnapshot) {
    workingImage = prev.workingSnapshot;
    aspectRatio = workingImage.img.width / workingImage.img.height;
    paintBaseCanvas.width = workingImage.img.width;
    paintBaseCanvas.height = workingImage.img.height;
    paintBaseCtx.clearRect(0, 0, paintBaseCanvas.width, paintBaseCanvas.height);
    paintBaseCtx.drawImage(workingImage.img, 0, 0);
  }

  paintCanvas.width = prev.marking.width;
  paintCanvas.height = prev.marking.height;
  paintCtx.putImageData(prev.marking, 0, 0);

  updatePaintHeaderBadges();
  syncPaintStageLayout();
});

// 마킹만 지우기 (누끼·리사이즈·압축된 현재 베이스 이미지는 유지)
paintClearMarkingsBtn.addEventListener("click", () => {
  if (!workingImage) return;
  paintCtx.clearRect(0, 0, paintCanvas.width, paintCanvas.height);
  pushPaintHistory(false, workingImage);
  flashButtonLabel(paintClearMarkingsBtn, "✅ 마킹 지움", 1000);
});

// 원본 이미지로 완전 되돌리기 (Reset)
paintResetBtn.addEventListener("click", () => {
  if (!sourceImage) return;
  removedBgBlob = null;
  removerInputUrl = null;
  compressedBlob = null;
  compressedForKey = "";
  resizerDirty = false;
  compressorDirty = false;
  remResultImg.classList.add("hidden");
  remPlaceholder.classList.remove("hidden");
  remSyncNotice.classList.add("hidden");
  sendRemoverToPaintBtn.classList.add("hidden");

  applyWorkingImageState(sourceImage, false);
  flashButtonLabel(paintResetBtn, "✅ 원본으로 복원됨", 1200);
});

// [현재 베이스] + [마킹 레이어]를 병합해 새 작업 이미지로 확정
applyPaintToOrigBtn.addEventListener("click", async () => {
  if (!workingImage) return;
  const flattened = await flattenWorkingAndMarkings();
  if (!flattened) return;

  await setWorkingImageFromBlob(flattened.blob, {
    stageLabel: workingImage.isCutout ? "누끼 + 마킹 병합" : "마킹 병합본",
    mimeType: flattened.mimeType,
    quality: workingImage.quality,
    hasAlpha: flattened.mimeType !== "image/jpeg" && workingImage.hasAlpha,
    isCutout: flattened.mimeType !== "image/jpeg" && workingImage.isCutout,
    preserveMarkings: false,
  });

  flashButtonLabel(applyPaintToOrigBtn, "✅ 작업 이미지에 병합 반영 완료!", 1800);
});

// ----------------------------------------------------
// 4. 리사이저 / 압축기 / AI 누끼 / 파비콘 (작업 이미지 연계)
// ----------------------------------------------------
widthInput.addEventListener("input", () => {
  if (lockAspect.checked && workingImage) {
    heightInput.value = String(Math.max(1, Math.round(Number(widthInput.value) / aspectRatio)));
  }
  renderResizer();
});

heightInput.addEventListener("input", () => {
  if (lockAspect.checked && workingImage) {
    widthInput.value = String(Math.max(1, Math.round(Number(heightInput.value) * aspectRatio)));
  }
  renderResizer();
});

document.querySelectorAll(".preset-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    if (!workingImage) return;
    const scale = parseFloat((btn as HTMLElement).dataset.scale || "1");
    widthInput.value = String(Math.max(1, Math.round(workingImage.img.width * scale)));
    heightInput.value = String(Math.max(1, Math.round(workingImage.img.height * scale)));
    renderResizer();
  });
});

function renderResizer() {
  if (!workingImage) return;
  const targetW = Math.max(1, parseInt(widthInput.value, 10) || 1);
  const targetH = Math.max(1, parseInt(heightInput.value, 10) || 1);

  resizerCanvas.width = targetW;
  resizerCanvas.height = targetH;
  const ctx = resizerCanvas.getContext("2d")!;
  ctx.clearRect(0, 0, targetW, targetH);
  ctx.drawImage(workingImage.img, 0, 0, targetW, targetH);
  if (hasMarkings() && paintCanvas.width > 0 && paintCanvas.height > 0) {
    ctx.drawImage(paintCanvas, 0, 0, targetW, targetH);
  }
  resStats.innerText = `${targetW} x ${targetH} px`;
  resizerDirty = targetW !== workingImage.img.width || targetH !== workingImage.img.height;
}

async function commitResizerToWorkingImage(): Promise<boolean> {
  if (!workingImage) return false;
  const targetW = Math.max(1, parseInt(widthInput.value, 10) || workingImage.img.width);
  const targetH = Math.max(1, parseInt(heightInput.value, 10) || workingImage.img.height);

  // 베이스 이미지만 리사이즈해 작업 이미지로 갱신하고, 기존 마킹 레이어는 비례 리사이즈해 별도 레이어 유지
  const baseCanvas = document.createElement("canvas");
  baseCanvas.width = targetW;
  baseCanvas.height = targetH;
  const ctx = baseCanvas.getContext("2d")!;
  ctx.clearRect(0, 0, targetW, targetH);

  const outMime = workingImage.isCutout || workingImage.hasAlpha ? "image/png" : workingImage.mimeType;
  if (outMime === "image/jpeg") {
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, targetW, targetH);
  }
  ctx.drawImage(workingImage.img, 0, 0, targetW, targetH);

  const blob = await canvasToBlob(baseCanvas, outMime, outMime === "image/png" ? undefined : workingImage.quality);
  if (!blob) return false;

  await setWorkingImageFromBlob(blob, {
    stageLabel: `리사이즈 (${targetW}×${targetH})`,
    mimeType: outMime,
    quality: workingImage.quality,
    hasAlpha: workingImage.hasAlpha,
    isCutout: workingImage.isCutout,
    preserveMarkings: true,
  });

  resizerDirty = false;
  renderResizer();
  return true;
}

applyResizerBtn.addEventListener("click", async () => {
  const ok = await commitResizerToWorkingImage();
  if (ok) flashButtonLabel(applyResizerBtn, "✅ 작업 이미지에 반영됨!");
});

sendResizerToPaintBtn.addEventListener("click", async () => {
  if (resizerDirty) {
    await commitResizerToWorkingImage();
  }
  await switchTab("paint");
});

qualityRange.addEventListener("input", () => {
  compressorDirty = true;
  void runCompressor();
});
formatSelect.addEventListener("change", () => {
  compressorDirty = true;
  void runCompressor();
});

async function runCompressor(): Promise<Blob | null> {
  if (!workingImage) return null;
  const reqToken = ++compressorRequestToken;
  const quality = parseInt(qualityRange.value, 10) / 100;
  const format = formatSelect.value;
  const key = `${workingImage.url}|${format}|${qualityRange.value}|${hasMarkings()}`;
  qualityVal.innerText = `${qualityRange.value}%`;

  const fillOpaque = format === "image/jpeg";
  const tempCanvas = createFlattenedCanvas(fillOpaque);
  if (!tempCanvas) return null;

  const blob = await canvasToBlob(tempCanvas, format, format === "image/png" ? undefined : quality);
  if (!blob || reqToken !== compressorRequestToken) return null;

  compressedBlob = blob;
  compressedForKey = key;
  compResultImg.src = registerSessionUrl(blob);
  const cSize = blob.size;
  compSizeText.innerText = formatFileSizeKB(cSize);

  const baseSize = workingImage.blob.size || 1;
  const diffPct = ((baseSize - cSize) / baseSize) * 100;
  if (diffPct >= 0) {
    savedPctText.innerText = `-${diffPct.toFixed(1)}%`;
  } else {
    savedPctText.innerText = `+${Math.abs(diffPct).toFixed(1)}%`;
  }
  return blob;
}

async function commitCompressorToWorkingImage(): Promise<boolean> {
  if (!workingImage) return false;
  const expectedKey = `${workingImage.url}|${formatSelect.value}|${qualityRange.value}|${hasMarkings()}`;
  const blob = compressedBlob && compressedForKey === expectedKey ? compressedBlob : await runCompressor();
  if (!blob) return false;

  const format = formatSelect.value;
  const quality = parseInt(qualityRange.value, 10) / 100;
  const fmtLabel = format === "image/webp" ? "WEBP" : format === "image/png" ? "PNG" : "JPG";
  const keepsAlpha = format !== "image/jpeg" && workingImage.hasAlpha;
  const keepsCutout = format !== "image/jpeg" && workingImage.isCutout;

  // runCompressor는 기존 마킹을 이미 합성해 압축했으므로 preserveMarkings: false로 중복 방지
  await setWorkingImageFromBlob(blob, {
    stageLabel: `압축 (${fmtLabel} ${qualityRange.value}%)`,
    mimeType: format,
    quality,
    hasAlpha: keepsAlpha,
    isCutout: keepsCutout,
    preserveMarkings: false,
  });

  compressorDirty = false;
  compOrigImg.src = workingImage.url;
  origSizeText.innerText = formatFileSizeKB(workingImage.blob.size);
  return true;
}

applyCompressorBtn.addEventListener("click", async () => {
  const ok = await commitCompressorToWorkingImage();
  if (ok) flashButtonLabel(applyCompressorBtn, "✅ 압축본이 작업 이미지로 반영됨!");
});

sendCompressorToPaintBtn.addEventListener("click", async () => {
  const ok = await commitCompressorToWorkingImage();
  if (ok) await switchTab("paint");
});

runRemoverBtn.addEventListener("click", async () => {
  let targetBlob = workingImage?.blob || sourceImage?.blob || null;
  if (!targetBlob && viewerList[viewerIdx]) {
    targetBlob = await viewerList[viewerIdx].loadBlob();
  }
  if (!targetBlob) return;

  loadingOverlay.classList.remove("hidden");
  loadingStatusText.innerText = "AI 모델 메모리 로드 중...";
  progressBar.style.width = "35%";

  if (workingImage && !workingImage.isCutout) {
    removerInputUrl = workingImage.url;
    remOrigImg.src = removerInputUrl;
  }

  try {
    // @ts-ignore
    const module = await import(/* @vite-ignore */ "https://esm.sh/@imgly/background-removal@1.4.5?bundle");
    const removeBackground = module.default || module.removeBackground;

    loadingStatusText.innerText = "피사체 윤곽선 및 투명 픽셀 정밀 추출 중...";
    progressBar.style.width = "75%";

    const resultBlob: Blob = await removeBackground(targetBlob);
    removedBgBlob = resultBlob;

    // 누끼 완료 즉시 투명 PNG를 현재 작업 이미지 및 그림판 베이스 캔버스로 반영
    const updated = await setWorkingImageFromBlob(resultBlob, {
      stageLabel: "AI 누끼",
      mimeType: "image/png",
      quality: 1,
      hasAlpha: true,
      isCutout: true,
      preserveMarkings: true,
    });

    remResultImg.src = updated ? updated.url : registerSessionUrl(resultBlob);
    remPlaceholder.classList.add("hidden");
    remResultImg.classList.remove("hidden");
    remSyncNotice.classList.remove("hidden");
    sendRemoverToPaintBtn.classList.remove("hidden");
    progressBar.style.width = "100%";
  } catch (err: any) {
    alert("배경 제거 중 오류 발생: " + (err?.message || err));
  } finally {
    setTimeout(() => loadingOverlay.classList.add("hidden"), 300);
  }
});

sendRemoverToPaintBtn.addEventListener("click", () => {
  void switchTab("paint");
});

function generateFavicons() {
  const sourceCanvas = createFlattenedCanvas(false);
  if (!sourceCanvas) return;

  faviconGrid.innerHTML = "";
  FAVICON_SIZES.forEach((item) => {
    const c = document.createElement("canvas");
    c.width = item.size;
    c.height = item.size;
    const ctx = c.getContext("2d")!;
    ctx.clearRect(0, 0, item.size, item.size);
    ctx.drawImage(sourceCanvas, 0, 0, item.size, item.size);
    const dataUrl = c.toDataURL("image/png");

    const card = document.createElement("div");
    card.className = "bg-[#FFFFFF] border-[1.5px] border-[#CBD5E1] p-3 rounded-lg flex flex-col items-center text-center";
    card.innerHTML = `
      <div class="w-12 h-12 rounded-md flex items-center justify-center p-1.5 mb-2 border border-[#CBD5E1] checkerboard">
        <img src="${dataUrl}" class="max-h-full max-w-full object-contain" />
      </div>
      <span class="text-xs font-semibold text-[#0F172A]">${item.size}x${item.size}</span>
      <span class="text-[10px] text-[#64748B] mb-2">${item.desc}</span>
    `;

    const dlBtn = document.createElement("button");
    dlBtn.className = "tl-btn-primary w-full py-1 rounded-md text-[11px]";
    dlBtn.innerText = "개별 저장";
    dlBtn.onclick = () => {
      c.toBlob((b) => b && void saveBlobToDisk(b, item.name), "image/png");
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
// 5. 병합 저장(Flatten & Export) & 클립보드 복사
// ----------------------------------------------------
async function getActiveOutputBlob(forClipboard = false): Promise<{ blob: Blob; defaultName: string } | null> {
  if (!workingImage) return null;

  if (currentTab === "paint") {
    const flattened = await flattenWorkingAndMarkings({ forcePng: forClipboard });
    if (!flattened) return null;
    const ext = getExtensionForMime(flattened.mimeType);
    const prefix = workingImage.isCutout ? "cutout-annotated" : "annotated";
    return { blob: flattened.blob, defaultName: `${prefix}-${Date.now()}.${ext}` };
  }

  if (currentTab === "viewer") {
    if (hasMarkings() || forClipboard) {
      const flattened = await flattenWorkingAndMarkings({ forcePng: forClipboard });
      if (!flattened) return null;
      const ext = getExtensionForMime(flattened.mimeType);
      const baseName = (viewerFileName.innerText || "image").replace(/\.[^.]+$/, "");
      return { blob: flattened.blob, defaultName: `${baseName}${hasMarkings() ? "-annotated" : ""}.${ext}` };
    }
    const ext = getExtensionForMime(workingImage.mimeType);
    const defaultName =
      workingImage === sourceImage
        ? viewerFileName.innerText || `image.${ext}`
        : `${workingImage.isCutout ? "cutout" : "edited"}-${Date.now()}.${ext}`;
    return { blob: workingImage.blob, defaultName };
  }

  if (currentTab === "resizer") {
    const outMime = forClipboard || workingImage.isCutout || workingImage.hasAlpha ? "image/png" : workingImage.mimeType;
    const targetW = resizerCanvas.width;
    const targetH = resizerCanvas.height;

    const exportCanvas = document.createElement("canvas");
    exportCanvas.width = targetW;
    exportCanvas.height = targetH;
    const ctx = exportCanvas.getContext("2d")!;
    ctx.clearRect(0, 0, targetW, targetH);
    if (outMime === "image/jpeg") {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, targetW, targetH);
    }
    ctx.drawImage(resizerCanvas, 0, 0);

    const blob = await canvasToBlob(exportCanvas, outMime, outMime === "image/png" ? undefined : workingImage.quality);
    const ext = getExtensionForMime(outMime);
    return blob ? { blob, defaultName: `resized-${targetW}x${targetH}.${ext}` } : null;
  }

  if (currentTab === "compressor") {
    const blob = compressedBlob || (await runCompressor());
    if (!blob) return null;
    const ext = getExtensionForMime(formatSelect.value);
    return { blob, defaultName: `compressed.${ext}` };
  }

  if (currentTab === "remover") {
    if (!removedBgBlob && !workingImage.isCutout) {
      alert("먼저 [AI 배경 제거 실행] 버튼을 눌러 배경을 제거해주세요.");
      return null;
    }
    if (hasMarkings()) {
      const flattened = await flattenWorkingAndMarkings({ forcePng: true });
      return flattened ? { blob: flattened.blob, defaultName: `cutout-annotated-${Date.now()}.png` } : null;
    }
    const cutoutBlob = removedBgBlob || workingImage.blob;
    return { blob: cutoutBlob, defaultName: "cutout-nobg.png" };
  }

  if (currentTab === "favicon") {
    const sourceCanvas = createFlattenedCanvas(false);
    if (!sourceCanvas) return null;
    const c = document.createElement("canvas");
    c.width = 32;
    c.height = 32;
    const ctx = c.getContext("2d")!;
    ctx.clearRect(0, 0, 32, 32);
    ctx.drawImage(sourceCanvas, 0, 0, 32, 32);
    const blob = await canvasToBlob(c, "image/png");
    return blob ? { blob, defaultName: "favicon-32x32.png" } : null;
  }

  return null;
}

async function ensureBlobMatchesFilePathExtension(blob: Blob, filePath: string): Promise<Blob> {
  const lower = filePath.toLowerCase();
  let targetMime: string | null = null;
  if (lower.endsWith(".png")) targetMime = "image/png";
  else if (lower.endsWith(".webp")) targetMime = "image/webp";
  else if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) targetMime = "image/jpeg";

  if (!targetMime || blob.type === targetMime) return blob;

  const tempUrl = URL.createObjectURL(blob);
  try {
    const img = await loadImageFromUrl(tempUrl);
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const ctx = c.getContext("2d")!;
    ctx.clearRect(0, 0, img.width, img.height);
    if (targetMime === "image/jpeg") {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, img.width, img.height);
    }
    ctx.drawImage(img, 0, 0);
    const converted = await canvasToBlob(c, targetMime, targetMime === "image/png" ? undefined : workingImage?.quality ?? 0.92);
    return converted || blob;
  } finally {
    URL.revokeObjectURL(tempUrl);
  }
}

async function saveBlobToDisk(blob: Blob, defaultName: string) {
  try {
    const ext = defaultName.split(".").pop()?.toLowerCase() || "png";
    const filters =
      ext === "webp"
        ? [
            { name: "WebP Image", extensions: ["webp"] },
            { name: "PNG Image (투명 지원)", extensions: ["png"] },
            { name: "JPEG Image", extensions: ["jpg", "jpeg"] },
          ]
        : ext === "jpg" || ext === "jpeg"
          ? [
              { name: "JPEG Image", extensions: ["jpg", "jpeg"] },
              { name: "PNG Image (투명 지원)", extensions: ["png"] },
              { name: "WebP Image", extensions: ["webp"] },
            ]
          : [
              { name: "PNG Image (투명 지원)", extensions: ["png"] },
              { name: "WebP Image", extensions: ["webp"] },
              { name: "JPEG Image", extensions: ["jpg", "jpeg"] },
            ];

    const filePath = await save({
      defaultPath: defaultName,
      filters,
    });

    if (!filePath) {
      console.log("저장 취소됨");
      return;
    }

    const finalBlob = await ensureBlobMatchesFilePathExtension(blob, filePath);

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
    reader.readAsDataURL(finalBlob);
  } catch (err: any) {
    alert("다이얼로그 처리 실패:\n" + err);
  }
}

saveFileBtn.addEventListener("click", async () => {
  const output = await getActiveOutputBlob(false);
  if (output) await saveBlobToDisk(output.blob, output.defaultName);
});

copyClipboardBtn.addEventListener("click", async () => {
  const output = await getActiveOutputBlob(true);
  if (!output) return;
  try {
    let pngBlob: Blob | null = null;
    if (output.blob.type === "image/png") {
      pngBlob = output.blob;
    } else {
      const imgUrl = URL.createObjectURL(output.blob);
      try {
        const img = await loadImageFromUrl(imgUrl);
        const c = document.createElement("canvas");
        c.width = img.width;
        c.height = img.height;
        const ctx = c.getContext("2d")!;
        ctx.clearRect(0, 0, img.width, img.height);
        ctx.drawImage(img, 0, 0);
        pngBlob = await canvasToBlob(c, "image/png");
      } finally {
        URL.revokeObjectURL(imgUrl);
      }
    }

    if (pngBlob) {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": pngBlob })]);
      flashButtonLabel(copyClipboardBtn, "✅ 클립보드 복사됨!", 1500);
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
  if (files && files.length > 0) void handleMultipleFiles(Array.from(files));
});

async function handleMultipleFiles(files: File[]) {
  const imgFiles = files.filter((f) => f.type.startsWith("image/") || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name));
  if (imgFiles.length === 0) return;

  viewerList = imgFiles.map((f) => ({
    name: f.name,
    loadBlob: async () => f,
  }));
  viewerIdx = 0;
  await switchTab("viewer");
  await navigateViewer(0);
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
        await switchTab("viewer");
        await loadFromBlob(blob, "clipboard.png", true);
        return;
      }
    }
  } catch { }

  try {
    const clipImg = await readImage();
    const rgba = await clipImg.rgba();
    const size = await clipImg.size();
    const c = document.createElement("canvas");
    c.width = size.width;
    c.height = size.height;
    const ctx = c.getContext("2d")!;
    ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), size.width, size.height), 0, 0);
    const blob = await canvasToBlob(c, "image/png");
    if (blob) {
      await switchTab("viewer");
      await loadFromBlob(blob, "clipboard.png", true);
    }
  } catch {
    if (showErrorAlert) {
      alert("클립보드에 복사된 이미지가 없습니다.");
    }
  }
}

pasteTriggerBtn.addEventListener("click", () => void triggerClipboardPaste(true));

window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
    void handleMultipleFiles(Array.from(e.dataTransfer.files));
  }
});

window.addEventListener("paste", (e: ClipboardEvent) => {
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.type.startsWith("image/")) {
      const file = item.getAsFile();
      if (file) {
        void (async () => {
          await switchTab("viewer");
          await loadFromBlob(file, "clipboard.png", true);
        })();
        return;
      }
    }
  }
});

window.addEventListener("keydown", async (e) => {
  if (currentTab === "viewer" && viewerList.length > 1) {
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      e.preventDefault();
      await navigateViewer(1);
      return;
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      e.preventDefault();
      await navigateViewer(-1);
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

async function loadFromBlob(blob: Blob, fileName = "image.png", resetViewerList = true) {
  const mimeType = blob.type || "image/png";
  const normalizedBlob = blob.type ? blob : new Blob([blob], { type: mimeType });

  revokeSessionUrls();
  removedBgBlob = null;
  removerInputUrl = null;
  compressedBlob = null;
  compressedForKey = "";
  resizerDirty = false;
  compressorDirty = false;
  remResultImg.classList.add("hidden");
  remPlaceholder.classList.remove("hidden");
  remSyncNotice.classList.add("hidden");
  sendRemoverToPaintBtn.classList.add("hidden");

  if (resetViewerList) {
    viewerList = [{ name: fileName, loadBlob: async () => normalizedBlob }];
    viewerIdx = 0;
    viewerFileName.innerText = fileName;
    viewerIndex.innerText = "1 / 1";
  }

  const state = await setWorkingImageFromBlob(normalizedBlob, {
    stageLabel: "원본",
    mimeType,
    quality: 0.92,
    hasAlpha: mimeType === "image/png" || mimeType === "image/webp" || mimeType === "image/gif",
    isCutout: false,
    preserveMarkings: false,
  });

  if (!state) return;
  sourceImage = state;

  emptyDropZone.classList.add("hidden");
  activeWorkspace.classList.remove("hidden");
  isViewerZoomed = false;
  viewerImg.style.transform = "scale(1)";

  await syncActiveTabView(currentTab);
}

try {
  getCurrentWebview()
    .onDragDropEvent(async (event) => {
      if (event.payload.type === "drop" && event.payload.paths.length > 0) {
        await loadSingleFileAndScanFolder(event.payload.paths[0], true);
      }
    })
    .catch(() => { });
} catch { }

async function loadInitialOpenedFile() {
  try {
    const openedFile = await invoke<string | null>("get_opened_file");
    if (openedFile) {
      await loadSingleFileAndScanFolder(openedFile, true);
    }
  } catch (err) {
    console.warn("초기 실행 파일 로드 실패:", err);
  }
}

void loadInitialOpenedFile();

// ----------------------------------------------------
// 7. 프로그램 정보 (About) 모달 제어
// ----------------------------------------------------
const aboutBtn = document.getElementById("aboutBtn");
const aboutFooterLink = document.getElementById("aboutFooterLink");
const aboutModal = document.getElementById("aboutModal");
const aboutCloseBtn = document.getElementById("aboutCloseBtn");

function openAboutModal() {
  aboutModal?.classList.remove("hidden");
}

function closeAboutModal() {
  aboutModal?.classList.add("hidden");
}

aboutBtn?.addEventListener("click", openAboutModal);
aboutFooterLink?.addEventListener("click", openAboutModal);
aboutCloseBtn?.addEventListener("click", closeAboutModal);
aboutModal?.addEventListener("click", (e) => {
  if (e.target === aboutModal) closeAboutModal();
});
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && aboutModal && !aboutModal.classList.contains("hidden")) {
    closeAboutModal();
  }
});

// 외부 링크는 앱 내부 웹뷰가 아닌 OS 기본 웹 브라우저로 열기 (Tauri v2 opener 플러그인)
document.querySelectorAll<HTMLAnchorElement>("a[data-external-url]").forEach((anchor) => {
  anchor.addEventListener("click", async (e) => {
    e.preventDefault();
    const url = anchor.dataset.externalUrl || anchor.href;
    if (!url) return;
    try {
      await openUrl(url);
    } catch (err) {
      console.error("Failed to open external URL via Tauri opener:", err);
      window.open(url, "_blank", "noopener,noreferrer");
    }
  });
});
