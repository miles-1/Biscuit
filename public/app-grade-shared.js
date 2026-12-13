// Helpers shared by both grading steps: persisting work, the status-dropdown widget, and the
// master-question flattener.

// Migrate legacy score field names to points / max_points (question + rubric rows).
function migrateGradingDataScoreFields(data) {
    if (!data || typeof data !== "object") return;
    for (const [key, entry] of Object.entries(data)) {
        if (key === "feedback-templates" || !entry || !Array.isArray(entry.questions)) continue;
        for (const q of entry.questions) {
            if (Object.prototype.hasOwnProperty.call(q, "score")) {
                if (!Object.prototype.hasOwnProperty.call(q, "points")) q.points = q.score;
                delete q.score;
            }
            if (!Array.isArray(q.rubric)) continue;
            for (const row of q.rubric) {
                if (Object.prototype.hasOwnProperty.call(row, "selected_score")) {
                    if (!Object.prototype.hasOwnProperty.call(row, "points")) row.points = row.selected_score;
                    delete row.selected_score;
                }
                if (Object.prototype.hasOwnProperty.call(row, "total_possible_score")) {
                    if (!Object.prototype.hasOwnProperty.call(row, "max_points")) row.max_points = row.total_possible_score;
                    delete row.total_possible_score;
                }
            }
        }
    }
}

// Keep assignment-level totals in sync for feedback export
// (total_points / max_total_points on each assn entry).
function refreshAssnPointTotals() {
    for (const [key, entry] of Object.entries(gradingData)) {
        if (key === "feedback-templates" || !entry || !Array.isArray(entry.questions)) continue;
        // Migrate legacy assn-level max_points → max_total_points.
        if (Object.prototype.hasOwnProperty.call(entry, "max_points")
            && !Object.prototype.hasOwnProperty.call(entry, "max_total_points")) {
            entry.max_total_points = entry.max_points;
        }
        delete entry.max_points;
        let total = 0;
        let max = 0;
        let hasScored = false;
        let hasMax = false;
        for (const q of entry.questions) {
            // Questions without max_points are unscored / not part of the assignment total.
            if (typeof q.max_points !== "number" || !Number.isFinite(q.max_points)) continue;
            max += q.max_points;
            hasMax = true;
            if (typeof q.points === "number" && Number.isFinite(q.points)) {
                total += q.points;
                hasScored = true;
            }
        }
        if (hasScored) entry.total_points = total;
        else delete entry.total_points;
        if (hasMax) entry.max_total_points = max;
        else delete entry.max_total_points;
    }
}

// Returns {assnId, questionId, studentName} for the first unscored question that has
// max_points but is not graded, or null. Questions without max_points are skipped.
function findFirstUngradedQuestion() {
    const assnIds = Object.keys(gradingData)
        .filter(k => k !== "feedback-templates" && Array.isArray(gradingData[k]?.questions))
        .sort((a, b) => Number(a) - Number(b));
    for (const assnId of assnIds) {
        const entry = gradingData[assnId];
        for (const q of entry.questions) {
            if (typeof q.max_points !== "number" || !Number.isFinite(q.max_points)) continue;
            if (q?.is_graded !== true) {
                return {
                    assnId,
                    questionId: q?.id ?? "(unknown)",
                    studentName: entry.name || "(unassigned)",
                };
            }
        }
    }
    return null;
}

function discardBlankFeedback() {
    if (!gradingData || typeof gradingData !== 'object') return;
    for (const [key, entry] of Object.entries(gradingData)) {
        if (key === 'feedback-templates' || !entry || !Array.isArray(entry.questions)) continue;
        for (const q of entry.questions) {
            if (typeof q.feedback === 'string' && q.feedback.trim() === '') {
                delete q.feedback;
            }
        }
    }
}

// --- Auto-save ---
// Grading work is written straight into the .assn a moment after each change. Every change goes
// through scheduleAutosave(); only one save request is in flight at a time, and a change made
// while one is running schedules another. A document-level listener (see initGradingAutosave)
// also schedules a save after any click, keypress, or edit while grading, and identical data is
// never sent twice, so a missed explicit call still gets saved.

const AUTOSAVE_DELAY_MS = 1000;
const AUTOSAVE_RETRY_MS = 5000;
const autosaveState = {
    path: null,          // .assn the session saves into; null when no grading session is open
    timer: null,
    inFlight: null,      // Promise of the running save
    lastSaved: null,     // JSON last written successfully
    error: null,
    firstScheduledAt: 0, // when the pending timer was first set
};

function gradingDataSnapshot() {
    discardBlankFeedback();
    refreshAssnPointTotals();
    return JSON.stringify(gradingData);
}

function setAutosaveStatus(state, detail = '') {
    const text = state === 'saving' ? 'Saving…' : state === 'error' ? 'Not saved – retrying' : 'Saved';
    document.querySelectorAll('.autosave-status').forEach((el) => {
        el.dataset.state = state;
        el.textContent = text;
        el.title = state === 'error'
            ? `Could not save to the .assn file: ${detail}`
            : 'Grading work saves into the .assn file automatically.';
    });
}

function saveGradingDataUrl(path) {
    return `/api/save_grading_data?assn_file=${encodeURIComponent(path)}`;
}

// Start auto-saving into `path`. The first save goes out right away, so grading data the server
// had to build (no grading_data.json yet) is stored.
function beginGradingAutosave(path) {
    clearTimeout(autosaveState.timer);
    autosaveState.path = path;
    autosaveState.timer = null;
    autosaveState.lastSaved = null;
    autosaveState.error = null;
    setAutosaveStatus('saved');
    scheduleAutosave(0);
}

// Stop auto-saving (after a final flush by the caller).
function endGradingAutosave() {
    clearTimeout(autosaveState.timer);
    autosaveState.timer = null;
    autosaveState.path = null;
}

// Steady activity keeps pushing the save back, but never by more than this.
const AUTOSAVE_MAX_WAIT_MS = 5000;

function scheduleAutosave(delay = AUTOSAVE_DELAY_MS) {
    if (!autosaveState.path) return;
    const now = Date.now();
    if (autosaveState.timer) {
        clearTimeout(autosaveState.timer);
        delay = Math.min(delay, Math.max(0, autosaveState.firstScheduledAt + AUTOSAVE_MAX_WAIT_MS - now));
    } else {
        autosaveState.firstScheduledAt = now;
    }
    autosaveState.timer = setTimeout(() => {
        autosaveState.timer = null;
        runAutosave();
    }, delay);
}

async function runAutosave() {
    if (!autosaveState.path) return;
    if (autosaveState.inFlight) {
        // A change landed during a save: save again once this one finishes.
        try { await autosaveState.inFlight; } catch (_) {}
        return runAutosave();
    }
    const path = autosaveState.path;
    const body = gradingDataSnapshot();
    if (body === autosaveState.lastSaved) {
        if (!autosaveState.error) setAutosaveStatus('saved');
        return;
    }
    setAutosaveStatus('saving');
    autosaveState.inFlight = (async () => {
        let data = {};
        const res = await fetch(saveGradingDataUrl(path), {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body,
        });
        try { data = await res.json(); } catch (_) { /* reported below */ }
        if (!res.ok || data.status !== 'success') throw new Error(data.message || `HTTP ${res.status}`);
    })();
    try {
        await autosaveState.inFlight;
        if (autosaveState.path === path) {
            autosaveState.lastSaved = body;
            autosaveState.error = null;
            setAutosaveStatus('saved');
        }
    } catch (e) {
        autosaveState.error = e.message || String(e);
        if (autosaveState.path === path) {
            setAutosaveStatus('error', autosaveState.error);
            if (!autosaveState.timer) scheduleAutosave(AUTOSAVE_RETRY_MS);
        }
    } finally {
        autosaveState.inFlight = null;
    }
}

// Save any pending change now and wait for it. Resolves true when everything is saved.
async function flushAutosave() {
    if (!autosaveState.path) return true;
    clearTimeout(autosaveState.timer);
    autosaveState.timer = null;
    await runAutosave();
    return !autosaveState.error && autosaveState.lastSaved === gradingDataSnapshot();
}

// Kept for the navigation code that used to save on every move: now it only schedules a save.
function commitCurrentGradingData() {
    scheduleAutosave();
    return Promise.resolve();
}

// Wait for pending saves, then close the open .assn on the server. Returns false (and leaves the
// session open) when the latest work could not be saved and the user chooses to stay.
async function closeGradingSession({ confirmIfUnsaved = true } = {}) {
    if (autosaveState.path) {
        const saved = await flushAutosave();
        if (!saved && confirmIfUnsaved) {
            const leave = await showConfirmModal({
                title: 'Work Not Saved',
                message: `The latest grading changes could not be saved to the .assn file:\n\n${autosaveState.error || 'Unknown error.'}\n\nLeave anyway and lose them?`,
                confirmLabel: 'Leave Anyway',
                cancelLabel: 'Stay',
            });
            if (!leave) return false;
        }
        endGradingAutosave();
    }
    try {
        await fetch('/api/close_grading_session', { method: 'POST' });
    } catch (_) {
        /* the server closes it on exit anyway */
    }
    archiveSessionOpen = false;
    return true;
}

function initGradingAutosave() {
    const onActivity = () => {
        if (autosaveState.path) scheduleAutosave();
    };
    // Capture phase, so handlers that stop propagation still count.
    for (const type of ['input', 'change', 'click', 'keyup', 'drop']) {
        document.addEventListener(type, onActivity, true);
    }
    // Leaving or reloading the page: send the latest data and let go of the file in one request,
    // so the server does not keep the .assn open for a page that is gone (Process Scans refuses to
    // add a batch to a file open in grading).
    window.addEventListener('pagehide', () => {
        try {
            if (autosaveState.path) {
                const path = autosaveState.path;
                const body = gradingDataSnapshot();
                if (body !== autosaveState.lastSaved) {
                    navigator.sendBeacon(`${saveGradingDataUrl(path)}&close=1`, new Blob([body], { type: 'text/plain' }));
                } else {
                    navigator.sendBeacon(`/api/close_grading_session?assn_file=${encodeURIComponent(path)}`);
                }
            } else if (archiveSessionOpen && typeof processedAssnPath === 'function' && processedAssnPath()) {
                // Verify Scans' session.
                navigator.sendBeacon(`/api/close_grading_session?assn_file=${encodeURIComponent(processedAssnPath())}`);
            }
        } catch (_) { /* nothing more can be done while unloading */ }
    });
}
initGradingAutosave();

function getStatusIconSrc(isComplete) {
    return isComplete ? GREEN_CHECK_SVG : ORANGE_CIRCLE_SVG;
}

function renderStatusDropdown(containerId, items, selectedIndex, onSelect) {
    const container = document.getElementById(containerId);
    container.innerHTML = '';
    if (!items.length) return;

    const wrapper = document.createElement('div');
    wrapper.className = 'status-dropdown';

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'status-dropdown-btn';

    const selectedRow = Math.max(0, Math.min(selectedIndex, items.length - 1));
    const selected = items[selectedRow];
    btn.innerHTML = `
        <span style="display:flex;align-items:center;gap:8px;">
            <img class="status-icon" src="${getStatusIconSrc(selected.isComplete)}" alt="">
            <span>${selected.label}</span>
            <span style="margin-left:auto;">▾</span>
        </span>
    `;

    const menu = document.createElement('div');
    menu.className = 'status-dropdown-menu hidden';

    items.forEach((item, index) => {
        const row = document.createElement('div');
        row.className = 'status-dropdown-item';
        row.innerHTML = `
            <img class="status-icon" src="${getStatusIconSrc(item.isComplete)}" alt="">
            <span>${item.label}</span>
        `;
        row.onclick = () => {
            onSelect(index);
            menu.classList.add('hidden');
        };
        menu.appendChild(row);
    });

    btn.onclick = (e) => {
        e.stopPropagation();
        document.querySelectorAll('.status-dropdown-menu').forEach(m => {
            if (m !== menu) m.classList.add('hidden');
        });
        menu.classList.toggle('hidden');
        if (!menu.classList.contains('hidden')) {
            menu.scrollTop = menu.children[selectedRow].offsetTop;
        }
    };

    wrapper.appendChild(btn);
    wrapper.appendChild(menu);
    container.appendChild(wrapper);
}

// Put each visible workspace toolbar on one row (title | nav | actions) when everything fits,
// otherwise fall back to the stacked layout. Call after anything that changes toolbar widths.
function fitWorkspaceToolbars() {
    document.querySelectorAll('.workspace-toolbar').forEach((bar) => {
        if (bar.offsetParent === null) return;
        bar.classList.add('is-wide');
        if (bar.scrollWidth > bar.clientWidth) bar.classList.remove('is-wide');
    });
}
window.addEventListener('resize', fitWorkspaceToolbars);

function flattenQuestions(questions, qPath = "") {
    let result = {};
    for (let i = 0; i < questions.length; i++) {
        const q = questions[i];
        const newPath = qPath === "" ? String(i) : `${qPath}.${i}`;
        if (q.questions) {
            Object.assign(result, flattenQuestions(q.questions, newPath))
        } else {
            result["q" + newPath] = q;
        }
    }
    return result;
}

function isFormFieldFocused() {
    const el = document.activeElement;
    if (!el) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
}

function isSectionVisible(el) {
    return !!(el && !el.classList.contains('hidden'));
}

// While a modal is up it owns the keyboard; the global nav/Tab shortcuts must stay out of its way.
function isAnyModalOpen() {
    return !!document.querySelector('.modal-overlay:not(.hidden)');
}

function focusNavSentinel(sentinelId) {
    const el = document.getElementById(sentinelId);
    if (el) el.focus({ preventScroll: true });
}

function fillScoreInputMaxPoints() {
    const scoreInput = document.getElementById('score-input');
    if (!scoreInput) return;
    if (scoreInput.readOnly) return; // feedback deductions own the score
    const maxRaw = scoreInput.dataset.maxPoints;
    if (maxRaw === undefined || maxRaw === '') return;
    scoreInput.value = String(maxRaw);
    scoreInput.dispatchEvent(new Event('input', { bubbles: true }));
    scoreInput.focus({ preventScroll: true });
}

// Fields for the trapped Tab cycle in the active workspace, or null if none.
function getActiveTabCycleFields() {
    const verifySec = document.getElementById('verify-sec');
    if (isSectionVisible(verifySec)) {
        return [
            document.getElementById('verify-assn-id'),
            document.getElementById('verify-page-num'),
            document.getElementById('verify-focus-sentinel'),
        ].filter(Boolean);
    }
    if (isSectionVisible(gradingUI) && isSectionVisible(gradeStep1)) {
        return [
            document.getElementById('student-name-input'),
            document.getElementById('assign-focus-sentinel'),
        ].filter(Boolean);
    }
    if (isSectionVisible(gradingUI) && isSectionVisible(gradeStep2)) {
        const fields = [];
        const score = document.getElementById('score-input')
            || document.querySelector('#grading-options input.score-input');
        const feedback = document.querySelector('#grade-feedback-panel textarea.feedback-input');
        if (score) fields.push(score);
        if (feedback) fields.push(feedback);
        const sentinel = document.getElementById('grade-focus-sentinel');
        if (sentinel) fields.push(sentinel);
        return fields;
    }
    return null;
}

// Shared arrow-key navigation for verify + both grading steps.
document.addEventListener('keydown', function(e) {
    if (isAnyModalOpen()) return;
    if (isFormFieldFocused()) {
        // Full credit shortcut when a manual score field is present.
        if ((e.key === 'f' || e.key === 'F')
            && isSectionVisible(gradingUI)
            && isSectionVisible(gradeStep2)
            && document.activeElement
            && document.activeElement.id === 'score-input') {
            e.preventDefault();
            fillScoreInputMaxPoints();
        }
        return;
    }
    if ((e.key === 'f' || e.key === 'F')
        && isSectionVisible(gradingUI)
        && isSectionVisible(gradeStep2)
        && document.getElementById('score-input')) {
        e.preventDefault();
        fillScoreInputMaxPoints();
        return;
    }
    const verifySec = document.getElementById('verify-sec');
    if (isSectionVisible(verifySec)) {
        if (e.key === 'ArrowLeft') { e.preventDefault(); prevVerifyPage(); }
        else if (e.key === 'ArrowRight') { e.preventDefault(); nextVerifyPage(); }
        return;
    }
    if (isSectionVisible(gradingUI) && isSectionVisible(gradeStep1)) {
        if (e.key === 'ArrowLeft') prevAssn();
        else if (e.key === 'ArrowRight') nextAssn();
        return;
    }
    if (isSectionVisible(gradingUI) && isSectionVisible(gradeStep2)) {
        if (e.key === 'ArrowLeft') prevGradeAssn();
        else if (e.key === 'ArrowRight') nextGradeAssn();
        else if (e.key === 'ArrowUp') e.shiftKey ? prevQSameAssn() : prevQ();
        else if (e.key === 'ArrowDown') e.shiftKey ? nextQSameAssn() : nextQ();
    }
});

// Trap Tab inside the short verify / grade-question field cycles.
document.addEventListener('keydown', function(e) {
    if (e.key !== 'Tab') return;
    if (isAnyModalOpen()) return;
    const fields = getActiveTabCycleFields();
    if (!fields || fields.length === 0) return;
    e.preventDefault();
    const active = (typeof activeTypstEditorField === 'function' && activeTypstEditorField())
        || document.activeElement;
    let idx = fields.indexOf(active);
    if (idx < 0) idx = e.shiftKey ? 0 : -1;
    const next = e.shiftKey
        ? (idx - 1 + fields.length) % fields.length
        : (idx + 1) % fields.length;
    fields[next].focus({ preventScroll: true });
}, true);
