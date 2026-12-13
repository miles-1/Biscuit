// Annotated-scan image handling: when an assn is shown, every page is fetched as its own image and
// stacked vertically in the grading pane (CSS gaps act as the page separators). Pages are requested
// in order of proximity to the page the grader needs to see, so the relevant page appears first.

// The target page element and in-page offset backing the currently shown question line. Kept so the
// line can be re-placed when the image rescales (e.g. on window resize), since its `top` is in px.
let gradeQLineTarget = null;

// Vertical offset of a question within its page element (a scan image or a missing-page
// placeholder). Scanned questions carry `qHeight` in the image's pixels; questions on missing or
// unscanned pages only have `qFrac`, where the question was printed as a fraction of the page
// height. Null while an image has not loaded yet.
function questionOffsetInPage({ pageEl, qHeight, qFrac }) {
    const isScan = pageEl instanceof HTMLImageElement;
    if (isScan && !pageEl.naturalHeight) return null;
    if (isScan && Number.isFinite(qHeight)) return qHeight * (pageEl.clientHeight / pageEl.naturalHeight);
    return (Number.isFinite(qFrac) ? qFrac : 0) * pageEl.clientHeight;
}

// Recompute the grade question line's vertical position from the (possibly resized) target page.
function repositionGradeQLine() {
    if (!gradeQLineTarget) return;
    const { item } = gradeQLineTarget;
    const offset = questionOffsetInPage(gradeQLineTarget);
    if (!item.isConnected || offset === null) return;
    gradeQLine.style.top = `${item.offsetTop + offset - Q_LINE_OFFSET_PX}px`;
}

// Same intrinsic size and 612x792 aspect as a letter page scanned at 200 dpi, so it scales with the
// pane exactly like the scanned pages around it and scrolling lines up.
function missingPagePlaceholder(page) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.classList.add('annotated-page', 'missing-page');
    svg.setAttribute('viewBox', '0 0 612 792');
    svg.setAttribute('width', '1700');
    svg.setAttribute('height', '2200');
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', `Missing page scan (page ${page})`);
    const rect = document.createElementNS(ns, 'rect');
    for (const [k, v] of Object.entries({ x: 4, y: 4, width: 604, height: 784, rx: 6 })) rect.setAttribute(k, v);
    svg.appendChild(rect);
    const lines = [['Missing Page Scan', 'missing-page-title', 384], [`Page ${page}`, 'missing-page-num', 412]];
    for (const [text, cls, y] of lines) {
        const t = document.createElementNS(ns, 'text');
        t.classList.add(cls);
        t.setAttribute('x', '306');
        t.setAttribute('y', String(y));
        t.setAttribute('text-anchor', 'middle');
        t.textContent = text;
        svg.appendChild(t);
    }
    return svg;
}

window.addEventListener('resize', repositionGradeQLine);
// Zooming and dragging the pane divider resize the pages without a window resize.
new ResizeObserver(repositionGradeQLine).observe(gradePageWrap);

initScanZoom(gradeLeftPane, gradePageWrap);
initScanZoom(assignLeftPane, assignPageWrap);

// Pane scroll that shows the current question line the way loading the question does.
function gradeQuestionScrollTop(target = gradeQLineTarget) {
    if (!target || !target.item.isConnected) return null;
    const offset = questionOffsetInPage(target);
    if (offset === null) return null;
    return Math.max(0, target.item.offsetTop + offset - 100);
}

// "Question" button: back to the current question's line, at any zoom.
function scrollGradeToQuestion() {
    const top = gradeQuestionScrollTop();
    if (top !== null) gradeLeftPane.scrollTop = top;
    focusNavSentinel('grade-focus-sentinel');
}

// "Start" button: back to the top of the scan.
function scrollGradeToStart() {
    gradeLeftPane.scrollTo({ top: 0, left: 0 });
    focusNavSentinel('grade-focus-sentinel');
}

// The scan last shown in each pane; zoom resets when a different assn, page or question is shown.
const lastScanShown = { assign: null, grade: null };

// Build the order in which pages are requested/rendered, fanning outward from the target page:
// target, target+1, target-1, target+2, target-2, ... clamped to [1, numPages]. For the assign
// step (target page 1) this collapses to natural order (1, 2, 3, ...).
function proximityPageOrder(targetPage, numPages) {
    const order = [];
    const seen = new Set();
    const add = (p) => {
        if (p >= 1 && p <= numPages && !seen.has(p)) { seen.add(p); order.push(p); }
    };
    add(targetPage);
    for (let d = 1; d < numPages; d++) {
        add(targetPage + d);
        add(targetPage - d);
    }
    return order;
}

// Display an assn's scan. `targetPage` (1-indexed) and `qHeight` (pixel offset within that page, in
// the page's original resolution) position the question line and initial scroll; for the assign
// step these are 1 and 0 and no question line is drawn. Questions without a scanned position pass
// `qFrac` instead (see questionOffsetInPage). Pages missing from the scan get a placeholder.
async function setAssnScan(assnId, targetPage, qHeight, isAssignName, qFrac) {
    const loadingEl = isAssignName ? assignLoading : gradeLoading;
    const pageWrap = isAssignName ? assignPageWrap : gradePageWrap;
    const leftPane = isAssignName ? assignLeftPane : gradeLeftPane;
    const qLine = isAssignName ? null : gradeQLine;
    const myToken = ++scanRenderToken;

    const scanKey = JSON.stringify([assnId, targetPage, qHeight, qFrac]);
    const paneKind = isAssignName ? 'assign' : 'grade';
    if (lastScanShown[paneKind] !== scanKey) {
        lastScanShown[paneKind] = scanKey;
        resetScanZoom(leftPane, pageWrap);
    }

    loadingEl.classList.remove('hidden');
    pageWrap.classList.add('hidden');
    if (qLine) qLine.classList.add('hidden');
    if (!isAssignName) gradeQLineTarget = null;
    // Drop any pages from a previous render (the persistent q-line element stays in the wrap).
    pageWrap.querySelectorAll('.page-item').forEach(el => el.remove());

    const revealWrap = () => {
        loadingEl.classList.add('hidden');
        pageWrap.classList.remove('hidden');
    };

    let numPages;
    let missingPages;
    try {
        const res = await fetch(`/api/annotated_page_count/${assnId}`);
        if (!res.ok) {
            const msg = await res.text();
            throw new Error(msg || `Failed to load scan for assn ${assnId} (${res.status})`);
        }
        const data = await res.json();
        numPages = data.num_pages || 0;
        missingPages = new Set((data.missing_pages || []).map(Number));
    } catch (e) {
        if (myToken === scanRenderToken) revealWrap();
        throw e;
    }
    if (myToken !== scanRenderToken) return; // a newer render superseded this one
    if (numPages === 0) { revealWrap(); return; }

    // Create one element per page in natural top-to-bottom order so the stack reads correctly.
    const pageEls = {};
    for (let p = 1; p <= numPages; p++) {
        const item = document.createElement('div');
        item.classList.add('page-item');
        item.dataset.page = String(p);
        let pageEl;
        if (missingPages.has(p)) {
            pageEl = missingPagePlaceholder(p);
        } else {
            pageEl = document.createElement('img');
            pageEl.classList.add('annotated-page');
        }
        item.appendChild(pageEl);
        pageWrap.appendChild(item);
        pageEls[p] = { item, pageEl };
    }

    const positionTarget = () => {
        if (myToken !== scanRenderToken) return;
        const target = pageEls[targetPage];
        if (!target) return;
        const lineTarget = { item: target.item, pageEl: target.pageEl, qHeight, qFrac };
        const offset = questionOffsetInPage(lineTarget);
        if (offset === null) return;
        const yInWrap = target.item.offsetTop + offset;
        if (qLine) {
            gradeQLineTarget = lineTarget;
            qLine.style.top = `${yInWrap - Q_LINE_OFFSET_PX}px`;
            qLine.classList.remove('hidden');
        }
        leftPane.scrollTop = gradeQuestionScrollTop(lineTarget);
    };

    // A page's height is unknown until its image loads, and only pages stacked ABOVE the target
    // shift the target's offset. So reveal as soon as the target is up (fast first paint), but defer
    // the line placement + scroll until every page above the target has loaded; otherwise those
    // still-collapsed pages would push the target down afterward, leaving the line one page too high.
    const settled = new Set();
    let aboveRemaining = targetPage - 1;
    let targetReady = false;
    const placeWhenStable = () => {
        if (targetReady && aboveRemaining <= 0) positionTarget();
    };
    const settle = (p) => {
        if (myToken !== scanRenderToken || settled.has(p)) return;
        settled.add(p);
        if (p === targetPage) {
            targetReady = true;
            revealWrap();
        } else if (p < targetPage) {
            aboveRemaining--;
        }
        placeWhenStable();
    };

    // Kick off the requests in proximity order so the target page is fetched first. Placeholders
    // have their size up front, so they are settled straight away.
    for (const p of proximityPageOrder(targetPage, numPages)) {
        const { pageEl: img } = pageEls[p];
        if (missingPages.has(p)) { settle(p); continue; }
        img.onload = () => settle(p);
        // Treat an error as "settled" too, so a missing page above the target can't stall placement.
        img.onerror = () => settle(p);
        img.src = annotatedPagePngUrl(assnId, p);
        // A page served from the browser's HTTP cache may already be complete; onload won't refire.
        if (img.complete && img.naturalHeight > 0) settle(p);
    }
}
