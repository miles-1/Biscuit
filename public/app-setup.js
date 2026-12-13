// Main-menu navigation, the file-picker modal, name-field helpers, and the
// generate-assignments and process-scans websocket runs.

const WORKFLOW_VIEWBOX = { w: 554.393597012, h: 642.750550576 };
// Slots were a bit high/left vs the diagram; nudge buttons into place.
const WORKFLOW_BTN_SHIFT = { x: 28, y: 28 };
const WORKFLOW_SLOTS = {
    1: { x: 0, y: 0, w: 315, h: 54 },
    2: { x: 0, y: 218.560058594, w: 315, h: 54 },
    3: { x: 0, y: 335.872070313, w: 315, h: 54 },
};

const WORKFLOW_STEP_TOOLTIPS = {
    'assignment-pdfs': 'Step [1] generates one pdf for every assignment version (plus the key).',
    'students-complete': 'Each student gets a unique version of the assignment. Notes:\n - Multiple copies of the same version should not be distributed to students.',
    'scan-file': 'Scan all student pages as a single multi-page `.tiff` or `.pdf`, or as a folder of `.png` / `.jpeg` / `.tiff` / `.pdf` files (page order is the natural filename order; subfolders are ignored). Notes:\n - Preferrably, use a scan resolution at least 200 dpi. PDFs are rasterized at 200 dpi.\n - This scan will be converted to a pure black-and-white photo (not greyscale) so no need to use a different color setting than that.\n - If the assignments have staples in the corner, you can physically cut the corner of the assignment to remove the staple. The remaining anchor boxes (black dots around perimeter) will be sufficient for recognition. If you do this, consider feeding pages into the scanner backwards to give scanner a full edge to work with.',
    'assnversions': 'Step [1] generates this `.assn` file alongside the assignment versions `.pdf`s. It holds where questions and answer bubbles are physically located in the assignments, and no scans yet.',
    'assn': 'The same `.assn` file from step [1], after step [2] adds scans to it: scanned pages of student work, computer-detected answers, and all other information required for grading.\n - Run step [2] once per batch of scans (for example, one per class period) into the same file. Grading work, names and feedback templates are shared across all batches.',
    'feedback-pdfs': 'Step [3] generates these per-student feedback `.pdf`s exported after grading.\n - #drive If the class roster included an `Email` column when the assignment was created (see step [1]), Finish & Export can upload PDFs under `Biscuit/class_name` in Google Drive after a one-time Google account link.',
    'grades-csvs': 'Step [3] exports two scores spreadsheets: one detailed version with per-question information, and a second with student totals.\n - #canvas If the class roster included an `ID` column when the assignment was created (see step [1]), the second spreadsheet can be uploaded directly to Canvas for score submission.',
    'training-data': '_(Optional)_ #namereader Handwriting samples for name recognition, kept by the app in a folder next to the class roster with one subfolder per student. Step [3] adds to it every time you Finish & Export: crops of the printed name line from each scan, plus crops from the handwritten name table if your assignment included one (see step [1]). Samples already stored for a student are skipped, so processing later batches of scans grows the folder instead of replacing it.',
    'namereader': '_(Optional)_ #namereader Classes → Train… trains this file, a neural network that identifies student names, from the handwriting stored for a class. It is large and can take significant time to generate, but the app keeps it next to the class roster and only one is needed per class. Once handwriting has been added for new students, fine-tuning folds them in without starting over.\n - #usenamereader Step [2] can then guess written names for future assignments in that class.',
};

const WORKFLOW_BUTTON_TOOLTIPS = {
    1: 'Create or upload a master file (`.json`) that contains assignment information. From this, build randomized assignment `.pdf`s and the `.assn` file that steps [2] and [3] use.\n - #namereader When creating the assignment, you can include a question where students will hand-write their names multiple times to be used for identifying their names on future assignments.\nOptionally select a class so its roster (a `.csv` file) is bundled into the archive.\n - #canvas If the roster has an `ID` header, the final grades `.csv` export can be used to import those scores into Canvas.\n - #drive If the roster has an `Email` header, the feedback `.pdf`s can be exported to a per-student Google Drive folder (read-only) automatically shared with them.',
    2: 'Read scanned pages, locate bubbles/anchors, and add them to the assignment\'s `.assn` file for grading. Each run adds one batch of scans to the same file, so later batches (for example, another class period) can be added even after grading has started.\n - #usenamereader With "Guess student names" checked, the name reader trained for this assignment\'s class guesses names from the name line and stores them on each assignment in grading data. On a later batch, "Guess from remaining names" only picks students who do not already have an assignment in the file. These should be manually verified.',
    3: 'Assign student names and enter/review grades for each question. Produce feedback files and score spreadsheets.\n - #namereader Finish & Export also files this assignment\'s handwriting samples under the class, ready for Classes → Train….',
};

const WORKFLOW_TAG_REPLACEMENTS = {
    '#usenamereader': '<span class="tt-tag tt-tag-usenamereader" title="Use name reader">*</span>',
    '#canvas': '<span class="tt-tag tt-tag-canvas" title="Canvas">*</span>',
    '#drive': '<span class="tt-tag tt-tag-drive" title="Google Drive">*</span>',
    '#namereader': '<span class="tt-tag tt-tag-namereader" title="Name reader">*</span>',
};

function escapeHtml(text) {
    return String(text)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// Lightweight markup for workflow tooltips:
// `code`, _italics_, lines starting with " - " as bullets, plain newlines as <br>,
// and #canvas/#drive/#namereader/#usenamereader markers.
function formatWorkflowTooltipHtml(raw) {
    let text = escapeHtml(raw);
    // Longer tags first so #usenamereader is not partially matched as #namereader.
    text = text.replace(
        /#usenamereader|#canvas|#drive|#namereader/g,
        (tag) => WORKFLOW_TAG_REPLACEMENTS[tag] || tag
    );

    // Protect `code` spans so italics / list parsing cannot alter their contents.
    const codeParts = [];
    text = text.replace(/`([^`]+)`/g, (_, code) => {
        const idx = codeParts.length;
        codeParts.push(`<code>${code}</code>`);
        return `\0CODE${idx}\0`;
    });

    text = text.replace(/_([^_\n]+)_/g, '<em>$1</em>');

    const lines = text.split('\n');
    const parts = [];
    let listItems = [];
    const flushList = () => {
        if (!listItems.length) return;
        parts.push(`<ul>${listItems.map((item) => `<li>${item}</li>`).join('')}</ul>`);
        listItems = [];
    };
    for (const line of lines) {
        const bullet = line.match(/^\s*-\s+(.*)$/);
        if (bullet) {
            listItems.push(bullet[1]);
            continue;
        }
        flushList();
        // Keep empty lines so plain `\n` / `\n\n` become visual breaks via join('<br>').
        parts.push(line);
    }
    flushList();

    return parts.join('<br>').replace(/\0CODE(\d+)\0/g, (_, i) => codeParts[Number(i)]);
}

function pct(n, total) {
    return `${(n / total) * 100}%`;
}

function getWorkflowTooltipEl() {
    let tip = document.getElementById('workflow-tooltip');
    if (tip) return tip;
    tip = document.createElement('div');
    tip.id = 'workflow-tooltip';
    tip.className = 'workflow-tooltip hidden';
    tip.setAttribute('role', 'tooltip');
    document.body.appendChild(tip);
    return tip;
}

function showWorkflowTooltip(text, clientX, clientY) {
    const tip = getWorkflowTooltipEl();
    tip.innerHTML = formatWorkflowTooltipHtml(text);
    tip.classList.remove('hidden');
    const pad = 14;
    const rect = tip.getBoundingClientRect();
    let left = clientX + pad;
    let top = clientY + pad;
    if (left + rect.width > window.innerWidth - 8) left = clientX - rect.width - pad;
    if (top + rect.height > window.innerHeight - 8) top = clientY - rect.height - pad;
    tip.style.left = `${Math.max(8, left)}px`;
    tip.style.top = `${Math.max(8, top)}px`;
}

function hideWorkflowTooltip() {
    const tip = document.getElementById('workflow-tooltip');
    if (tip) tip.classList.add('hidden');
}

function bindWorkflowStepTooltips(svg) {
    svg.querySelectorAll('.step-with-tt[id]').forEach((el) => {
        const text = WORKFLOW_STEP_TOOLTIPS[el.id] || `Filler tooltip for “${el.id}”.`;
        el.addEventListener('pointerenter', (e) => showWorkflowTooltip(text, e.clientX, e.clientY));
        el.addEventListener('pointermove', (e) => showWorkflowTooltip(text, e.clientX, e.clientY));
        el.addEventListener('pointerleave', hideWorkflowTooltip);
    });
}

function bindWorkflowButtonTooltips() {
    document.querySelectorAll('.menu-btn[data-slot]').forEach((btn) => {
        if (btn.dataset.ttBound === 'true') return;
        btn.dataset.ttBound = 'true';
        const text = WORKFLOW_BUTTON_TOOLTIPS[btn.dataset.slot] || 'Filler button tooltip.';
        const onMove = (e) => {
            if (!document.getElementById('menu-stage')?.classList.contains('workflow-mode')) {
                hideWorkflowTooltip();
                return;
            }
            showWorkflowTooltip(text, e.clientX, e.clientY);
        };
        btn.addEventListener('pointerenter', onMove);
        btn.addEventListener('pointermove', onMove);
        btn.addEventListener('pointerleave', hideWorkflowTooltip);
    });
}

function applyWorkflowButtonLayout(enabled) {
    const stage = document.getElementById('menu-stage');
    const host = document.getElementById('workflow-host');
    if (!stage || !host) return;
    stage.classList.toggle('workflow-mode', enabled);
    host.classList.toggle('hidden', !enabled);
    host.setAttribute('aria-hidden', enabled ? 'false' : 'true');
    if (!enabled) hideWorkflowTooltip();
    document.querySelectorAll('.menu-btn[data-slot]').forEach((btn) => {
        const slot = WORKFLOW_SLOTS[btn.dataset.slot];
        if (!slot) return;
        if (enabled) {
            btn.style.left = pct(slot.x + WORKFLOW_BTN_SHIFT.x, WORKFLOW_VIEWBOX.w);
            btn.style.top = pct(slot.y + WORKFLOW_BTN_SHIFT.y, WORKFLOW_VIEWBOX.h);
            btn.style.width = pct(slot.w, WORKFLOW_VIEWBOX.w);
            btn.style.height = pct(slot.h, WORKFLOW_VIEWBOX.h);
        } else {
            btn.style.left = '';
            btn.style.top = '';
            btn.style.width = '';
            btn.style.height = '';
        }
    });
}

async function ensureWorkflowSvgLoaded() {
    const host = document.getElementById('workflow-host');
    if (!host || host.dataset.loaded === 'true') return;
    const res = await fetch('workflow.svg');
    if (!res.ok) throw new Error(`Could not load workflow.svg (${res.status})`);
    host.innerHTML = await res.text();
    const svg = host.querySelector('svg');
    if (svg) {
        svg.removeAttribute('width');
        svg.removeAttribute('height');
        svg.classList.add('workflow-svg');
        svg.setAttribute('role', 'img');
        svg.setAttribute('aria-label', 'Biscuit workflow diagram');
        bindWorkflowStepTooltips(svg);
    }
    host.dataset.loaded = 'true';
}

function initWorkflowToggle() {
    const checkbox = document.getElementById('show-workflow');
    if (!checkbox) return;
    bindWorkflowButtonTooltips();
    // Pre-fetch workflow.svg in the background so toggle is instantaneous
    ensureWorkflowSvgLoaded().catch(() => {});

    checkbox.addEventListener('change', () => {
        applyWorkflowButtonLayout(checkbox.checked);
        if (checkbox.checked) {
            ensureWorkflowSvgLoaded().catch((err) => {
                console.error(err);
                checkbox.checked = false;
                applyWorkflowButtonLayout(false);
                showMessageModal({
                    title: 'Error',
                    message: `Could not load workflow diagram: ${err.message || err}`,
                });
            });
        }
    });
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initWorkflowToggle);
} else {
    initWorkflowToggle();
}

// General functions

function showSection(id) {
    const leavingBuilder = builderSection && !builderSection.classList.contains('hidden') && id !== 'builder-sec';
    const verifySectionEl = document.getElementById('verify-sec');
    const leavingVerify = verifySectionEl && !verifySectionEl.classList.contains('hidden') && id !== 'verify-sec';
    if (leavingVerify && !skipVerifyLeaveConfirm && typeof confirmLeaveVerifyScans === 'function') {
        if (!confirmLeaveVerifyScans()) return;
    }
    skipVerifyLeaveConfirm = false;
    if (id !== 'generate-sec' && activeGenerateSocket && activeGenerateSocket.readyState <= WebSocket.OPEN) {
        activeGenerateSocket.close(1000, "Leaving generate section");
    }
    if (id !== 'process-sec' && id !== 'verify-sec' && activeProcessSocket && activeProcessSocket.readyState <= WebSocket.OPEN) {
        activeProcessSocket.close(1000, "Leaving process section");
    }
    if (id !== 'namereader-sec' && activeTrainSocket && activeTrainSocket.readyState <= WebSocket.OPEN) {
        activeTrainSocket.close(1000, "Leaving name recognition section");
    }
    mainMenu.classList.add('hidden');
    generateSection.classList.add('hidden');
    if (builderSection) builderSection.classList.add('hidden');
    processSection.classList.add('hidden');
    gradeSection.classList.add('hidden');
    gradingUI.classList.add('hidden');
    const verifySection = document.getElementById('verify-sec');
    if (verifySection) verifySection.classList.add('hidden');
    const namereaderSection = document.getElementById('namereader-sec');
    if (namereaderSection) namereaderSection.classList.add('hidden');
    
    if (id) {
        document.getElementById(id).classList.remove('hidden');
    }
    const classSelectSections = ['generate-sec', 'process-sec', 'namereader-sec'];
    if (classSelectSections.includes(id) && typeof refreshClassSelect === 'function') {
        refreshClassSelect().catch(() => {});
    }
    if (id === 'process-sec') {
        applyProcessModeDisabledState();
        refreshProcArchiveInfo();
    }
    if (id === 'namereader-sec') {
        refreshNameReaderClassInfo();
    }
    if (leavingBuilder && typeof cleanupBuilderPreviewOnLeave === 'function') {
        cleanupBuilderPreviewOnLeave();
    }
}

window.addEventListener('beforeunload', () => {
    if (activeGenerateSocket && activeGenerateSocket.readyState <= WebSocket.OPEN) {
        activeGenerateSocket.close(1000, "Page unloading");
    }
    if (activeProcessSocket && activeProcessSocket.readyState <= WebSocket.OPEN) {
        activeProcessSocket.close(1000, "Page unloading");
    }
    if (builderSection && !builderSection.classList.contains('hidden')) {
        try { navigator.sendBeacon('/api/cleanup_builder_preview'); } catch (_) {}
    }
});

function setStartGradingLoading(isLoading) {
    if (!startGradingBtn || !startGradingSpinner || !startGradingLabel) return;
    startGradingBtn.disabled = isLoading;
    startGradingSpinner.classList.toggle('hidden', !isLoading);
    startGradingLabel.textContent = isLoading ? "Starting..." : "Start Grading";
}

function pickFile(inputId, acceptExts) {
    currentPickerInput = inputId;
    currentPickerAcceptExts = Array.isArray(acceptExts)
        ? acceptExts.map((ext) => String(ext).toLowerCase())
        : null;
    currentPickerFolderMode = false;
    const useFolderBtn = document.getElementById('file-picker-use-folder');
    if (useFolderBtn) useFolderBtn.classList.add('hidden');
    setFilePickerTitle('Select File');
    filePicker.classList.remove('hidden');
    loadFilePickerDir(lastPickerDir);
}

function pickFolder(inputId) {
    currentPickerInput = inputId;
    currentPickerAcceptExts = null;
    currentPickerFolderMode = true;
    const useFolderBtn = document.getElementById('file-picker-use-folder');
    if (useFolderBtn) useFolderBtn.classList.remove('hidden');
    setFilePickerTitle('Select Folder');
    filePicker.classList.remove('hidden');
    loadFilePickerDir(lastPickerDir);
}

// Scans are one file (multi-page TIFF/PDF or a single image) or a whole folder of them.
function pickScanSource(inputId) {
    pickFile(inputId, SCAN_SOURCE_EXTS);
    const useFolderBtn = document.getElementById('file-picker-use-folder');
    if (useFolderBtn) useFolderBtn.classList.remove('hidden');
    setFilePickerTitle('Select Scan File or Folder');
}

const SCAN_SOURCE_EXTS = ['.tif', '.tiff', '.png', '.jpg', '.jpeg', '.pdf'];

function setFilePickerTitle(text) {
    const title = document.getElementById('file-picker-title');
    if (title) title.textContent = text;
}

function useCurrentPickerFolder() {
    const dir = document.getElementById('file-picker-dir').textContent;
    document.getElementById(currentPickerInput).value = dir;
    if (currentPickerInput === 'proc-tiff-path') {
        syncProcessNameFromTiff();
        bustScanImageCache();
    }
    closeFilePicker();
}

function closeFilePicker() {
    filePicker.classList.add('hidden');
    currentPickerAcceptExts = null;
    currentPickerFolderMode = false;
    const useFolderBtn = document.getElementById('file-picker-use-folder');
    if (useFolderBtn) useFolderBtn.classList.add('hidden');
}

function fileMatchesPickerAccept(fileName) {
    if (!currentPickerAcceptExts || !currentPickerAcceptExts.length) return true;
    const lower = String(fileName || '').toLowerCase();
    return currentPickerAcceptExts.some((ext) => lower.endsWith(ext));
}

async function loadFilePickerDir(dir) {
    try {
        const res = await fetch(`/api/list_files?dir=${encodeURIComponent(dir)}`);
        const data = await res.json();
        if (data.status === "success") {
            document.getElementById('file-picker-dir').textContent = data.current_dir;
            lastPickerDir = data.current_dir;
            const list = document.getElementById('file-picker-list');
            list.innerHTML = '';
            for (let entry of data.entries) {
                const div = document.createElement('div');
                div.className = 'file-picker-entry';
                if (entry.is_dir) {
                    div.innerHTML = `📁 <strong>${entry.name}</strong>`;
                    div.onclick = () => loadFilePickerDir(entry.path);
                } else if (!fileMatchesPickerAccept(entry.name)) {
                    div.classList.add('disabled');
                    div.innerHTML = `📄 ${entry.name}`;
                    div.title = currentPickerAcceptExts.length === 1
                        ? `Select a ${currentPickerAcceptExts[0]} file`
                        : `Select a file ending in ${currentPickerAcceptExts.join(' or ')}`;
                } else {
                    div.innerHTML = `📄 ${entry.name}`;
                    div.onclick = () => {
                        if (currentPickerInput === 'builder-load-temp') {
                            loadMasterJSONFromPath(entry.path);
                            closeFilePicker();
                            return;
                        }
                        if (currentPickerInput === 'grade-import-templates') {
                            closeFilePicker();
                            importFeedbackTemplatesFromPath(entry.path);
                            return;
                        }
                        document.getElementById(currentPickerInput).value = entry.path;
                        if (currentPickerInput === 'gen-master-path') {
                            syncGenerateNameFromPath();
                            validateMasterPath();
                        } else if (currentPickerInput === 'proc-assn-path') {
                            bustScanImageCache();
                            // A newly chosen file starts with both name-guessing boxes checked.
                            procGuessNamesAutoFor = null;
                            procGuessRemainingAutoFor = null;
                            refreshProcArchiveInfo();
                        } else if (currentPickerInput === 'proc-tiff-path') {
                            syncProcessNameFromTiff();
                            bustScanImageCache();
                        } else if (currentPickerInput === 'grade-assn-path') {
                            bustScanImageCache();
                        }
                        closeFilePicker();
                    };
                }
                list.appendChild(div);
            }
        }
    } catch(e) {console.error("Failed to list files:", e);}
}

function splitPath(path) {
    const normalized = (path || "").trim();
    const slash = normalized.lastIndexOf('/');
    if (slash < 0) return { dir: ".", file: normalized };
    if (slash === 0) return { dir: "/", file: normalized.slice(1) };
    return { dir: normalized.slice(0, slash), file: normalized.slice(slash + 1) };
}

function stripExtension(fileName, extension) {
    if (!fileName) return "";
    if (fileName.toLowerCase().endsWith(extension.toLowerCase())) {
        return fileName.slice(0, fileName.length - extension.length);
    }
    const dot = fileName.lastIndexOf('.');
    return dot > 0 ? fileName.slice(0, dot) : fileName;
}

function selectAllOnFirstClick(el) {
    if (!el) return;
    let pendingSelect = false;
    el.addEventListener('mousedown', function (e) {
        if (document.activeElement === this) return;
        if (!String(this.value || '').trim()) return;
        pendingSelect = true;
        e.preventDefault();
        this.focus();
        this.select();
    });
    el.addEventListener('mouseup', function (e) {
        if (!pendingSelect) return;
        e.preventDefault();
        this.select();
        pendingSelect = false;
    });
}

async function fileExistsInDir(dir, fileName) {
    try {
        const res = await fetch(`/api/list_files?dir=${encodeURIComponent(dir)}`);
        const data = await res.json();
        if (data.status !== "success") return false;
        return data.entries.some(e => !e.is_dir && e.name === fileName);
    } catch {
        return false;
    }
}

function setNameFieldState(inputEl, warningEl, exists, extText) {
    if (!inputEl.value.trim()) {
        inputEl.style.outline = "2px solid #f59e0b";
        warningEl.style.color = "#b45309";
        warningEl.textContent = `Please enter a file name (without ${extText}).`;
        return;
    }
    if (exists) {
        inputEl.style.outline = "2px solid #f59e0b";
        warningEl.style.color = "#b45309";
        warningEl.textContent = "Warning: file already exists and will be overwritten.";
    } else {
        inputEl.style.outline = "2px solid #16a34a";
        warningEl.style.color = "#15803d";
        warningEl.textContent = "This will create a new file.";
    }
}

function syncGenerateNameFromPath() {
    const masterPath = document.getElementById('gen-master-path').value;
    const parts = splitPath(masterPath);
    document.getElementById('gen-new-name').value = stripExtension(parts.file, ".json");
    updateGenerateNameStatus();
}

// Non-Biscuit runs write a new .assn, named after the scan source.
function syncProcessNameFromTiff() {
    if (!isNonBiscuitMode()) return;
    const tiffPath = document.getElementById('proc-tiff-path').value;
    const parts = splitPath(tiffPath);
    document.getElementById('proc-new-name').value = stripExtension(parts.file, ".tif");
    updateProcessNameStatus();
}

function isNonBiscuitMode() {
    const checkbox = document.getElementById('proc-non-biscuit');
    return !!(checkbox && checkbox.checked);
}

function setProcessControlsDisabled(container, disabled) {
    if (!container) return;
    container.classList.toggle('is-disabled', !!disabled);
    for (const el of container.querySelectorAll('input, select, button, textarea')) {
        el.disabled = !!disabled;
    }
}

function applyProcessModeDisabledState() {
    const nonBiscuit = isNonBiscuitMode();
    setProcessControlsDisabled(document.getElementById('proc-biscuit-group'), nonBiscuit);
    // Name Reader crops the printed name field, which non-Biscuit scans do not have.
    setProcessControlsDisabled(document.getElementById('proc-namereader-row'), nonBiscuit);
    const fields = document.getElementById('proc-non-biscuit-fields');
    if (fields) fields.classList.toggle('hidden', !nonBiscuit);
    // Biscuit runs add a batch to the chosen .assn; only Non-Biscuit runs name a new file.
    const nameRow = document.getElementById('proc-new-name-row');
    if (nameRow) nameRow.classList.toggle('hidden', !nonBiscuit);
    renderProcAssnStatus();
    applyProcNameReaderState();
}

function updateProcessModeUi() {
    applyProcessModeDisabledState();
    const nonBiscuit = isNonBiscuitMode();
    if (nonBiscuit) {
        if (document.getElementById('proc-tiff-path').value.trim()) syncProcessNameFromTiff();
        else updateProcessNameStatus();
    }
}

// Batches and assns already in a .assn (see /api/assn_status), or null when it can't be read.
async function fetchAssnStatus(path) {
    try {
        const res = await fetch('/api/assn_status', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ assn_file: path }),
        });
        const data = await res.json();
        return res.ok && data.status === 'success' ? data : null;
    } catch (e) {
        return null;
    }
}

function joinDirAndFile(dir, file) {
    return !dir || dir === "." ? file : (dir.endsWith('/') ? `${dir}${file}` : `${dir}/${file}`);
}

let genNameStatusSeq = 0;

// Create Assignment writes `<name>.assn` next to the master file. An existing file with no scans
// is simply replaced; one that already has scans is refused, so say so before the run.
async function updateGenerateNameStatus() {
    const masterPath = document.getElementById('gen-master-path').value;
    const newNameInput = document.getElementById('gen-new-name');
    const warning = document.getElementById('gen-name-warning');
    const parts = splitPath(masterPath);
    const name = newNameInput.value.trim();
    const seq = ++genNameStatusSeq;
    if (!name) {
        setNameFieldState(newNameInput, warning, false, ".assn");
        return;
    }
    const status = await fetchAssnStatus(joinDirAndFile(parts.dir || ".", `${name}.assn`));
    if (seq !== genNameStatusSeq) return;
    if (status && status.exists && (status.error || status.batch_count > 0)) {
        newNameInput.style.outline = "2px solid #dc2626";
        warning.style.color = "#b91c1c";
        warning.textContent = status.error
            ? `${name}.assn already exists and can't be read, so it won't be replaced. Choose another name.`
            : `${name}.assn already has scans in it. Choose another name.`;
        return;
    }
    setNameFieldState(newNameInput, warning, !!(status && status.exists), ".assn");
}

async function updateProcessNameStatus() {
    if (!isNonBiscuitMode()) return;
    const basePath = document.getElementById('proc-tiff-path').value;
    const newNameInput = document.getElementById('proc-new-name');
    const warning = document.getElementById('proc-name-warning');
    const parts = splitPath(basePath);
    const targetName = `${newNameInput.value.trim()}.assn`;
    const exists = await fileExistsInDir(parts.dir || ".", targetName);
    setNameFieldState(newNameInput, warning, exists, ".assn");
}

// Class + name-reader state for the .assn currently entered, so Process Scans knows whether it
// can offer name guessing and whether the archive's roster has drifted, plus its batches
// (procAssnStatus, from /api/assn_status).
let procArchiveInfo = null;
let procArchiveInfoPath = null;
let procAssnStatus = null;
let procArchiveInfoSeq = 0;
// Archive path for which "Guess student names" was last auto-checked. The box is checked once when
// guessing becomes available for a file; a user who unchecks it keeps it unchecked across status
// refreshes of the same file. "Guess from remaining names" follows the same rule.
let procGuessNamesAutoFor = null;
let procGuessRemainingAutoFor = null;
let procArchiveInfoTimer = null;

// Typing a path a character at a time should not open the archive on every keystroke.
function scheduleProcArchiveInfoRefresh() {
    clearTimeout(procArchiveInfoTimer);
    procArchiveInfoTimer = setTimeout(refreshProcArchiveInfo, 400);
}

async function refreshProcArchiveInfo() {
    const path = document.getElementById('proc-assn-path').value.trim();
    const seq = ++procArchiveInfoSeq;
    procArchiveInfo = null;
    procAssnStatus = null;
    if (!path) {
        procGuessNamesAutoFor = null;
        procGuessRemainingAutoFor = null;
        renderProcAssnStatus();
        applyProcNameReaderState();
        return;
    }
    renderProcAssnStatus();
    let info = null;
    const statusPromise = path.toLowerCase().endsWith('.assn') ? fetchAssnStatus(path) : Promise.resolve(null);
    try {
        const res = await fetch('/api/archive_class_info', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ archive_file: path }),
        });
        const data = await res.json();
        if (res.ok && data.status === 'success') info = data;
    } catch (e) {
        // Leave the checkbox disabled; the run itself will report a bad path.
    }
    const assnStatus = await statusPromise;
    if (seq !== procArchiveInfoSeq) return;
    procArchiveInfo = info;
    procArchiveInfoPath = info ? path : null;
    procAssnStatus = assnStatus ? { ...assnStatus, path } : null;
    renderProcAssnStatus();
    applyProcNameReaderState();
}

// One line under the .assn input: which batch this run adds, or why the file can't take scans.
function renderProcAssnStatus() {
    const el = document.getElementById('proc-assn-status');
    if (!el) return;
    const path = document.getElementById('proc-assn-path').value.trim();
    el.classList.remove('proc-hint-error');
    if (isNonBiscuitMode() || !path) {
        el.textContent = '';
        return;
    }
    const st = procAssnStatus;
    const fail = (text) => { el.textContent = text; el.classList.add('proc-hint-error'); };
    if (!path.toLowerCase().endsWith('.assn')) return fail('Choose the .assn file Create Assignment made.');
    if (!st) { el.textContent = ''; return; }
    if (!st.exists) return fail('File not found.');
    if (st.error) return fail(st.error);
    if (st.non_biscuit) return fail('This file holds Non-Biscuit scans and cannot take more scans.');
    if (st.open_in_grading) return fail('This file is open in Grade Assignments. Leave grading before adding scans.');
    if (st.processing) return fail('Process Scans is adding scans to this file right now.');
    const n = st.batch_count || 0;
    let text = n === 0
        ? 'No scans yet. This run will be batch 1.'
        : `${n} batch${n === 1 ? '' : 'es'}, ${st.assn_count} assignment${st.assn_count === 1 ? '' : 's'} scanned. This run will be batch ${n + 1}.`;
    if (st.open_elsewhere_host) {
        return fail(`${text} But it appears to be open on ${st.open_elsewhere_host}; close it there first.`);
    }
    el.textContent = text;
}

function procAssnHasBatches() {
    return !isNonBiscuitMode() && !!procAssnStatus && !procAssnStatus.error && procAssnStatus.batch_count > 0;
}

function applyProcNameReaderState() {
    const checkbox = document.getElementById('proc-guess-names');
    const status = document.getElementById('proc-namereader-status');
    if (!checkbox || !status) return;
    applyProcNameReaderCheckbox(checkbox, status);
    applyProcGuessRemainingState();
}

// "Guess from remaining names": only for a file that already has a batch, and only while
// "Guess student names" is checked. Checked once per file, like the main box.
function applyProcGuessRemainingState() {
    const row = document.getElementById('proc-guess-remaining-row');
    const sub = document.getElementById('proc-guess-remaining');
    const main = document.getElementById('proc-guess-names');
    if (!row || !sub || !main) return;
    const show = procAssnHasBatches() && main.checked && !main.disabled;
    row.classList.toggle('hidden', !show);
    sub.disabled = !show;
    if (show && procGuessRemainingAutoFor !== procAssnStatus.path) {
        sub.checked = true;
        procGuessRemainingAutoFor = procAssnStatus.path;
    }
}

function procGuessRemainingNames() {
    const sub = document.getElementById('proc-guess-remaining');
    return !!(sub && !sub.disabled && sub.checked);
}

function applyProcNameReaderCheckbox(checkbox, status) {
    const nonBiscuit = isNonBiscuitMode();
    const available = !nonBiscuit && !!procArchiveInfo && !!procArchiveInfo.has_namereader;
    checkbox.disabled = !available;
    if (available) {
        if (procGuessNamesAutoFor !== procArchiveInfoPath) {
            checkbox.checked = true;
            procGuessNamesAutoFor = procArchiveInfoPath;
        }
    } else {
        checkbox.checked = false;
        // A pending status lookup (procArchiveInfo briefly null) is not "unavailable": keep the
        // record so a refresh of the same file does not re-check a box the user unchecked.
        if (nonBiscuit || procArchiveInfo) procGuessNamesAutoFor = null;
    }
    if (nonBiscuit) {
        status.textContent = '';
    } else if (!procArchiveInfo) {
        status.textContent = 'Choose a .assn file to see whether its class has a trained name reader.';
    } else if (available) {
        status.textContent = `Using the name reader trained for ${procArchiveInfo.class_name}.`;
    } else if (procArchiveInfo.class_name) {
        status.textContent = `${procArchiveInfo.class_name} has no name reader yet. Train one under Classes → Train….`;
    } else {
        status.textContent = 'This assignment has no class roster, so names cannot be guessed.';
    }
}

// Offer to replace an archive's roster with the app's copy of the same class. Returns false
// only when the user asked for the update and it failed.
async function offerArchiveRosterUpdate(archivePath, rosterStatus) {
    if (!rosterStatus || !rosterStatus.differs || !rosterStatus.app_roster_exists) return true;
    const counts = (Number.isFinite(rosterStatus.app_num_students) && Number.isFinite(rosterStatus.archive_num_students))
        ? `\n\nIn the archive: ${rosterStatus.archive_num_students} student(s). In the app: ${rosterStatus.app_num_students}.`
        : '';
    const update = await showConfirmModal({
        title: 'Roster Out Of Date',
        message: `The class roster stored in this file differs from the app's roster for ${rosterStatus.class_name}.`
            + `${counts}\n\nUpdate the file to use the app's roster?`,
        confirmLabel: "Use App's Roster",
        cancelLabel: 'Keep As Is',
    });
    if (!update) return true;
    try {
        const res = await fetch('/api/archive_apply_app_roster', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ archive_file: archivePath }),
        });
        const data = await res.json();
        if (!res.ok || data.status !== 'success') throw new Error(data.message || 'Unknown error.');
        return true;
    } catch (e) {
        showMessageModal({
            title: 'Roster Not Updated',
            message: e.message || String(e),
        });
        return false;
    }
}

// Create Assignment

function generateAssnFiles() {
    const masterPath = document.getElementById('gen-master-path').value;
    const newFileName = document.getElementById('gen-new-name').value.trim();
    const classSelect = document.getElementById('gen-class-select');
    const className = classSelect ? classSelect.value.trim() : '';
    const out = document.getElementById('gen-output');
    out.textContent = "Running...\n";
    
    if (activeGenerateSocket && activeGenerateSocket.readyState <= WebSocket.OPEN) {
        activeGenerateSocket.close(1000, "Starting new generate run");
    }
    const ws = new WebSocket(`ws://${location.host}/api/ws_generate`);
    activeGenerateSocket = ws;
    const payload = { master_file: masterPath, new_file_name: newFileName };
    if (className) payload.class_name = className;
    ws.onopen = () => ws.send(JSON.stringify(payload));
    ws.onmessage = (event) => {
        out.textContent += event.data;
        out.scrollTop = out.scrollHeight;
        if (String(event.data).trim() === "Done") {
            ws.close(1000, "Run complete");
        }
    };
    ws.onerror = (error) => { out.textContent += "\nWebSocket Error: " + error; };
    ws.onclose = () => {
        if (activeGenerateSocket === ws) activeGenerateSocket = null;
    };
}

// Process Scans Function

async function processScans() {
    const tiffPath = document.getElementById('proc-tiff-path').value;
    const newFileName = document.getElementById('proc-new-name').value.trim();
    const nonBiscuit = isNonBiscuitMode();
    const out = document.getElementById('proc-output');

    const payload = { tiff_file: tiffPath };
    if (nonBiscuit) {
        payload.new_file_name = newFileName;
        const pagesPerStudent = parseInt(document.getElementById('proc-pages-per-student').value, 10);
        const totalPoints = parseFloat(document.getElementById('proc-total-points').value);
        if (!Number.isInteger(pagesPerStudent) || pagesPerStudent < 1) {
            showMessageModal({
                title: 'Invalid Input',
                message: 'Num Pages Per Student must be a whole number of at least 1.',
            });
            return;
        }
        if (!Number.isFinite(totalPoints) || totalPoints < 0) {
            showMessageModal({
                title: 'Invalid Input',
                message: 'Total Points must be a number of at least 0.',
            });
            return;
        }
        const classSelect = document.getElementById('proc-class-select');
        payload.non_biscuit = true;
        payload.pages_per_student = pagesPerStudent;
        payload.total_points = totalPoints;
        payload.assn_type = document.getElementById('proc-assn-type').value;
        payload.class_name = classSelect ? classSelect.value.trim() : '';
    } else {
        const assnPath = document.getElementById('proc-assn-path').value;
        payload.assn_file = assnPath;
        payload.guess_names = !!document.getElementById('proc-guess-names').checked;
        payload.guess_remaining_names = payload.guess_names && procGuessRemainingNames();
        if (procArchiveInfo && !await offerArchiveRosterUpdate(assnPath, procArchiveInfo)) return;
    }

    out.textContent = "Running...\n";

    if (activeProcessSocket && activeProcessSocket.readyState <= WebSocket.OPEN) {
        activeProcessSocket.close(1000, "Starting new process run");
    }
    const ws = new WebSocket(`ws://${location.host}/api/ws_process`);
    activeProcessSocket = ws;
    ws.onopen = () => ws.send(JSON.stringify(payload));
    ws.onmessage = (event) => {
        out.textContent += event.data;
        out.scrollTop = out.scrollHeight;
        if (String(event.data).trim() === "Done") {
            const succeeded = !/\nError:/.test(out.textContent) && !out.textContent.startsWith("Error:");
            if (!nonBiscuit) refreshProcArchiveInfo(); // the batch count changed
            if (succeeded) {
                bustScanImageCache();
                // Verify Scans only fixes data matrix / anchor reads, which this mode never does.
                if (!nonBiscuit) offerVerifyScans();
            }
            ws.close(1000, "Run complete");
        }
    };
    ws.onerror = (error) => { out.textContent += "\nWebSocket Error: " + error; };
    ws.onclose = () => {
        if (activeProcessSocket === ws) activeProcessSocket = null;
    };
}

let activeTrainSocket = null;
let nrCanSave = false;
let nrStopping = false;
const NR_SAVE_TOP1 = 0.9;

// Name data stored for the selected class, which decides whether Train or Fine-Tune is offered.
let nrClassInfo = null;
let nrClassInfoSeq = 0;

async function refreshNameReaderClassInfo() {
    const select = document.getElementById('nr-class-select');
    const className = select ? select.value.trim() : '';
    const seq = ++nrClassInfoSeq;
    nrClassInfo = null;
    if (!className) {
        renderNameReaderClassStatus();
        return;
    }
    try {
        const res = await fetch(`/api/class_name_data?class_name=${encodeURIComponent(className)}`);
        const data = await res.json();
        if (seq !== nrClassInfoSeq) return;
        if (res.ok && data.status === 'success') nrClassInfo = data;
    } catch (e) {
        // Falls through to the "could not read" message below.
    }
    if (seq !== nrClassInfoSeq) return;
    renderNameReaderClassStatus();
}

function renderNameReaderClassStatus() {
    const status = document.getElementById('nr-class-status');
    const select = document.getElementById('nr-class-select');
    if (!status) return;
    const className = select ? select.value.trim() : '';
    const info = nrClassInfo;

    if (!className) {
        status.textContent = 'Choose a class to see the handwriting Biscuit has collected for it.';
    } else if (!info) {
        status.textContent = `Could not read the stored name data for ${className}.`;
    } else if (!info.num_students) {
        status.textContent = `No handwriting stored for ${className} yet. Grade an assignment with a name line`
            + ` or a handwritten name table, then run Finish & Export to collect some.`;
    } else {
        const lines = [
            `${info.num_students} student(s): ${info.num_table_images} name-table crop(s),`
            + ` ${info.num_assn_images} crop(s) taken off scanned name lines.`,
        ];
        if (info.has_namereader) {
            const trained = info.trained_at ? ` (trained ${String(info.trained_at).replace('T', ' ').slice(0, 16)})` : '';
            lines.push(`A name reader already exists for this class${trained}.`);
            const newImages = (info.new_table_images || 0) + (info.new_assn_images || 0);
            const newStudents = Array.isArray(info.new_students) ? info.new_students.length : 0;
            lines.push(newImages
                ? `${newImages} image(s) and ${newStudents} new student(s) have been added since then;`
                    + ` fine-tuning folds them in without discarding what the model already learned.`
                : 'Nothing new has been added since it was trained.');
            lines.push('Training again replaces it, starting over from scratch.');
        } else {
            lines.push('No name reader for this class yet.');
        }
        status.textContent = lines.join(' ');
    }
    syncNameReaderButtons();
}

function syncNameReaderButtons() {
    const trainBtn = document.getElementById('nr-train-btn');
    const fineTuneBtn = document.getElementById('nr-finetune-btn');
    const isTraining = !!activeTrainSocket;
    const hasData = !!nrClassInfo && nrClassInfo.num_students > 0;
    if (trainBtn) {
        trainBtn.disabled = isTraining || !hasData;
        trainBtn.textContent = (nrClassInfo && nrClassInfo.has_namereader) ? 'Retrain From Scratch' : 'Train';
    }
    if (fineTuneBtn) {
        fineTuneBtn.disabled = isTraining || !hasData || !nrClassInfo.has_namereader;
    }
    // Training reads the image folders, so they must not change underneath it.
    const validateBtn = document.getElementById('nr-validate-btn');
    if (validateBtn) validateBtn.disabled = isTraining || !hasData;
}

function setNameReaderTrainingUi(isTraining, isStopping) {
    nrStopping = !!isStopping;
    const stopBtn = document.getElementById('nr-stop-btn');
    syncNameReaderButtons();
    if (!stopBtn) return;
    stopBtn.disabled = !isTraining || nrStopping;
    if (nrStopping) {
        stopBtn.textContent = nrCanSave ? 'Saving…' : 'Cancelling…';
    } else if (isTraining && nrCanSave) {
        stopBtn.textContent = 'Stop & Save';
    } else {
        stopBtn.textContent = 'Cancel Training';
    }
}

function latestKnownTop1(text) {
    const matches = String(text).match(/(?:first_guess_correct)=([0-9.]+)/g);
    if (!matches || matches.length === 0) return null;
    const value = parseFloat(matches[matches.length - 1].split('=')[1]);
    return Number.isFinite(value) ? value : null;
}

function stopNameReaderTraining() {
    if (!activeTrainSocket || activeTrainSocket.readyState !== WebSocket.OPEN) return;
    setNameReaderTrainingUi(true, true);
    const save = nrCanSave;
    activeTrainSocket.send(JSON.stringify(save ? { stop: true } : { cancel: true }));
}

function trainNameReader(fineTune) {
    const className = document.getElementById('nr-class-select').value.trim();
    const out = document.getElementById('nr-output');
    if (!className) {
        showMessageModal({ title: 'No Class Selected', message: 'Choose the class to train a name reader for.' });
        return;
    }
    out.textContent = "Running...\n";
    nrCanSave = false;
    const ws = new WebSocket(`ws://${location.host}/api/ws_train_namereader`);
    activeTrainSocket = ws;
    setNameReaderTrainingUi(true, false);
    ws.onopen = () => ws.send(JSON.stringify({
        class_name: className,
        fine_tune: !!fineTune,
    }));
    ws.onmessage = (event) => {
        out.textContent += event.data;
        out.scrollTop = out.scrollHeight;
        const top1 = latestKnownTop1(out.textContent);
        if (top1 !== null && top1 >= NR_SAVE_TOP1 && !nrCanSave) {
            nrCanSave = true;
            setNameReaderTrainingUi(true, nrStopping);
        }
        if (String(event.data).trim() === "Done") {
            ws.close(1000, "Run complete");
        }
    };
    ws.onerror = (error) => { out.textContent += "\nWebSocket Error: " + error; };
    ws.onclose = () => {
        if (activeTrainSocket === ws) activeTrainSocket = null;
        nrCanSave = false;
        setNameReaderTrainingUi(false, false);
        refreshNameReaderClassInfo();
    };
}

selectAllOnFirstClick(document.getElementById('gen-new-name'));
selectAllOnFirstClick(document.getElementById('proc-new-name'));

let masterValidationDebounceTimer = null;
let masterValidationSeq = 0;

function syncMasterBuilderButton(mode) {
    const btn = document.getElementById('gen-master-builder-btn');
    if (!btn) return;
    btn.textContent = mode === 'edit' ? 'Edit' : 'Create New';
}

function validateMasterPathDebounced() {
    const input = document.getElementById('gen-master-path');
    const spinner = document.getElementById('gen-master-spinner');
    const check = document.getElementById('gen-master-check');
    const cross = document.getElementById('gen-master-cross');
    const msg = document.getElementById('gen-master-validation-msg');
    if (input) input.classList.remove('is-valid', 'is-invalid');
    if (spinner) spinner.classList.add('hidden');
    if (check) check.classList.add('hidden');
    if (cross) cross.classList.add('hidden');
    if (msg) {
        msg.textContent = '';
        msg.className = 'master-validation-msg';
    }
    syncMasterBuilderButton('create');
    clearTimeout(masterValidationDebounceTimer);
    masterValidationDebounceTimer = setTimeout(() => {
        validateMasterPath();
    }, 300);
}

async function validateMasterPath() {
    const input = document.getElementById('gen-master-path');
    const spinner = document.getElementById('gen-master-spinner');
    const check = document.getElementById('gen-master-check');
    const cross = document.getElementById('gen-master-cross');
    const msg = document.getElementById('gen-master-validation-msg');

    if (!input || !spinner || !check || !cross || !msg) return;

    const path = input.value.trim();
    if (!path) {
        spinner.classList.add('hidden');
        check.classList.add('hidden');
        cross.classList.add('hidden');
        input.classList.remove('is-valid', 'is-invalid');
        msg.textContent = '';
        msg.className = 'master-validation-msg';
        syncMasterBuilderButton('create');
        return;
    }

    const currentSeq = ++masterValidationSeq;
    spinner.classList.remove('hidden');
    check.classList.add('hidden');
    cross.classList.add('hidden');
    input.classList.remove('is-valid', 'is-invalid');
    msg.textContent = '';
    msg.className = 'master-validation-msg';
    syncMasterBuilderButton('create');

    try {
        const res = await fetch('/api/validate_master_json', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: path }),
        });
        const data = await res.json();

        if (currentSeq !== masterValidationSeq) return;

        spinner.classList.add('hidden');
        if (res.ok && data.status === 'success') {
            check.classList.remove('hidden');
            cross.classList.add('hidden');
            input.classList.add('is-valid');
            input.classList.remove('is-invalid');
            msg.textContent = 'master .json validated';
            msg.className = 'master-validation-msg success';
            syncMasterBuilderButton('edit');
        } else {
            check.classList.add('hidden');
            cross.classList.remove('hidden');
            input.classList.add('is-invalid');
            input.classList.remove('is-valid');
            msg.textContent = data.message || 'Validation failed.';
            msg.className = 'master-validation-msg error';
            syncMasterBuilderButton('create');
        }
    } catch (e) {
        if (currentSeq !== masterValidationSeq) return;
        spinner.classList.add('hidden');
        check.classList.add('hidden');
        cross.classList.remove('hidden');
        input.classList.add('is-invalid');
        input.classList.remove('is-valid');
        msg.textContent = 'Failed to connect to server: ' + (e.message || String(e));
        msg.className = 'master-validation-msg error';
        syncMasterBuilderButton('create');
    }
}

async function openOrEditMasterBuilder() {
    const input = document.getElementById('gen-master-path');
    const path = (input?.value || '').trim();
    const validated = !!(input && input.classList.contains('is-valid'));
    if (!(path && validated)) {
        openMasterBuilder();
        return;
    }
    try {
        const res = await fetch('/api/load_master_json', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: path }),
        });
        const data = await res.json();
        if (!res.ok || data.status !== 'success') {
            showMessageModal({
                title: 'Failed to Load JSON',
                message: data.message || 'Could not load master JSON file.',
            });
            return;
        }
        openMasterBuilder(data.master, data.path);
    } catch (e) {
        showMessageModal({
            title: 'Error',
            message: 'Failed to load file: ' + (e.message || String(e)),
        });
    }
}

function pickFileToLoadBuilder() {
    pickFile('builder-load-temp', ['.json']);
}
