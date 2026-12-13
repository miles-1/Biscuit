// Classes manager modal + Create Assignment class dropdown.

let classesCache = [];

function openHelpModal() {
    const modal = document.getElementById('help-modal');
    if (modal) modal.classList.remove('hidden');
}

function closeHelpModal() {
    const modal = document.getElementById('help-modal');
    if (modal) modal.classList.add('hidden');
}

function openClassesModal() {
    const modal = document.getElementById('classes-modal');
    if (!modal) return;
    modal.classList.remove('hidden');
    refreshClassesUi();
}

function closeClassesModal() {
    const modal = document.getElementById('classes-modal');
    if (modal) modal.classList.add('hidden');
    refreshClassSelect();
}

function downloadLog() {
    window.location.href = '/api/download_log';
}

function setClassesStatus(message, isError = false) {
    const el = document.getElementById('classes-modal-status');
    if (!el) return;
    el.textContent = message || '';
    el.classList.toggle('error', !!isError);
}

function formatLastEdited(isoLike) {
    if (!isoLike) return '—';
    const d = new Date(isoLike);
    if (Number.isNaN(d.getTime())) return String(isoLike);
    return d.toLocaleString();
}

async function fetchClasses() {
    const res = await fetch('/api/classes');
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.status !== 'success') {
        throw new Error(data.message || 'Failed to list classes.');
    }
    classesCache = Array.isArray(data.classes) ? data.classes : [];
    return classesCache;
}

function renderClassesTable(classes) {
    const tbody = document.getElementById('classes-table-body');
    if (!tbody) return;
    tbody.innerHTML = '';
    if (!classes.length) {
        const tr = document.createElement('tr');
        const td = document.createElement('td');
        td.colSpan = 7;
        td.textContent = 'No classes yet. Add one below.';
        td.style.color = 'var(--text-muted)';
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
    }
    for (const cls of classes) {
        const name = cls.class_name || '';
        const tr = document.createElement('tr');
        tr.className = 'classes-row';
        tr.title = 'Click to reveal in file manager';
        tr.addEventListener('click', () => revealClass(name));

        const cells = [
            name,
            String(cls.num_students ?? 0),
            cls.has_student_id ? 'Yes' : 'No',
            cls.has_student_email ? 'Yes' : 'No',
            cls.has_namereader ? 'Yes' : 'No',
            formatLastEdited(cls.last_edited),
        ];
        const nameReaderCol = 4;
        cells.forEach((text, i) => {
            const td = document.createElement('td');
            td.textContent = text;
            if (i === 0) td.className = 'classes-name-cell';
            if (i === nameReaderCol) {
                td.className = 'classes-row-actions classes-namereader-cell';
                const nrBtn = document.createElement('button');
                nrBtn.type = 'button';
                nrBtn.textContent = cls.has_namereader ? 'Name Reader…' : 'Train…';
                nrBtn.title = cls.has_namereader
                    ? 'Fine-tune or retrain the name reader for this class'
                    : 'Train a name reader for this class';
                nrBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    openNameReaderForClass(name);
                });
                td.append(' ', nrBtn);
            }
            tr.appendChild(td);
        });

        const actions = document.createElement('td');
        actions.className = 'classes-row-actions';
        const deleteBtn = document.createElement('button');
        deleteBtn.type = 'button';
        deleteBtn.textContent = 'x';
        deleteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            deleteClassPrompt(name);
        });
        actions.appendChild(deleteBtn);
        tr.appendChild(actions);
        tbody.appendChild(tr);
    }
}

async function refreshClassesUi() {
    setClassesStatus('');
    try {
        const classes = await fetchClasses();
        renderClassesTable(classes);
        await refreshClassSelect();
    } catch (e) {
        renderClassesTable([]);
        setClassesStatus(e.message || String(e), true);
    }
}

const CLASS_SELECT_IDS = ['gen-class-select', 'proc-class-select', 'nr-class-select'];

function classSelectElements() {
    return CLASS_SELECT_IDS.map((id) => document.getElementById(id)).filter(Boolean);
}

async function refreshClassSelect() {
    const selects = classSelectElements();
    if (!selects.length) return;
    try {
        if (!classesCache.length) await fetchClasses();
    } catch (e) {
        // Keep whatever options exist if list fails mid-session.
    }
    for (const select of selects) {
        const prev = select.value;
        select.innerHTML = '';
        const none = document.createElement('option');
        none.value = '';
        none.textContent = '(none)';
        select.appendChild(none);
        for (const cls of classesCache) {
            const opt = document.createElement('option');
            opt.value = cls.class_name || '';
            opt.textContent = cls.class_name || '';
            select.appendChild(opt);
        }
        if ([...select.options].some((o) => o.value === prev)) {
            select.value = prev;
        } else {
            select.value = '';
        }
    }
}

async function revealClass(className) {
    if (!className) return;
    try {
        const res = await fetch('/api/classes/reveal', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ class_name: className }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.status !== 'success') {
            setClassesStatus(data.message || 'Could not reveal class file.', true);
        }
    } catch (e) {
        setClassesStatus(e.message || String(e), true);
    }
}

async function deleteClassPrompt(className) {
    const ok = window.confirm(`Delete class “${className}”? This cannot be undone.`);
    if (!ok) return;
    setClassesStatus('');
    try {
        const res = await fetch('/api/classes/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ class_name: className }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.status !== 'success') {
            setClassesStatus(data.message || 'Delete failed.', true);
            return;
        }
        await refreshClassesUi();
    } catch (e) {
        setClassesStatus(e.message || String(e), true);
    }
}

// Native OS file dialog (not the in-app path browser). Browser security hides the full path,
// so we keep the File object and upload its text when adding the class.
let pendingNewClassCsvFile = null;

function pickNewClassCsvNative() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.csv,text/csv';
    input.style.display = 'none';
    input.addEventListener('change', () => {
        const file = input.files && input.files[0] ? input.files[0] : null;
        pendingNewClassCsvFile = file;
        const pathEl = document.getElementById('new-class-csv-path');
        if (pathEl) pathEl.value = file ? file.name : '';
        input.remove();
    });
    document.body.appendChild(input);
    input.click();
}

function clearPendingNewClassCsv() {
    pendingNewClassCsvFile = null;
    const pathEl = document.getElementById('new-class-csv-path');
    if (pathEl) pathEl.value = '';
}

async function addNewClass() {
    const nameInput = document.getElementById('new-class-name');
    const className = (nameInput?.value || '').trim();
    if (!className) {
        setClassesStatus('Enter a class name.', true);
        return;
    }
    if (!pendingNewClassCsvFile) {
        setClassesStatus('Select a roster CSV file.', true);
        return;
    }
    setClassesStatus('Adding class…');
    try {
        const csvText = await pendingNewClassCsvFile.text();
        const res = await fetch('/api/classes', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ class_name: className, csv_text: csvText }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok || data.status !== 'success') {
            setClassesStatus(data.message || 'Could not add class.', true);
            return;
        }
        if (nameInput) nameInput.value = '';
        clearPendingNewClassCsv();
        await refreshClassesUi();
        const added = data.class?.class_name || className;
        for (const select of classSelectElements()) {
            select.value = added;
        }
        setClassesStatus(`Added class “${className}”.`);
    } catch (e) {
        setClassesStatus(e.message || String(e), true);
    }
}

function createNewMasterStub() {
    openMasterBuilder();
}

function visibleWorkspaceId() {
    if (gradingUI && !gradingUI.classList.contains('hidden')) return 'grading-ui';
    const verify = document.getElementById('verify-sec');
    if (verify && !verify.classList.contains('hidden')) return 'verify-sec';
    if (builderSection && !builderSection.classList.contains('hidden')) return 'builder-sec';
    if (generateSection && !generateSection.classList.contains('hidden')) return 'generate-sec';
    if (processSection && !processSection.classList.contains('hidden')) return 'process-sec';
    if (gradeSection && !gradeSection.classList.contains('hidden')) return 'grade-sec';
    const namereader = document.getElementById('namereader-sec');
    if (namereader && !namereader.classList.contains('hidden')) return 'namereader-sec';
    if (mainMenu && !mainMenu.classList.contains('hidden')) return 'main-menu';
    return null;
}

async function goHome() {
    const current = visibleWorkspaceId();
    if (current === 'main-menu') return;

    if (current === 'builder-sec' && builderHasUnsavedChanges()) {
        const ok = await showConfirmModal({
            title: 'Leave without saving?',
            message: 'Go home without saving?',
            confirmLabel: 'Go home',
            cancelLabel: 'Cancel',
        });
        if (!ok) return;
    }
    // Grading work is already in the .assn; wait for the last save, then close the file. Verify
    // Scans closes its file through its own leave check in showSection.
    if (current !== 'verify-sec' && (archiveSessionOpen || current === 'grading-ui')) {
        if (!(await closeGradingSession())) return;
        gradingData = {};
    }
    showSection('main-menu');
}

// Name Recognition is reached from a class's row in the classes modal; its Back button returns
// here, to home with the modal open.
async function openNameReaderForClass(className) {
    const current = visibleWorkspaceId();
    const modal = document.getElementById('classes-modal');
    if (modal) modal.classList.add('hidden');
    if (current !== 'namereader-sec') {
        if (current !== 'main-menu') {
            await goHome();
            if (visibleWorkspaceId() !== 'main-menu') return;
        }
        showSection('namereader-sec');
    }
    await refreshClassSelect();
    const select = document.getElementById('nr-class-select');
    if (select && [...select.options].some((o) => o.value === className)) {
        select.value = className;
    }
    refreshNameReaderClassInfo();
}

async function leaveNameReader() {
    await goHome();
    if (visibleWorkspaceId() === 'main-menu') openClassesModal();
}

function initClassesAndHelpModals() {
    const helpClose = document.getElementById('help-modal-close');
    const helpOk = document.getElementById('help-modal-ok');
    if (helpClose) helpClose.onclick = closeHelpModal;
    if (helpOk) helpOk.onclick = closeHelpModal;

    const classesClose = document.getElementById('classes-modal-close');
    const classesDone = document.getElementById('classes-modal-done');
    if (classesClose) classesClose.onclick = closeClassesModal;
    if (classesDone) classesDone.onclick = closeClassesModal;

    refreshClassSelect().catch(() => {});
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initClassesAndHelpModals);
} else {
    initClassesAndHelpModals();
}
