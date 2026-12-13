// Shared pane helpers: draggable dividers between panes and zoomable scan images.
// Loaded before the section scripts; each screen only calls into it.

// --- Stored sizes ---

// Pane sizes are kept per screen across sessions, as fractions, under `biscuit.pane.<key>`.
function loadPaneFraction(key) {
    try {
        const v = parseFloat(localStorage.getItem(`biscuit.pane.${key}`));
        return Number.isFinite(v) ? v : null;
    } catch {
        return null;
    }
}

function storePaneFraction(key, value) {
    try {
        if (value === null) localStorage.removeItem(`biscuit.pane.${key}`);
        else localStorage.setItem(`biscuit.pane.${key}`, String(Math.round(value * 1000) / 1000));
    } catch { /* storage unavailable: sizes just aren't remembered */ }
}

// --- Dragging ---

// Run one drag of `divider`: `onMove(event)` gets every pointer move until release, `onEnd` once at
// the end. Text selection and pointer events on images/iframes under the pointer are off meanwhile.
function startPaneDrag(divider, e, onMove, onEnd) {
    if (e.button !== 0) return;
    e.preventDefault(); // keeps focus in the field being edited
    divider.setPointerCapture(e.pointerId);
    divider.classList.add('is-dragging');
    document.body.classList.add('pane-dragging');
    document.body.dataset.paneDragAxis = divider.classList.contains('pane-vdivider') ? 'x' : 'y';
    divider.addEventListener('pointermove', onMove);
    divider.addEventListener('lostpointercapture', () => {
        divider.removeEventListener('pointermove', onMove);
        divider.classList.remove('is-dragging');
        document.body.classList.remove('pane-dragging');
        delete document.body.dataset.paneDragAxis;
        if (onEnd) onEnd();
    }, { once: true });
}

const PANE_MIN_FRACTION = 0.2;
const PANE_MAX_FRACTION = 0.8;

function clampFraction(v) {
    return Math.max(PANE_MIN_FRACTION, Math.min(PANE_MAX_FRACTION, v));
}

// Add a vertical divider between a `.split-view`'s `.left-pane` and `.right-pane`. Dragging sets the
// left pane's share of the split (20%-80%); double-clicking goes back to the default even split.
function initSplitDivider(split, key) {
    const left = split.querySelector(':scope > .left-pane');
    const right = split.querySelector(':scope > .right-pane');
    if (!left || !right) return;
    const divider = document.createElement('div');
    divider.className = 'pane-vdivider';
    divider.title = 'Drag to resize; double-click to reset';
    split.insertBefore(divider, right);

    const apply = (frac) => {
        left.style.flex = frac === null ? '' : `0 0 ${frac * 100}%`;
    };
    apply(loadPaneFraction(`${key}.left`));

    let frac = null;
    divider.addEventListener('pointerdown', (e) => startPaneDrag(divider, e, (ev) => {
        const rect = split.getBoundingClientRect();
        if (rect.width <= 0) return;
        frac = clampFraction((ev.clientX - rect.left) / rect.width);
        apply(frac);
    }, () => {
        if (frac !== null) storePaneFraction(`${key}.left`, frac);
        frac = null;
    }));
    divider.addEventListener('dblclick', () => {
        apply(null);
        storePaneFraction(`${key}.left`, null);
    });
}

// A horizontal divider above `panel`, between it and `above` (both children of the same flex
// column). Dragging sets the panel's height as a share of the parent, keeping at least `minPx` for
// each side; double-clicking goes back to the stylesheet's default.
function initStackDivider({ divider, panel, above, key, minPx = 80 }) {
    if (!divider || !panel || !above) return;
    divider.classList.add('pane-hdivider');
    if (!divider.title) divider.title = 'Drag to resize; double-click to reset';
    const apply = (frac) => {
        panel.style.flex = frac === null ? '' : `0 0 ${frac * 100}%`;
    };
    apply(loadPaneFraction(key));

    divider.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        const startY = e.clientY;
        const startHeight = panel.offsetHeight;
        const maxHeight = Math.max(minPx, startHeight + above.offsetHeight - minPx);
        let frac = null;
        startPaneDrag(divider, e, (ev) => {
            const parentHeight = panel.parentElement.clientHeight;
            if (parentHeight <= 0) return;
            const height = Math.max(minPx, Math.min(maxHeight, startHeight + startY - ev.clientY));
            frac = height / parentHeight;
            apply(frac);
        }, () => {
            if (frac !== null) storePaneFraction(key, frac);
        });
    });
    divider.addEventListener('dblclick', () => {
        apply(null);
        storePaneFraction(key, null);
    });
}

// Every split view that names its screen gets a divider.
document.querySelectorAll('.split-view[data-pane-key]').forEach((split) => {
    initSplitDivider(split, split.dataset.paneKey);
});

// --- Zooming scans ---

const SCAN_ZOOM_MIN = 1;
const SCAN_ZOOM_MAX = 5;

// Per page-wrap: { zoom, baseFrac } where baseFrac is the wrap's width (share of the pane) at 1x.
const scanZoomState = new WeakMap();

function scanZoomOf(wrap) {
    return scanZoomState.get(wrap)?.zoom ?? 1;
}

function paneContentWidth(pane) {
    const cs = getComputedStyle(pane);
    return pane.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
}

// Set the zoom of `wrap` inside its scrolling `pane`. With `anchor` ({clientX, clientY}) the point of
// the scan under it stays put; the wrap is scaled by width so overlays inside it scale along.
function setScanZoom(pane, wrap, zoom, anchor = null) {
    zoom = Math.max(SCAN_ZOOM_MIN, Math.min(SCAN_ZOOM_MAX, zoom));
    let state = scanZoomState.get(wrap);
    if (!state || state.zoom === 1) {
        if (zoom === 1) return;
        // Measure the unzoomed width; a hidden or still-empty wrap can't be zoomed yet.
        const contentWidth = paneContentWidth(pane);
        if (wrap.offsetWidth < 10 || contentWidth <= 0) return;
        state = { zoom: 1, baseFrac: Math.min(1, wrap.offsetWidth / contentWidth) };
        scanZoomState.set(wrap, state);
    }
    if (zoom === state.zoom) return;

    const before = anchor ? wrap.getBoundingClientRect() : null;
    state.zoom = zoom;
    if (zoom === 1) {
        wrap.style.width = '';
        wrap.classList.remove('is-zoomed');
    } else {
        wrap.style.width = `${state.baseFrac * zoom * 100}%`;
        wrap.classList.add('is-zoomed');
    }
    if (before && before.width > 0 && before.height > 0) {
        const fx = (anchor.clientX - before.left) / before.width;
        const fy = (anchor.clientY - before.top) / before.height;
        const after = wrap.getBoundingClientRect();
        pane.scrollLeft += after.left + fx * after.width - anchor.clientX;
        pane.scrollTop += after.top + fy * after.height - anchor.clientY;
    }
}

function resetScanZoom(pane, wrap) {
    setScanZoom(pane, wrap, 1);
}

// Pinch on a trackpad (ctrl+wheel in Chromium/Firefox, gesture events in Safari) or ctrl+scroll
// zooms the scan around the pointer. Plain scrolling is left alone.
function initScanZoom(pane, wrap) {
    if (!pane || !wrap) return;
    pane.addEventListener('wheel', (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        const unit = e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? pane.clientHeight : 1);
        const delta = Math.max(-25, Math.min(25, e.deltaY * unit));
        setScanZoom(pane, wrap, scanZoomOf(wrap) * Math.exp(-delta * 0.01), e);
    }, { passive: false });

    let gestureStartZoom = 1;
    pane.addEventListener('gesturestart', (e) => {
        e.preventDefault();
        gestureStartZoom = scanZoomOf(wrap);
    });
    pane.addEventListener('gesturechange', (e) => {
        e.preventDefault();
        setScanZoom(pane, wrap, gestureStartZoom * e.scale, e);
    });
}
