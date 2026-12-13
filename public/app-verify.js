let verifyScanResults = [];
let currentVerifyIndex = 0;
let verifyCorrections = {};
let verifyAnchors = [];
let verifyFlip180 = false;
let verifyDirtyBaseline = null;
// assn id -> { page: number of questions } for every assignment version in the archive.
let verifyPageLayout = {};
// Assn ids scanned in earlier batches of this file; their pages can't be added again.
let verifyTakenAssnIds = new Set();

// Processing needs at least 6 anchors for a page's perspective fit.
const VERIFY_MIN_ANCHORS = 6;

function resetVerifySessionState() {
    verifyScanResults = [];
    verifyCorrections = {};
    verifyPageLayout = {};
    verifyTakenAssnIds = new Set();
    verifyAnchors = [];
    verifyFlip180 = false;
    verifyDirtyBaseline = null;
    currentVerifyIndex = 0;
}

function currentVerifyDraft() {
    const assn = document.getElementById('verify-assn-id');
    const pageNum = document.getElementById('verify-page-num');
    return JSON.stringify({
        assn_id: assn ? assn.value : '',
        page: pageNum ? pageNum.value : '',
        anchors: verifyAnchors,
        rotate_180: !!verifyFlip180,
    });
}

function captureVerifyDirtyBaseline() {
    verifyDirtyBaseline = currentVerifyDraft();
}

function verifyPageIsDirty() {
    if (verifyScanResults.length === 0 || verifyDirtyBaseline === null) return false;
    return currentVerifyDraft() !== verifyDirtyBaseline;
}

function confirmSaveDirtyVerifyPage() {
    if (!verifyPageIsDirty()) return true;
    if (!confirm('This page has unsaved changes. Save them?')) return false;
    return saveVerifyCorrection();
}

function confirmLeaveVerifyScans() {
    if (!confirmSaveDirtyVerifyPage()) return false;
    if (Object.keys(verifyCorrections).length > 0) {
        if (!confirm('You have page corrections that have not been finalized. Leave without applying them?')) {
            return false;
        }
    }
    resetVerifySessionState();
    clearArchiveContext();
    return true;
}

// Process Scans adds each batch into the .assn chosen there; Verify works on its latest batch.
function processedAssnPath() {
    return document.getElementById('proc-assn-path').value.trim();
}

// After processing: go straight to Verify Scans when pages need fixing, otherwise just offer it.
async function offerVerifyScans() {
    let needsReview = null;
    try {
        const res = await fetch('/api/scan_review_count', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ assn_file: processedAssnPath() }),
        });
        const data = await res.json();
        if (res.ok && data.status === 'success') needsReview = data.needs_review;
    } catch (e) {
        // Fall back to asking.
    }
    if (needsReview > 0) {
        await startVerifyScans();
    } else {
        openVerifyPrompt();
    }
}

// Entry point when clicking "Verify Scans"
async function startVerifyScans() {
    const assnPath = processedAssnPath();

    if (!assnPath) {
        showMessageModal({
            title: 'Missing Path',
            message: 'Please run Process Scans or provide a valid .assn path first.',
        });
        return false;
    }

    try {
        if (autosaveState.path && !(await closeGradingSession())) return false;
        const res = await fetch('/api/upload_grade_context', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            // Verify only reads the freshly processed .assn (Finalize rewrites it), so another
            // computer having it open is not a reason to stop here.
            body: JSON.stringify({ assn_file: assnPath, ignore_open_elsewhere: true, purpose: 'verify' })
        });
        const data = await res.json();
        
        if (data.status !== 'success') {
            throw new Error(data.message);
        }
        archiveSessionOpen = true;
        bustScanImageCache();

        // Now fetch scan results
        const scanRes = await fetch('/api/get_scan_results');
        const scanData = await scanRes.json();
        if (scanData.status !== 'success') {
            throw new Error(scanData.message);
        }

        verifyScanResults = scanData.scan_results || [];
        verifyTakenAssnIds = new Set((scanData.taken_assn_ids || []).map(Number));
        verifyCorrections = {};
        verifyAnchors = [];
        verifyFlip180 = false;
        verifyDirtyBaseline = null;
        currentVerifyIndex = 0;
        await loadVerifyPageLayout();
        
        populateVerifyDropdown();
        showSection('verify-sec');
        renderVerifyPage();
        if (missingVerifyPagesWithQuestions().length > 0) openVerifyMissingModal(false);
        return true;

    } catch (e) {
        closeVerifyPrompt();
        showMessageModal({
            title: 'Verification Failed',
            message: 'Failed to start verification: ' + e.message,
        });
        return false;
    }
}

function isVerifyPageComplete(res) {
    const corr = verifyCorrections[String(res.ppage_indx)];
    if (corr) {
        return Number.isFinite(corr.assn_id)
            && Number.isFinite(corr.page)
            && Array.isArray(corr.tiff_anchors)
            && corr.tiff_anchors.length >= VERIFY_MIN_ANCHORS;
    }
    // anchors_ok may be missing on older archives; treat missing as OK when identified.
    return Boolean(res.identified && res.anchors_ok !== false);
}

function failedVerifyIndices() {
    const failed = [];
    verifyScanResults.forEach((res, i) => {
        if (!isVerifyPageComplete(res)) failed.push(i);
    });
    return failed;
}

function updateVerifyNextFailedBtn() {
    const btn = document.getElementById('verify-next-failed-btn');
    if (!btn) return;
    const remaining = failedVerifyIndices().length;
    btn.textContent = `Next Failed (${remaining || 'None'} Remaining)`;
    btn.disabled = remaining === 0;
}

async function loadVerifyPageLayout() {
    try {
        const res = await fetch('/api/assn_page_layout');
        const data = await res.json();
        verifyPageLayout = res.ok && data.status === 'success' ? (data.layout || {}) : {};
    } catch (e) {
        verifyPageLayout = {};
    }
}

// The assignment page a remaining scan page will be processed as, once pending corrections apply.
function verifyPagePlacement(res) {
    const corr = verifyCorrections[String(res.ppage_indx)];
    if (corr && !corr.delete && Number.isFinite(corr.assn_id) && Number.isFinite(corr.page)) {
        return { assnId: corr.assn_id, page: corr.page };
    }
    if (res.identified) return { assnId: Number(res.assn_id), page: Number(res.page) };
    return null;
}

// Pages that no scan page will be processed as, for every assignment with at least one scanned
// page (assignments with none were not handed in). As [{ assnId, page, nQuestions }].
function missingVerifyPages() {
    const present = new Map();
    for (const res of verifyScanResults) {
        const at = verifyPagePlacement(res);
        if (!at) continue;
        if (!present.has(at.assnId)) present.set(at.assnId, new Set());
        present.get(at.assnId).add(at.page);
    }
    const missing = [];
    for (const assnId of [...present.keys()].sort((a, b) => a - b)) {
        const layout = verifyPageLayout[String(assnId)] || {};
        for (const page of Object.keys(layout).map(Number).sort((a, b) => a - b)) {
            if (!present.get(assnId).has(page)) {
                missing.push({ assnId, page, nQuestions: Number(layout[page]) || 0 });
            }
        }
    }
    return missing;
}

function missingVerifyPagesWithQuestions() {
    return missingVerifyPages().filter(m => m.nQuestions > 0);
}

// "Assn 12: pages 2 and 4" per line, grouped by assignment.
function describeMissingPages(missing, withQuestionCounts) {
    const byAssn = new Map();
    for (const m of missing) {
        if (!byAssn.has(m.assnId)) byAssn.set(m.assnId, []);
        byAssn.get(m.assnId).push(m);
    }
    return [...byAssn.entries()].map(([assnId, ms]) => {
        const pages = ms.map(m => withQuestionCounts
            ? `${m.page} (${m.nQuestions} question${m.nQuestions === 1 ? '' : 's'})`
            : String(m.page));
        return `Assn ${assnId}: page${ms.length === 1 ? '' : 's'} ${formatPageList(pages)}`;
    });
}

// Missing pages without questions lose nothing, so they are dropped without asking.
function omittedBlankPagesNote() {
    const blank = missingVerifyPages().filter(m => m.nQuestions === 0);
    if (blank.length === 0) return '';
    return `\n\nMissing pages without questions were omitted:\n${describeMissingPages(blank, false).join('\n')}`;
}

function updateVerifyMissingBtn() {
    const btn = document.getElementById('verify-missing-btn');
    if (!btn) return;
    const n = missingVerifyPagesWithQuestions().length;
    btn.classList.toggle('hidden', n === 0);
    btn.textContent = `Missing Pages (${n})`;
}

function closeVerifyMissingModal() {
    const modal = document.getElementById('verify-missing-modal');
    if (modal) modal.classList.add('hidden');
}

// `forFinalize` shows the choice to omit the missing pages and finalize; otherwise it only informs.
function openVerifyMissingModal(forFinalize) {
    const modal = document.getElementById('verify-missing-modal');
    const body = document.getElementById('verify-missing-body');
    const omitBtn = document.getElementById('verify-omit-btn');
    const omitWrap = document.getElementById('verify-omit-wrap');
    if (!modal || !body || !omitBtn || !omitWrap) return;
    const missing = missingVerifyPagesWithQuestions();
    const blank = missingVerifyPages().filter(m => m.nQuestions === 0);
    const unresolved = failedVerifyIndices().length;

    const parts = [];
    if (missing.length > 0) {
        parts.push(`<p>These pages have questions but were not found in the scan:</p>`);
        parts.push(`<ul>${describeMissingPages(missing, true).map(line => `<li>${escapeHtml(line)}</li>`).join('')}</ul>`);
    } else {
        parts.push(`<p>No pages with questions are missing.</p>`);
    }
    if (unresolved > 0) {
        parts.push(`<p class="verify-missing-warning">${unresolved} scan page${unresolved === 1 ? ' is' : 's are'} still unidentified or ${unresolved === 1 ? 'has' : 'have'} failed anchors, and may be the missing pages. Use Next Failed to identify, fix, or delete ${unresolved === 1 ? 'it' : 'them'}.</p>`);
    }
    if (blank.length > 0) {
        parts.push(`<p>Missing pages without questions will be omitted automatically: ${escapeHtml(describeMissingPages(blank, false).join('; '))}.</p>`);
    }
    if (missing.length > 0) {
        parts.push(`<p>If you omit the missing pages, their questions are graded by hand with no scan, and the feedback PDFs mark those pages as omitted.</p>`);
    }
    body.innerHTML = parts.join('');

    omitWrap.classList.toggle('hidden', !forFinalize);
    omitBtn.disabled = unresolved > 0;
    omitWrap.title = unresolved > 0
        ? 'Identify, fix, or delete the remaining unidentified pages first.'
        : '';
    omitBtn.onclick = () => {
        closeVerifyMissingModal();
        runFinalizeScans();
    };
    modal.classList.remove('hidden');
}

function nextFailedVerifyPage() {
    const failed = failedVerifyIndices();
    if (failed.length === 0) return;
    const next = failed.find(i => i > currentVerifyIndex) ?? failed[0];
    if (next === currentVerifyIndex) return;
    if (!confirmSaveDirtyVerifyPage()) return;
    currentVerifyIndex = next;
    renderVerifyPage();
}

function populateVerifyDropdown() {
    updateVerifyNextFailedBtn();
    updateVerifyMissingBtn();
    const items = verifyScanResults.map(res => ({
        label: `Page ${res.ppage_indx}`,
        isComplete: isVerifyPageComplete(res),
    }));
    renderStatusDropdown('verify-page-dropdown', items, currentVerifyIndex, (index) => {
        if (index === currentVerifyIndex) return;
        if (!confirmSaveDirtyVerifyPage()) {
            populateVerifyDropdown();
            return;
        }
        currentVerifyIndex = index;
        renderVerifyPage();
    });
    fitWorkspaceToolbars();
}

function prevVerifyPage() {
    if (currentVerifyIndex > 0) {
        if (!confirmSaveDirtyVerifyPage()) return;
        currentVerifyIndex--;
        renderVerifyPage();
    }
}

function nextVerifyPage() {
    if (currentVerifyIndex < verifyScanResults.length - 1) {
        if (!confirmSaveDirtyVerifyPage()) return;
        currentVerifyIndex++;
        renderVerifyPage();
    }
}

function formatPageList(pages) {
    const nums = (Array.isArray(pages) ? pages : []).map(String);
    if (nums.length <= 1) return nums.join("");
    if (nums.length === 2) return `${nums[0]} and ${nums[1]}`;
    return `${nums.slice(0, -1).join(", ")}, and ${nums[nums.length - 1]}`;
}

function unidentifiedStatusText(page) {
    const err = page.identify_error;
    const assnId = page.decoded_assn_id;
    const pageNum = page.decoded_page;
    if (err === "unknown_assn") {
        return `Unidentified (assn ${assnId} does not exist)`;
    }
    if (err === "unknown_page") {
        return `Unidentified (assn ${assnId} page ${pageNum} does not exist)`;
    }
    if (err === "assn_in_earlier_batch") {
        return `Unidentified (assn ${assnId} was scanned in an earlier batch)`;
    }
    if (err === "duplicate") {
        return `Unidentified (duplicate of pages ${formatPageList(page.duplicate_ppages)} as assn ${assnId} page ${pageNum})`;
    }
    return "Unidentified (data matrix failed)";
}

function applyVerifyFlipVisual() {
    const wrap = document.getElementById('verify-page-wrap');
    const btn = document.getElementById('verify-flip-btn');
    if (wrap) wrap.classList.toggle('is-flipped', !!verifyFlip180);
    if (btn) btn.textContent = verifyFlip180 ? 'Undo Flip' : 'Flip 180°';
}

function toggleVerifyFlip() {
    verifyFlip180 = !verifyFlip180;
    applyVerifyFlipVisual();
}

function deleteVerifyPage() {
    if (verifyScanResults.length === 0) return;
    const page = verifyScanResults[currentVerifyIndex];
    if (!confirm('Delete this page from the scan? It will be omitted when you Finalize Scans.')) return;
    verifyCorrections[String(page.ppage_indx)] = { delete: true };
    verifyScanResults.splice(currentVerifyIndex, 1);
    if (currentVerifyIndex >= verifyScanResults.length) {
        currentVerifyIndex = Math.max(0, verifyScanResults.length - 1);
    }
    verifyDirtyBaseline = null;
    renderVerifyPage();
}

// Zooming the scan (app-panes.js); it resets when another page is shown.
const verifyLeftPane = document.getElementById('verify-left-pane');
const verifyPageWrap = document.getElementById('verify-page-wrap');
initScanZoom(verifyLeftPane, verifyPageWrap);
let verifyZoomPageKey = null;

function renderVerifyPage() {
    const loading = document.getElementById('verify-loading');
    const img = document.getElementById('verify-img');
    const overlay = document.getElementById('verify-anchors-overlay');
    const status = document.getElementById('verify-status');
    const assnIdInput = document.getElementById('verify-assn-id');
    const pageNumInput = document.getElementById('verify-page-num');

    populateVerifyDropdown();

    if (verifyScanResults.length === 0) {
        if (loading) loading.classList.add('hidden');
        if (img) img.classList.add('hidden');
        if (overlay) overlay.innerHTML = '';
        if (status) {
            status.textContent = 'No pages left in this scan.';
            status.style.color = '#dc2626';
        }
        verifyFlip180 = false;
        applyVerifyFlipVisual();
        verifyDirtyBaseline = null;
        return;
    }
    const page = verifyScanResults[currentVerifyIndex];

    const zoomPageKey = `${page.ppage_indx}|${page.image_path}`;
    if (zoomPageKey !== verifyZoomPageKey) {
        verifyZoomPageKey = zoomPageKey;
        resetScanZoom(verifyLeftPane, verifyPageWrap);
    }

    loading.classList.remove('hidden');
    img.classList.add('hidden');
    
    // Reset inputs
    verifyAnchors = [];
    overlay.innerHTML = '';
    
    // Load correction if exists, otherwise defaults
    const c_key = String(page.ppage_indx);
    const existingCorrection = verifyCorrections[c_key];
    verifyFlip180 = existingCorrection
        ? !!existingCorrection.rotate_180 !== pageShownRotated(page)
        : false;
    applyVerifyFlipVisual();
    
    if (existingCorrection && !existingCorrection.delete) {
        assnIdInput.value = existingCorrection.assn_id;
        pageNumInput.value = existingCorrection.page;
        verifyAnchors = Array.isArray(existingCorrection.tiff_anchors)
            ? anchorsBetweenShownAndScan(page, existingCorrection.tiff_anchors)
            : computerAnchorsForPage(page);
        status.textContent = "Corrected (Pending Finalize)";
        status.style.color = "#d97706"; // Amber
    } else if (page.identified && page.anchors_ok !== false) {
        assnIdInput.value = page.assn_id;
        pageNumInput.value = page.page;
        status.textContent = page.auto_rotated ? "Identified (rotated 180° automatically)" : "Identified";
        status.style.color = "#16a34a";
        verifyAnchors = computerAnchorsForPage(page);
    } else {
        if (page.identified) {
            assnIdInput.value = page.assn_id;
            pageNumInput.value = page.page;
            status.textContent = "Anchors failed — enter ID/page and mark anchors";
            verifyAnchors = computerAnchorsForPage(page);
        } else {
            assnIdInput.value = page.decoded_assn_id ?? "";
            pageNumInput.value = page.decoded_page ?? "";
            status.textContent = unidentifiedStatusText(page);
            verifyAnchors = computerAnchorsForPage(page);
        }
        status.style.color = "#dc2626";
    }

    img.onload = () => {
        loading.classList.add('hidden');
        img.classList.remove('hidden');
        drawVerifyAnchors();
        captureVerifyDirtyBaseline();
    };
    img.removeAttribute('src');
    img.src = annotatedImageUrl(page.image_path);
    focusNavSentinel('verify-focus-sentinel');
    if (!img.src) captureVerifyDirtyBaseline();
}

function computerAnchorsForPage(page) {
    if (!Array.isArray(page?.tiff_anchors)) return [];
    return page.tiff_anchors.map((a) => [...a]);
}

// The shown image is already turned when processing rotated the page (e.g. it was found upside
// down), but corrections are applied to the original scan. The flip and the anchors are kept
// relative to the shown image here and converted when a correction is saved or loaded.
function pageShownRotated(page) {
    return page?.rotated_180 === true;
}

function anchorsBetweenShownAndScan(page, anchors) {
    if (!pageShownRotated(page)) return anchors.map((a) => [...a]);
    return anchors.map(([x, y]) => [page.width - x, page.height - y]);
}

function handleVerifyClick(e) {
    const img = e.target;
    const rect = img.getBoundingClientRect();
    const scaleX = img.naturalWidth / rect.width;
    const scaleY = img.naturalHeight / rect.height;
    const xLayout = (e.clientX - rect.left) * scaleX;
    const yLayout = (e.clientY - rect.top) * scaleY;
    const x = verifyFlip180 ? (img.naturalWidth - xLayout) : xLayout;
    const y = verifyFlip180 ? (img.naturalHeight - yLayout) : yLayout;
    const hitR2 = 18 * 18;
    const hitIndex = verifyAnchors.findIndex(([ax, ay]) => {
        const dx = (ax - x) / scaleX;
        const dy = (ay - y) / scaleY;
        return (dx * dx + dy * dy) <= hitR2;
    });
    if (hitIndex >= 0) {
        verifyAnchors.splice(hitIndex, 1);
    } else if (verifyAnchors.length < 14) {
        verifyAnchors.push([x, y]);
    }
    drawVerifyAnchors();
}

function resetVerifyAnchors() {
    const page = verifyScanResults[currentVerifyIndex];
    verifyAnchors = computerAnchorsForPage(page);
    drawVerifyAnchors();
}

function drawVerifyAnchors() {
    const overlay = document.getElementById('verify-anchors-overlay');
    const img = document.getElementById('verify-img');
    const countEl = document.getElementById('verify-anchor-count');
    overlay.innerHTML = '';
    if (countEl) countEl.textContent = String(verifyAnchors.length);

    if (!img.naturalWidth || img.naturalWidth === 0) return;

    const imgRect = img.getBoundingClientRect();
    const overlayRect = overlay.getBoundingClientRect();
    const scaleX = imgRect.width / img.naturalWidth;
    const scaleY = imgRect.height / img.naturalHeight;
    const offsetX = imgRect.left - overlayRect.left;
    const offsetY = imgRect.top - overlayRect.top;

    verifyAnchors.forEach((pt) => {
        const marker = document.createElement('div');
        marker.className = 'verify-anchor-marker';
        marker.style.left = `${offsetX + pt[0] * scaleX}px`;
        marker.style.top = `${offsetY + pt[1] * scaleY}px`;
        overlay.appendChild(marker);
    });
}

// Window resize, zooming and the pane divider should redraw anchors to match the new image size
function redrawVerifyAnchorsIfShown() {
    const verifySec = document.getElementById('verify-sec');
    if (verifySec && !verifySec.classList.contains('hidden')) {
        drawVerifyAnchors();
    }
}
window.addEventListener('resize', redrawVerifyAnchorsIfShown);
new ResizeObserver(redrawVerifyAnchorsIfShown).observe(document.getElementById('verify-img'));

async function clearArchiveContext() {
    try {
        await fetch('/api/clear_archive_context', { method: 'POST' });
    } catch (e) {
        console.error(e);
    }
    archiveSessionOpen = false;
}

async function leaveVerifyScans() {
    showSection('process-sec');
}

function saveVerifyCorrection() {
    if (verifyScanResults.length === 0) return false;
    const page = verifyScanResults[currentVerifyIndex];
    const assnIdInput = document.getElementById('verify-assn-id').value;
    const pageNumInput = document.getElementById('verify-page-num').value;
    
    if (!assnIdInput || !pageNumInput) {
        showMessageModal({
            title: 'Missing Fields',
            message: 'Please provide both Assn ID and Page Number.',
        });
        return false;
    }

    if (verifyTakenAssnIds.has(parseInt(assnIdInput))) {
        showMessageModal({
            title: 'Assn Already Scanned',
            message: `Assn ${parseInt(assnIdInput)} was scanned in an earlier batch.`,
        });
        return false;
    }

    if (verifyAnchors.length < VERIFY_MIN_ANCHORS) {
        showMessageModal({
            title: 'More Anchors Needed',
            message: `Please mark at least ${VERIFY_MIN_ANCHORS} anchor positions on the image.`,
        });
        return false;
    }
    
    const correction = {
        assn_id: parseInt(assnIdInput),
        page: parseInt(pageNumInput),
        tiff_anchors: anchorsBetweenShownAndScan(page, verifyAnchors),
        rotate_180: verifyFlip180 !== pageShownRotated(page),
    };
    
    verifyCorrections[String(page.ppage_indx)] = correction;
    renderVerifyPage(); // To update status text
    return true;
}

async function finalizeScans() {
    if (!confirmSaveDirtyVerifyPage()) return;
    if (missingVerifyPagesWithQuestions().length > 0) {
        openVerifyMissingModal(true);
        return;
    }
    await runFinalizeScans();
}

async function runFinalizeScans() {
    const blankPagesNote = omittedBlankPagesNote();
    const pending = Object.keys(verifyCorrections).length;
    if (pending === 0) {
        // No corrections, just go back to main menu or wherever
        showMessageModal({
            title: 'Verification Complete',
            message: 'No corrections made. Verification complete.' + blankPagesNote,
        });
        resetVerifySessionState();
        await clearArchiveContext();
        showSection('main-menu');
        return;
    }

    const tiffPath = document.getElementById('proc-tiff-path').value;
    const assnPath = processedAssnPath();
    const guessNames = !!document.getElementById('proc-guess-names').checked;

    const spinner = document.getElementById('finalize-scans-spinner');
    const label = document.getElementById('finalize-scans-label');
    spinner.classList.remove('hidden');
    label.textContent = 'Reprocessing...';

    // Disconnect old socket if any
    if (activeProcessSocket && activeProcessSocket.readyState <= WebSocket.OPEN) {
        activeProcessSocket.close(1000, "Starting new process run");
    }

    const ws = new WebSocket(`ws://${location.host}/api/ws_process`);
    activeProcessSocket = ws;
    ws.onopen = () => ws.send(JSON.stringify({
        tiff_file: tiffPath,
        assn_file: assnPath,
        corrections: verifyCorrections,
        guess_names: guessNames,
        guess_remaining_names: guessNames && procGuessRemainingNames(),
        // Finalize replaces the batch Verify showed; earlier batches stay as they are.
        rerun_last_batch: true,
    }));
    
    let fullOutput = "";
    ws.onmessage = (event) => {
        fullOutput += event.data;
        if (String(event.data).trim() === "Done") {
            ws.close(1000, "Run complete");
        }
    };
    ws.onerror = (error) => {
        showMessageModal({
            title: 'Error',
            message: 'Error reprocessing scans: ' + error,
        });
    };
    ws.onclose = async () => {
        spinner.classList.add('hidden');
        label.textContent = 'Finalize Scans';
        if (activeProcessSocket === ws) activeProcessSocket = null;
        const errorAt = fullOutput.startsWith('Error:') ? 0 : fullOutput.indexOf('\nError:');
        if (errorAt >= 0) {
            // Stay on the page so the corrections are not lost.
            showMessageModal({
                title: 'Finalize Failed',
                message: 'Reprocessing scans failed, so the .assn file was left as it was:\n\n'
                    + fullOutput.slice(errorAt).split(/\n\s*Stacktrace:/)[0].replace(/\s*Done\s*$/, '').trim(),
            });
            return;
        }
        // Processing closed the file Verify had open and wrote a new .assn; make sure the session is gone.
        await clearArchiveContext();
        resetVerifySessionState();
        showMessageModal({
            title: 'Success',
            message: 'Scans finalized successfully!' + blankPagesNote,
        });
        showSection('main-menu');
    };
}
