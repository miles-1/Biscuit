// Grade Assignments - Assign Names step: starting a grading session, navigating assns, and the
// student-name autocomplete. Arrow-key navigation lives in app-grade-shared.js.

async function startGrading() {
    setStartGradingLoading(true);
    const assnPath = document.getElementById('grade-assn-path').value;
    async function uploadGradeContext({ ignoreOpenElsewhere = false } = {}) {
        const setupRes = await fetch('/api/upload_grade_context', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({
                assn_file: assnPath,
                ignore_open_elsewhere: ignoreOpenElsewhere,
            })
        });
        return setupRes.json();
    }
    try {
        // A session still open (e.g. switching files) saves what it has and closes first.
        if (autosaveState.path && !(await closeGradingSession())) return;
        let setupData = await uploadGradeContext();
        if (setupData.status === "confirm_open_elsewhere") {
            const openAnyway = await showConfirmModal({
                title: 'Open On Another Computer?',
                message: setupData.message,
                confirmLabel: 'Open Anyway',
                cancelLabel: 'Cancel',
            });
            if (!openAnyway) return;
            setupData = await uploadGradeContext({ ignoreOpenElsewhere: true });
        }
        if (setupData.status !== "success") {
            showMessageModal({
                title: 'Error',
                message: setupData.message || "Failed to initialize grading context.",
            });
            return;
        }
        archiveSessionOpen = true;
        gradingData = setupData.grading_data || {};
        migrateGradingDataScoreFields(gradingData);
        bustScanImageCache();
        await offerOpenArchiveRosterUpdate(setupData.roster_status);
        if (!gradingData["feedback-templates"] || typeof gradingData["feedback-templates"] !== "object") {
            gradingData["feedback-templates"] = {};
        }
        // Assn entries are numeric keys; skip top-level metadata like feedback-templates.
        assnIds = Object.keys(gradingData)
            .filter(k => k !== "feedback-templates" && gradingData[k]?.questions)
            .map(Number)
            .sort((a, b) => a - b);
        const [studentsRes, masterRes] = await Promise.all([
            fetch('/api/get_students'),
            fetch('/api/get_master_json'),
        ]);
        const [studentsPayload, masterPayload] = await Promise.all([
            studentsRes.json(),
            masterRes.json(),
        ]);
        studentsList = studentsPayload.students || [];
        masterQuestions = flattenQuestions(masterPayload.master?.questions || []);
        loadAnswerSvgs();
        showSection('grading-ui');
        gradeStep1.classList.remove('hidden');
        gradeStep2.classList.add('hidden');
        currentAssnIndex = 0;
        renderAssignStep();
        beginGradingAutosave(setupData.assn_file || assnPath);
        showSyncFolderNoteOnce(setupData.assn_file || assnPath, setupData.sync_note);
    } finally {
        setStartGradingLoading(false);
    }
}

// A note (never blocking) that the file sits in a OneDrive/Dropbox/... folder, shown once per file
// per app session.
function showSyncFolderNoteOnce(path, note) {
    if (!note) return;
    const key = `biscuit.syncNoteShown.${path}`;
    try {
        if (sessionStorage.getItem(key)) return;
        sessionStorage.setItem(key, '1');
    } catch (_) { /* storage unavailable: just show it */ }
    showMessageModal({ title: 'Synced Folder', message: note });
}

// The .assn carries its own copy of the roster from when the assignment was created. If the
// app's copy of that class has changed since, offer to bring the archive up to date before
// names get assigned from a stale list.
async function offerOpenArchiveRosterUpdate(rosterStatus) {
    if (!rosterStatus || !rosterStatus.differs || !rosterStatus.app_roster_exists) return;
    const counts = (Number.isFinite(rosterStatus.app_num_students) && Number.isFinite(rosterStatus.archive_num_students))
        ? `\n\nIn this .assn: ${rosterStatus.archive_num_students} student(s). In the app: ${rosterStatus.app_num_students}.`
        : '';
    const update = await showConfirmModal({
        title: 'Roster Out Of Date',
        message: `The class roster stored in this .assn differs from the app's roster for ${rosterStatus.class_name}.`
            + `${counts}\n\nUpdate this .assn to use the app's roster?`,
        confirmLabel: "Use App's Roster",
        cancelLabel: 'Keep As Is',
    });
    if (!update) return;
    try {
        const res = await fetch('/api/open_archive_apply_app_roster', { method: 'POST' });
        const data = await res.json();
        if (!res.ok || data.status !== 'success') throw new Error(data.message || 'Unknown error.');
    } catch (e) {
        showMessageModal({ title: 'Roster Not Updated', message: e.message || String(e) });
    }
}

function updateAssignDropdown() {
    const items = assnIds.map(t => ({
        label: `Assn ${t}`,
        isComplete: "name" in gradingData[t]
    }));
    renderStatusDropdown('assign-assn-dropdown', items, currentAssnIndex, jumpToAssignAssn);
    document.getElementById('btn-prev-assn-assign').disabled = (currentAssnIndex <= 0);
    document.getElementById('btn-next-assn-assign').disabled = (currentAssnIndex >= assnIds.length - 1);
    fitWorkspaceToolbars();
}

function clearAssignNameWarning() {
    const warning = document.getElementById('assign-name-warning');
    if (warning) {
        warning.textContent = '';
        warning.style.color = '';
    }
    if (input) input.style.outline = '';
}

function showAssignNameWarning() {
    const warning = document.getElementById('assign-name-warning');
    if (warning) {
        warning.style.color = '#b45309';
        warning.textContent = 'Warning: a name is being used that does not appear in the student csv.';
    }
    if (input) input.style.outline = '2px solid #f59e0b';
}

function nameIsInStudentList(name) {
    const norm = name.toLowerCase();
    return studentsList.some((s) => String(s).toLowerCase() === norm);
}

function renderAssignStep() {
    if (assnIds.length === 0) return;
    const assnId = assnIds[currentAssnIndex];
    setAssnScan(assnId, 1, 0, true).catch(err => {
        console.error(err);
        showMessageModal({
            title: 'Error',
            message: `Could not load annotated scan for assn ${assnId}: ${err.message || err}`,
        });
    });
    document.getElementById('assign-assn-id').textContent = assnId;
    const nameInput = document.getElementById('student-name-input');
    nameInput.value = gradingData[assnId]?.name || "";
    clearAssignNameWarning();
    updateAssignDropdown();
    if (!String(nameInput.value || '').trim()) {
        nameInput.focus({ preventScroll: true });
    } else {
        focusNavSentinel('assign-focus-sentinel');
    }
}

function jumpToAssignAssn(index) { currentAssnIndex = parseInt(index); renderAssignStep(); }
function prevAssn() { if (currentAssnIndex > 0) { currentAssnIndex--; renderAssignStep(); } }
function nextAssn() { if (currentAssnIndex < assnIds.length - 1) { currentAssnIndex++; renderAssignStep(); } }

// Drop the current assn from grading (e.g. a duplicate or stray scan). Its scan images stay in the
// .assn, but it no longer appears in grading, the CSV, or feedback exports.
async function deleteCurrentAssn() {
    if (assnIds.length === 0) return;
    const assnId = assnIds[currentAssnIndex];
    if (assnIds.length === 1) {
        showMessageModal({ title: 'Cannot Delete', message: 'This is the only assignment in the .assn file.' });
        return;
    }
    const name = gradingData[assnId]?.name;
    const ok = await showConfirmModal({
        title: 'Delete Assignment?',
        message: `Delete Assn ${assnId}${name ? ` (${name})` : ''} from grading? Any names, scores, and `
            + `feedback for it will be removed.`,
        confirmLabel: 'Delete',
        cancelLabel: 'Cancel',
    });
    if (!ok) return;
    delete gradingData[assnId];
    scheduleAutosave();
    assnIds.splice(currentAssnIndex, 1);
    currentAssnIndex = Math.min(currentAssnIndex, assnIds.length - 1);
    renderAssignStep();
}

async function assignCurrentName() {
    const name = document.getElementById('student-name-input').value.trim();
    if (!name) return;
    for (let t of assnIds) {
        if (gradingData[t]?.name === name) delete gradingData[t].name;
    }
    const assnId = assnIds[currentAssnIndex];
    gradingData[assnId].name = name;
    scheduleAutosave();
    updateAssignDropdown();

    // No student csv → assign and advance. With csv, unknown names still assign but warn and stay.
    if (studentsList.length > 0 && !nameIsInStudentList(name)) {
        showAssignNameWarning();
        input.blur();
        focusNavSentinel('assign-focus-sentinel');
        return;
    }

    clearAssignNameWarning();
    nextAssn();
}

function renderStudentSuggestions(val = "") {
    const list = document.getElementById('autocomplete-list');
    list.innerHTML = '';
    if (!studentsList.length) {
        currentSuggestions = [];
        highlightedSuggestionIndex = -1;
        return;
    }
    const usedNames = Object.values(gradingData).filter(d => d?.name).map(d => d.name);
    const normVal = (val || "").toLowerCase();
    const matches = studentsList.filter(s => !normVal || s.toLowerCase().includes(normVal));
    matches.sort((a, b) => {
        const aUsed = usedNames.includes(a);
        const bUsed = usedNames.includes(b);
        if (aUsed && !bUsed) return 1;
        if (!aUsed && bUsed) return -1;
        return a.localeCompare(b, undefined, { sensitivity: 'base' });
    });
    currentSuggestions = matches;
    highlightedSuggestionIndex = matches.length ? 0 : -1;

    for (let i = 0; i < matches.length; i++) {
        const m = matches[i];
        const div = document.createElement('div');
        div.innerHTML = m;
        if (i === highlightedSuggestionIndex) {
            div.classList.add('active');
        }
        if (usedNames.includes(m)) {
            div.style.color = 'gray';
            div.style.textDecoration = 'line-through';
            const prevAssn = Object.keys(gradingData).find(k => gradingData[k]?.name === m);
            div.innerHTML += ` (Assigned to Assn ${prevAssn})`;
        }
        div.onclick = function() {
            input.value = m;
            list.innerHTML = '';
            assignCurrentName();
        };
        list.appendChild(div);
    }
}

function refreshSuggestionHighlight() {
    const list = document.getElementById('autocomplete-list');
    const rows = list.querySelectorAll('div');
    rows.forEach((row, idx) => row.classList.toggle('active', idx === highlightedSuggestionIndex));
}

input.addEventListener('input', function() {
    clearAssignNameWarning();
    renderStudentSuggestions(this.value);
});
input.addEventListener('focus', function() {
    clearAssignNameWarning();
    renderStudentSuggestions(this.value);
});
selectAllOnFirstClick(input);
input.addEventListener('keydown', function(e) {
    if (e.key === 'ArrowDown') {
        if (!currentSuggestions.length) return;
        e.preventDefault();
        highlightedSuggestionIndex = (highlightedSuggestionIndex + 1) % currentSuggestions.length;
        input.value = currentSuggestions[highlightedSuggestionIndex];
        refreshSuggestionHighlight();
    } else if (e.key === 'ArrowUp') {
        if (!currentSuggestions.length) return;
        e.preventDefault();
        highlightedSuggestionIndex = (highlightedSuggestionIndex - 1 + currentSuggestions.length) % currentSuggestions.length;
        input.value = currentSuggestions[highlightedSuggestionIndex];
        refreshSuggestionHighlight();
    } else if (e.key === 'Enter') {
        e.preventDefault();
        if (currentSuggestions.length && highlightedSuggestionIndex >= 0) {
            input.value = currentSuggestions[highlightedSuggestionIndex];
        }
        assignCurrentName();
        document.getElementById('autocomplete-list').innerHTML = '';
        currentSuggestions = [];
        highlightedSuggestionIndex = -1;
    }
});
document.addEventListener('click', function (e) {
    if (e.target !== input) {
        document.getElementById('autocomplete-list').innerHTML = '';
        currentSuggestions = [];
        highlightedSuggestionIndex = -1;
    }
    if (!e.target.closest('.status-dropdown')) {
        document.querySelectorAll('.status-dropdown-menu').forEach(m => m.classList.add('hidden'));
    }
});
