// Grade Assignments - Input Grades step: per-question/per-assn navigation, answer scoring, the
// bubble/rubric/manual-score UI, and exporting the finished work. Changes auto-save into the .assn
// through scheduleAutosave() (app-grade-shared.js).

function studentFirstName(fullName) {
    if (fullName == null) return null;
    const s = String(fullName).trim();
    if (!s) return null;
    if (s.includes(',')) {
        const given = s.slice(s.indexOf(',') + 1).trim();
        return given.split(/\s+/)[0] || null;
    }
    return s.split(/\s+/)[0] || null;
}

function currentGradeAssnId() {
    const qid = questionIds[currentQIndex];
    const assns = questionsMap[qid]?.assns;
    if (!assns) return null;
    return Object.keys(assns)[currentAssnIndexForQ];
}

function applyFeedbackTemplateName(text, assnId = currentGradeAssnId()) {
    const name = studentFirstName(gradingData?.[assnId]?.name);
    if (!name) return text;
    return String(text).split('{{name}}').join(name);
}

async function finishNameAssn() {
    await commitCurrentGradingData();
    gradeStep1.classList.add('hidden');
    gradeStep2.classList.remove('hidden');
    buildQuestionMap();
    currentQIndex = 0;
    currentAssnIndexForQ = 0;
    renderGradeStep();
}

async function returnToNameAssn() {
    await commitCurrentGradingData();
    gradeStep2.classList.add('hidden');
    gradeStep1.classList.remove('hidden');
    renderAssignStep();
}

function buildQuestionMap() {
    // keys of questionsMap are question IDs; keys of questionsMap[q].assns are assn IDs
    questionsMap = {};
    for (let [qId, mQ] of Object.entries(masterQuestions)) {
        let assnVerQs = {};
        Object.entries(gradingData).forEach(([assnId, qData]) => {
            if (assnId === "feedback-templates" || !qData?.questions) return;
            let qs = qData.questions;
            let v_q = qs.find(q => q.id == qId)
            if (v_q) {assnVerQs[assnId] = v_q;}
        })
        if (Object.keys(assnVerQs).length > 0) {
            questionsMap[qId] = { masterQ: mQ, assns: assnVerQs };
        }
    }
    questionIds = Object.keys(questionsMap)
}

function updateGradeDropdowns() {
    // questions dropdown
    const qItems = Object.entries(questionsMap).map(([qId, qData]) => ({
        label: `Question ${qId}`,
        isComplete: Object.values(qData.assns).every(q => q?.is_graded === true)
    }));
    renderStatusDropdown('grade-q-dropdown', qItems, currentQIndex, jumpToQ);
    // assns dropdown
    const currentAssns = questionsMap[questionIds[currentQIndex]].assns;
    const assnItems = Object.entries(currentAssns).map(([assnId, q]) => ({
        label: `Assn ${assnId}`,
        isComplete: q?.is_graded === true
    }));
    renderStatusDropdown('grade-assn-dropdown', assnItems, currentAssnIndexForQ, jumpToGradeAssn);
    // buttons
    document.getElementById('btn-prev-q').disabled = (currentQIndex <= 0);
    document.getElementById('btn-next-q').disabled = (currentQIndex >= questionIds.length - 1);
    document.getElementById('btn-prev-assn-grade').disabled = (currentAssnIndexForQ <= 0);
    document.getElementById('btn-next-assn-grade').disabled = (currentAssnIndexForQ >= Object.keys(currentAssns).length - 1);
    const ungraded = ungradedAssnIndicesForQ().length;
    const nextUngradedBtn = document.getElementById('btn-next-ungraded-grade');
    nextUngradedBtn.textContent = `Next Ungraded for Question (${ungraded || 'None'} Remaining)`;
    nextUngradedBtn.disabled = ungraded === 0;
    fitWorkspaceToolbars();
}

// Index of the nearest question in direction `step` that this assignment has, or -1.
function findQuestionWithAssn(fromQIndex, step, assnId) {
    for (let i = fromQIndex + step; i >= 0 && i < questionIds.length; i += step) {
        if (assnId in questionsMap[questionIds[i]].assns) return i;
    }
    return -1;
}

function ungradedAssnIndicesForQ() {
    const assns = questionsMap[questionIds[currentQIndex]]?.assns || {};
    const ungraded = [];
    Object.values(assns).forEach((q, i) => {
        if (q?.is_graded !== true) ungraded.push(i);
    });
    return ungraded;
}

// Open question `qIndex` on the same assignment when it has that question, else its first one.
async function showQuestionKeepingAssn(qIndex) {
    const assnId = currentGradeAssnId();
    await commitCurrentGradingData();
    currentQIndex = qIndex;
    const assnKeys = Object.keys(questionsMap[questionIds[qIndex]].assns);
    currentAssnIndexForQ = Math.max(0, assnKeys.indexOf(assnId));
    renderGradeStep();
}

async function jumpToQ(idx) {
    await showQuestionKeepingAssn(parseInt(idx));
}
async function jumpToGradeAssn(idx) {
    await commitCurrentGradingData();
    currentAssnIndexForQ = parseInt(idx);
    renderGradeStep();
}
async function showQuestionFromFirstAssn(qIndex) {
    await commitCurrentGradingData();
    currentQIndex = qIndex;
    currentAssnIndexForQ = 0;
    renderGradeStep();
}
async function prevQ() {
    if (currentQIndex > 0) await showQuestionFromFirstAssn(currentQIndex - 1);
}
async function nextQ() {
    if (currentQIndex < questionIds.length - 1) await showQuestionFromFirstAssn(currentQIndex + 1);
}
// Shift+Up/Down: stay on this assignment, skipping questions it does not have.
async function prevQSameAssn() {
    const target = findQuestionWithAssn(currentQIndex, -1, currentGradeAssnId());
    if (target >= 0) await showQuestionKeepingAssn(target);
}
async function nextQSameAssn() {
    const target = findQuestionWithAssn(currentQIndex, 1, currentGradeAssnId());
    if (target >= 0) await showQuestionKeepingAssn(target);
}
async function nextUngradedGradeAssn() {
    const ungraded = ungradedAssnIndicesForQ();
    if (ungraded.length === 0) return;
    const next = ungraded.find(i => i > currentAssnIndexForQ) ?? ungraded[0];
    if (next === currentAssnIndexForQ) return;
    await commitCurrentGradingData();
    currentAssnIndexForQ = next;
    renderGradeStep();
}
async function prevGradeAssn() {
    if (currentAssnIndexForQ > 0) {
        await commitCurrentGradingData();
        currentAssnIndexForQ--;
        renderGradeStep();
    }
}
async function nextGradeAssn() {
    if (currentAssnIndexForQ < Object.keys(questionsMap[questionIds[currentQIndex]].assns).length - 1) {
        await commitCurrentGradingData();
        currentAssnIndexForQ++;
        renderGradeStep();
    }
}

// Questions on missing or unscanned pages have no detected answer. Treat it as unreadable so the
// grader has to pick one, rather than it scoring as unanswered.
function detectedAnswer(currentItem, qType, numOptions) {
    if (currentItem.answer !== undefined) return currentItem.answer;
    return qType === 'true_false' ? Array(numOptions).fill("unknown") : "unknown";
}

// Effective answer for a multiple-choice item: a manual override (if present) replaces detection.
function multipleChoiceEffective(currentItem) {
    return currentItem.manual_answer !== undefined
        ? currentItem.manual_answer
        : detectedAnswer(currentItem, 'multiple_choice');
}

// Effective per-statement answers for a true/false item: non-null manual overrides replace
// detection; null entries fall back to whatever was detected for that statement.
function trueFalseEffective(currentItem, numOptions) {
    const detected = detectedAnswer(currentItem, 'true_false', numOptions);
    const manual = Array.isArray(currentItem.manual_answer) ? currentItem.manual_answer : null;
    return detected.map((d, k) => (manual && manual[k] != null) ? manual[k] : d);
}

// Score a multiple-choice answer, or null when it cannot be graded yet (detection is "unknown"
// and the grader has not overridden it). "unanswered" is gradeable and simply scores zero.
// No key (null/undefined correctAnswer): any selected option gets full credit; unanswered scores zero.
function gradeMultipleChoice(effective, correctAnswer, pts) {
    if (effective === "unknown") return null;
    if (correctAnswer == null) return Number.isInteger(effective) ? pts : 0;
    if (Number.isInteger(effective)) return effective === correctAnswer ? pts : 0;
    return 0;
}

// Score a true/false answer, or null when any statement is still an unresolved "unknown".
// No key (null/undefined correctAnswer): full credit only when every statement is true or false.
function gradeTrueFalse(effective, correctAnswer, pts) {
    if (!Array.isArray(effective) || effective.length === 0) return null;
    if (effective.some(v => v === "unknown")) return null;
    if (correctAnswer == null) {
        return effective.every(v => v === true || v === false) ? pts : 0;
    }
    const trueSet = new Set(correctAnswer);
    let correct = 0;
    for (let i = 0; i < effective.length; i++) {
        const expectedTrue = trueSet.has(i);
        if (effective[i] === true && expectedTrue) correct++;
        else if (effective[i] === false && !expectedTrue) correct++;
    }
    if (correct === effective.length) return pts;
    // At most 2 decimals (2 of 3 on a 1-point question = 0.67). Must match _score_from_answer in
    // src/ServerUtils.jl, which pre-grades the same answers.
    return Math.round((correct / effective.length) * pts * 100) / 100;
}

function makeBubble(isCorrect, detectionUnknown, isDetected, isSelected) {
    const circle = document.createElement('div');
    circle.classList.add('bubble-circle');
    if (isCorrect) circle.classList.add('correct');
    if (detectionUnknown) circle.classList.add('unknown');
    else if (isDetected) circle.classList.add('detected');
    const inset = document.createElement('div');
    inset.classList.add('bubble-inset');
    if (isSelected) inset.classList.add('selected');
    circle.appendChild(inset);
    return circle
}

function makeLegendBubble(...classNames) {
    const circle = document.createElement('div');
    circle.classList.add('bubble-circle', ...classNames);
    const inset = document.createElement('div');
    inset.classList.add('bubble-inset');
    circle.appendChild(inset);
    return circle;
}

function getOptionPermutation(item, numOptions) {
    const p = item?.option_permutation;
    if (Array.isArray(p) && p.length === numOptions) return p.map(Number);
    return Array.from({ length: numOptions }, (_, i) => i);
}

// Keep master_answer in master-option index space from the effective (manual-or-detected) answer.
function syncMasterAnswer(item, qType, numOptions) {
    const perm = getOptionPermutation(item, numOptions);
    // Persist non-identity permutations only (identity is implied when omitted).
    if (perm.every((v, i) => v === i)) delete item.option_permutation;
    else item.option_permutation = perm;

    if (qType === 'multiple_choice') {
        const eff = multipleChoiceEffective(item);
        if (eff === 'unanswered' || eff === 'unknown') item.master_answer = eff;
        else if (Number.isInteger(eff)) item.master_answer = perm[eff];
        else delete item.master_answer;
        return;
    }
    if (qType === 'true_false') {
        const eff = trueFalseEffective(item, numOptions);
        const selected = Array(numOptions).fill('unanswered');
        for (let k = 0; k < numOptions; k++) selected[perm[k]] = eff[k];
        item.master_answer = selected;
    }
}

function formatChartTick(v) {
    if (!Number.isFinite(v)) return '';
    if (Math.abs(v - Math.round(v)) < 1e-9) return String(Math.round(v));
    return String(parseFloat(v.toFixed(2)));
}

function pickAxisTicks(minV, maxV, maxLabels = 5) {
    if (!(maxV > minV)) return [minV];
    const n = Math.max(2, Math.min(maxLabels, 5));
    const ticks = [];
    for (let i = 0; i < n; i++) {
        ticks.push(minV + (maxV - minV) * (i / (n - 1)));
    }
    return ticks;
}

// Pick a percent-axis ceiling and ≤5 tick labels (including 0 and max), with short integer-ish steps.
function nicePercentAxis(dataMax, maxTicks = 5) {
    const maxSteps = Math.max(1, maxTicks - 1);
    const raw = Math.max(0, Number(dataMax) || 0);
    if (!(raw > 0)) return { maxY: 5, ticks: [0, 5] };

    const target = Math.min(100, raw);
    const stepCandidates = [1, 2, 5, 10, 20, 25, 50, 100];
    let best = null;
    for (const step of stepCandidates) {
        const nSteps = Math.ceil(target / step);
        if (nSteps < 1 || nSteps > maxSteps) continue;
        const maxY = nSteps * step;
        if (maxY > 100) continue;
        if (
            !best
            || maxY < best.maxY
            || (maxY === best.maxY && step < best.step)
        ) {
            best = { maxY, step, nSteps };
        }
    }
    if (!best) {
        // High percents that need the full 0–100 range with ≤5 ticks.
        best = { maxY: 100, step: 25, nSteps: 4 };
    }
    const ticks = [];
    for (let i = 0; i <= best.nSteps; i++) ticks.push(i * best.step);
    ticks[ticks.length - 1] = best.maxY;
    return { maxY: best.maxY, ticks };
}

function computeHistogramSpec(scores, maxPoints) {
    const maxP = Number(maxPoints);
    if (!(maxP > 0) || !scores.length) return null;
    const unique = [...new Set(scores.map(Number).filter(Number.isFinite))].sort((a, b) => a - b);
    let targetWidth;
    if (unique.length < 2) {
        targetWidth = maxP < 3 ? maxP / 3 : 1;
    } else {
        let minDiff = Infinity;
        for (let i = 1; i < unique.length; i++) {
            const d = unique[i] - unique[i - 1];
            if (d > 0 && d < minDiff) minDiff = d;
        }
        targetWidth = Math.min(1, minDiff);
    }
    if (!(targetWidth > 0)) targetWidth = 1;
    // Split [0, maxP) into equal-width bins, then add a dedicated final bin for maxP
    // so a perfect score never merges with the previous interval (e.g. 0,1,2 on a 2-pt question).
    let nInterior = Math.ceil(maxP / targetWidth);
    nInterior = Math.max(1, Math.min(14, nInterior));
    const width = maxP / nInterior;
    const nBins = nInterior + 1;
    const edges = Array.from({ length: nInterior }, (_, i) => i * width);
    edges.push(maxP);
    const counts = Array(nBins).fill(0);
    for (const raw of scores) {
        const s = Number(raw);
        let idx;
        if (!(s < maxP)) idx = nBins - 1;
        else {
            idx = Math.floor(s / width);
            if (idx < 0) idx = 0;
            if (idx >= nInterior) idx = nInterior - 1;
        }
        counts[idx]++;
    }
    return { counts, nBins, nInterior, width, edges, maxPoints: maxP, graded: scores.length };
}

function collectGradedAssnItems(qId) {
    const entry = questionsMap[qId];
    if (!entry?.assns) return [];
    return Object.values(entry.assns).filter((q) => q?.is_graded === true);
}

function buildSvgEl(name, attrs = {}) {
    const el = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
}

function chartTooltipEl() {
    let tip = document.getElementById('response-chart-tooltip');
    if (!tip) {
        tip = document.createElement('div');
        tip.id = 'response-chart-tooltip';
        tip.className = 'response-chart-tooltip hidden';
        document.body.appendChild(tip);
    }
    return tip;
}

// Any element inside the chart with a `data-tip` attribute shows that text on hover; the innermost
// one wins, so a TF segment's tip beats its column's.
function attachChartTooltip(svg) {
    const tip = chartTooltipEl();
    const hide = () => tip.classList.add('hidden');
    svg.addEventListener('pointermove', (e) => {
        const node = e.target.closest?.('[data-tip]');
        if (!node || !svg.contains(node)) { hide(); return; }
        tip.textContent = node.getAttribute('data-tip');
        tip.classList.remove('hidden');
        tip.style.left = `${e.clientX + 12}px`;
        tip.style.top = `${e.clientY + 12}px`;
    });
    svg.addEventListener('pointerleave', hide);
}

// `42% (21 / 50)`
function formatPctCount(count, graded) {
    const pct = graded > 0 ? (100 * count) / graded : 0;
    return `${formatChartTick(pct)}% (${count} / ${graded})`;
}

// Geometry shared by every response chart: n category slots across the plot, a percent scale
// from 0 to maxY, and `graded` people behind 100%.
function makeChartFrame(n, maxY, graded) {
    const W = 230, H = 112;
    const padL = 30, padR = 24, padT = 8, padB = 18;
    const f = {
        W, H, n, maxY, graded,
        left: padL, right: W - padR, top: padT, bottom: H - padB,
        plotW: W - padL - padR, plotH: H - padT - padB,
        gap: 2,
    };
    f.slotW = f.plotW / Math.max(1, n);
    f.barW = Math.max(2, f.slotW - f.gap);
    f.slotX = (i) => f.left + i * f.slotW;
    f.barX = (i) => f.slotX(i) + f.gap / 2;
    f.y = (pct) => f.bottom - f.plotH * (pct / maxY);
    f.svg = buildSvgEl('svg', { class: 'response-chart', viewBox: `0 0 ${W} ${H}`, width: W, height: H });
    return f;
}

// Left axis: % of graded responses. Right axis: number of people at the same heights, labelled
// only where that number is whole.
function drawChartAxes(f, yTicks) {
    const { svg } = f;
    for (const yt of yTicks) {
        const y = f.y(yt);
        svg.appendChild(buildSvgEl('line', {
            x1: f.left, y1: y, x2: f.right, y2: y,
            stroke: 'currentColor', 'stroke-width': 0.5, opacity: 0.25,
        }));
        const pctLabel = buildSvgEl('text', { x: f.left - 3, y: y + 3, 'text-anchor': 'end', 'font-size': 8, fill: 'currentColor' });
        pctLabel.textContent = `${formatChartTick(yt)}%`;
        svg.appendChild(pctLabel);
        if (f.graded > 0) {
            const count = (yt / 100) * f.graded;
            if (Math.abs(count - Math.round(count)) < 1e-9) {
                const countLabel = buildSvgEl('text', { x: f.right + 3, y: y + 3, 'text-anchor': 'start', 'font-size': 8, fill: 'currentColor' });
                countLabel.textContent = String(Math.round(count));
                svg.appendChild(countLabel);
            }
        }
    }
    const axis = (x1, y1, x2, y2) => svg.appendChild(buildSvgEl('line', { x1, y1, x2, y2, stroke: 'currentColor', 'stroke-width': 1 }));
    axis(f.left, f.top, f.left, f.bottom);
    axis(f.right, f.top, f.right, f.bottom);
    axis(f.left, f.bottom, f.right, f.bottom);
}

// One invisible full-height rect per category; hovering it tints the column and shows its tip.
// Returns the column groups so bars can be drawn inside them (keeping the column hovered).
function drawHoverColumns(f, tips) {
    return tips.map((tipText, i) => {
        // The tip sits on the group so the bars inside it show it too.
        const g = buildSvgEl('g', { class: 'chart-col', 'data-tip': tipText });
        g.appendChild(buildSvgEl('rect', {
            class: 'chart-col-hl',
            x: f.slotX(i), y: f.top, width: f.slotW, height: f.plotH,
        }));
        f.svg.appendChild(g);
        return g;
    });
}

function drawBars(f, cols, values, correctSet) {
    values.forEach((v, i) => {
        const h = Math.max(0, f.plotH * (Number(v) / f.maxY));
        cols[i].appendChild(buildSvgEl('rect', {
            x: f.barX(i), y: f.bottom - h, width: f.barW, height: h,
            class: correctSet?.has(i) ? 'response-bar correct' : 'response-bar',
        }));
    });
}

// Small grey "×" just above the x-axis for categories no one chose.
function drawEmptyMarks(f, cols, counts) {
    const r = 2.5;
    counts.forEach((c, i) => {
        if (c !== 0) return;
        const cx = f.barX(i) + f.barW / 2;
        const cy = f.bottom - r - 2;
        const mark = buildSvgEl('path', {
            class: 'response-empty-mark',
            d: `M${cx - r} ${cy - r}L${cx + r} ${cy + r}M${cx + r} ${cy - r}L${cx - r} ${cy + r}`,
        });
        cols[i].appendChild(mark);
    });
}

function drawXLabels(f, labels) {
    labels.forEach((label, i) => {
        if (!label) return;
        const t = buildSvgEl('text', {
            x: f.barX(i) + f.barW / 2, y: f.H - 4, 'text-anchor': 'middle', 'font-size': 8, fill: 'currentColor',
        });
        t.textContent = String(label);
        f.svg.appendChild(t);
    });
}

// TF: one stack per statement, F at the bottom, T in the middle, NA (the rest) on top.
// segs[i] = [{ key, pct, kind: '' | 'correct' | 'na', tip }...] bottom to top.
function drawStackedBars(f, cols, segs) {
    segs.forEach((stack, i) => {
        let base = 0;
        for (const seg of stack) {
            if (!(seg.pct > 0)) continue;
            const y0 = f.y(base);
            const y1 = f.y(base + seg.pct);
            base += seg.pct;
            const h = y0 - y1;
            const isOutline = seg.kind === 'na';
            // Inset outlines by half the stroke so the dotted border stays inside the segment;
            // leave a hairline above filled segments so two grey ones (no key) stay apart.
            const inset = isOutline ? 0.5 : 0;
            const topGap = !isOutline && h > 2 ? 0.75 : 0;
            cols[i].appendChild(buildSvgEl('rect', {
                x: f.barX(i) + inset, y: y1 + inset + topGap,
                width: Math.max(0, f.barW - 2 * inset), height: Math.max(0, h - 2 * inset - topGap),
                class: `response-bar ${seg.kind}`, 'data-tip': seg.tip,
            }));
            const minW = seg.key.length > 1 ? 10 : 6;
            if (h >= 10 && f.barW >= minW) {
                const t = buildSvgEl('text', {
                    x: f.barX(i) + f.barW / 2, y: (y0 + y1) / 2 + 2.5,
                    'text-anchor': 'middle', 'font-size': 7, class: `response-seg-label ${seg.kind}`,
                });
                t.textContent = seg.key;
                cols[i].appendChild(t);
            }
        }
    });
}

// Histogram: dotted red line at the mean score. Bars are labelled by their lower edge at their
// centre, so that is where each edge score sits (the last bar, maxPoints, lands on its centre too).
function drawAverageLine(f, spec, mean) {
    const clamped = Math.min(spec.maxPoints, Math.max(0, mean));
    const x = f.barX(0) + f.barW / 2 + (clamped / spec.width) * f.slotW;
    const tipText = `Average: ${formatChartTick(mean)}`;
    f.svg.appendChild(buildSvgEl('line', { class: 'response-avg-line', x1: x, y1: f.top, x2: x, y2: f.bottom }));
    f.svg.appendChild(buildSvgEl('line', { class: 'response-avg-hit', x1: x, y1: f.top, x2: x, y2: f.bottom, 'data-tip': tipText }));
}

function renderMcTfResponseChart(qId, qType, numOptions, masterCorrect) {
    const graded = collectGradedAssnItems(qId);
    const nGraded = graded.length;
    const correctSet = new Set();
    if (Array.isArray(masterCorrect)) masterCorrect.forEach((i) => correctSet.add(Number(i)));
    else if (Number.isInteger(masterCorrect)) correctSet.add(masterCorrect);
    const hasKey = masterCorrect != null;
    const labels = Array.from({ length: numOptions }, (_, i) => String(i + 1));
    const pctOf = (c) => (nGraded > 0 ? (100 * c) / nGraded : 0);

    if (qType === 'multiple_choice') {
        const counts = Array(numOptions).fill(0);
        for (const item of graded) {
            syncMasterAnswer(item, qType, numOptions);
            const sm = item.master_answer;
            if (Number.isInteger(sm) && sm >= 0 && sm < numOptions) counts[sm] += 1;
        }
        const values = counts.map(pctOf);
        const { maxY, ticks } = nicePercentAxis(Math.max(0, ...values), 5);
        const f = makeChartFrame(numOptions, maxY, nGraded);
        drawChartAxes(f, ticks);
        const cols = drawHoverColumns(f, counts.map((c, i) =>
            `Master Option Number: ${i + 1}\nPercent Response: ${formatPctCount(c, nGraded)}`));
        drawBars(f, cols, values, hasKey ? correctSet : null);
        if (nGraded > 0) drawEmptyMarks(f, cols, counts);
        drawXLabels(f, labels);
        attachChartTooltip(f.svg);
        return f.svg;
    }

    // True/false: count True, False and everything else per statement.
    const tCount = Array(numOptions).fill(0);
    const fCount = Array(numOptions).fill(0);
    for (const item of graded) {
        syncMasterAnswer(item, qType, numOptions);
        const sm = item.master_answer;
        if (!Array.isArray(sm)) continue;
        for (let m = 0; m < numOptions; m++) {
            if (sm[m] === true) tCount[m] += 1;
            else if (sm[m] === false) fCount[m] += 1;
        }
    }
    const naCount = tCount.map((t, m) => Math.max(0, nGraded - t - fCount[m]));
    const { maxY, ticks } = nicePercentAxis(100, 5);
    const f = makeChartFrame(numOptions, maxY, nGraded);
    drawChartAxes(f, ticks);
    const head = (m) => `Master Statement Number: ${m + 1}`;
    const cols = drawHoverColumns(f, labels.map((_, m) => [
        head(m),
        `True: ${formatPctCount(tCount[m], nGraded)}`,
        `False: ${formatPctCount(fCount[m], nGraded)}`,
        `NA: ${formatPctCount(naCount[m], nGraded)}`,
    ].join('\n')));
    const segs = labels.map((_, m) => {
        const trueIsCorrect = hasKey && correctSet.has(m);
        const falseIsCorrect = hasKey && !correctSet.has(m);
        return [
            { key: 'F', pct: pctOf(fCount[m]), kind: falseIsCorrect ? 'correct' : '', tip: `${head(m)}\nFalse: ${formatPctCount(fCount[m], nGraded)}` },
            { key: 'T', pct: pctOf(tCount[m]), kind: trueIsCorrect ? 'correct' : '', tip: `${head(m)}\nTrue: ${formatPctCount(tCount[m], nGraded)}` },
            { key: 'NA', pct: pctOf(naCount[m]), kind: 'na', tip: `${head(m)}\nNA: ${formatPctCount(naCount[m], nGraded)}` },
        ];
    });
    drawStackedBars(f, cols, segs);
    drawXLabels(f, labels);
    attachChartTooltip(f.svg);
    return f.svg;
}

function renderScoreHistogramChart(qId, maxPoints) {
    const scores = collectGradedAssnItems(qId)
        .map((q) => q.points)
        .filter((p) => typeof p === 'number' && Number.isFinite(p));
    const spec = computeHistogramSpec(scores, maxPoints);
    if (!spec) return null;
    const nGraded = spec.graded;
    const values = spec.counts.map((c) => (100 * c) / nGraded);
    const binLabels = values.map((_, i) => {
        const lo = spec.edges[i];
        if (i === spec.nBins - 1) return formatChartTick(lo);
        return `${formatChartTick(lo)}–${formatChartTick(spec.edges[i + 1])}`;
    });
    // Label each bar by its lower edge (last bar = max score), at most 5 labels.
    const labels = spec.edges.map((lo) => formatChartTick(lo));
    if (spec.nBins > 5) {
        const keep = new Set(pickAxisTicks(0, spec.nBins - 1, 5).map((v) => Math.round(v)));
        for (let i = 0; i < labels.length; i++) {
            if (!keep.has(i)) labels[i] = '';
        }
    }
    const { maxY, ticks } = nicePercentAxis(Math.max(0, ...values), 5);
    const f = makeChartFrame(spec.nBins, maxY, nGraded);
    drawChartAxes(f, ticks);
    const cols = drawHoverColumns(f, spec.counts.map((c, i) =>
        `Score: ${binLabels[i]}\nPercent: ${formatPctCount(c, nGraded)}`));
    drawBars(f, cols, values, null);
    drawXLabels(f, labels);
    const mean = scores.reduce((acc, s) => acc + Number(s), 0) / scores.length;
    drawAverageLine(f, spec, mean);
    attachChartTooltip(f.svg);
    return f.svg;
}

function mountResponseChart(hostEl, chartSvg) {
    if (!hostEl) return;
    hostEl.innerHTML = '';
    // A chart replaced under the pointer never gets its pointerleave.
    document.getElementById('response-chart-tooltip')?.classList.add('hidden');
    if (chartSvg) hostEl.appendChild(chartSvg);
}

// Fill-in-the-blank/Essay: the correct answer (main slot) with the score histogram to its right,
// or above it when the pane is too narrow (see .grade-stats-row in style.css).
function ensureScoreStatsRow(optContainer) {
    let row = optContainer.querySelector('.grade-stats-row.score-hist-row');
    if (!row) {
        row = document.createElement('div');
        row.className = 'grade-stats-row score-hist-row';
        const main = document.createElement('div');
        main.className = 'grade-stats-main';
        const host = document.createElement('div');
        host.className = 'response-chart-host score-hist';
        row.append(main, host);
        optContainer.insertBefore(row, optContainer.firstChild);
    }
    return row;
}

function refreshScoreHistogram(optContainer, qId, maxPoints) {
    if (!(Number(maxPoints) > 0) || !optContainer) return;
    const row = ensureScoreStatsRow(optContainer);
    mountResponseChart(row.querySelector('.response-chart-host'), renderScoreHistogramChart(qId, maxPoints));
}

function renderBubbleLegend(bubbleContainer) {
    const legend = document.createElement('div');
    legend.classList.add('bubble-legend');
    const items = [
        { label: 'Correct', classes: ['correct'] },
        { label: 'Incorrect', classes: [] },
        { label: 'Detected', classes: ['detected'] },
        { label: 'Unknown', classes: ['unknown'] },
    ];
    for (const { label, classes } of items) {
        const item = document.createElement('div');
        item.classList.add('bubble-legend-item');
        item.appendChild(makeLegendBubble(...classes));
        item.appendChild(document.createTextNode(label));
        legend.appendChild(item);
    }
    bubbleContainer.appendChild(legend);
}

// Apply a grader click on one true/false statement. Clicking the value a statement already shows
// marks that statement unanswered; otherwise it overrides to the clicked value. The stored
// manual_answer holds null wherever the effective value matches detection, and the whole
// override is removed once nothing differs from detection.
function setTrueFalseStatement(currentItem, k, value, numOptions) {
    const detected = detectedAnswer(currentItem, 'true_false', numOptions);
    const effective = trueFalseEffective(currentItem, numOptions);
    effective[k] = (effective[k] === value) ? "unanswered" : value;
    const manual = effective.map((v, i) => (v === detected[i] ? null : v));
    if (manual.every(v => v === null)) {
        delete currentItem.manual_answer;
    } else {
        currentItem.manual_answer = manual;
    }
}

// Set a multiple-choice override. Re-clicking the current selection marks unanswered; selecting
// the detected value clears the override so only detection is stored.
function setMultipleChoiceAnswer(currentItem, k) {
    const detected = detectedAnswer(currentItem, 'multiple_choice');
    const effective = multipleChoiceEffective(currentItem);
    if (effective === k) {
        if (detected === "unanswered") {
            delete currentItem.manual_answer;
        } else {
            currentItem.manual_answer = "unanswered";
        }
    } else if (detected === k) {
        delete currentItem.manual_answer;
    } else {
        currentItem.manual_answer = k;
    }
}

function renderBubbles(optContainer, qType, currentItem, pts, numOptions) {
    const correctAnswer = currentItem?.correct_answer;
    const showKey = correctAnswer !== undefined && correctAnswer !== null;
    const points = (pts == null || pts === "") ? 0 : Number(pts);
    const detected = detectedAnswer(currentItem, qType, numOptions);
    const effective = qType === 'multiple_choice'
        ? multipleChoiceEffective(currentItem)
        : trueFalseEffective(currentItem, numOptions);
    const resolvedScore = qType === 'multiple_choice'
        ? gradeMultipleChoice(effective, correctAnswer, points)
        : gradeTrueFalse(effective, correctAnswer, points);
    if (resolvedScore !== null) {
        currentItem.points = resolvedScore;
        currentItem.is_graded = true;
    } else {
        delete currentItem.points;
        delete currentItem.is_graded;
    }
    syncMasterAnswer(currentItem, qType, numOptions);
    scheduleAutosave();
    updateGradeDropdowns();

    let scoreEl = optContainer.querySelector('.score-container');
    const oldBubbleContainer = optContainer.querySelector('.bubble-container');
    if (oldBubbleContainer) oldBubbleContainer.remove();
    const bubbleContainer = document.createElement('div');
    bubbleContainer.classList.add('bubble-container');

    // Bubbles (legend on top) with the response chart to their right, or above them when the pane
    // is too narrow (see .grade-stats-row in style.css).
    const statsRow = document.createElement('div');
    statsRow.classList.add('grade-stats-row');
    const bubbleMain = document.createElement('div');
    bubbleMain.classList.add('grade-stats-main', 'bubble-main');
    renderBubbleLegend(bubbleMain);
    const chartHost = document.createElement('div');
    chartHost.classList.add('response-chart-host');
    const qId = questionIds[currentQIndex];
    const masterQ = questionsMap[qId]?.masterQ;
    // Participation (no points) still gets a chart; bars stay grey when there is no key.
    const masterCorrect = points > 0 ? (masterQ?.correct_answer ?? null) : null;
    mountResponseChart(chartHost, renderMcTfResponseChart(qId, qType, numOptions, masterCorrect));
    statsRow.append(bubbleMain, chartHost);
    bubbleContainer.appendChild(statsRow);

    const perm = getOptionPermutation(currentItem, numOptions);
    if (qType === 'multiple_choice') {
        for (let k = 0; k < numOptions; k++) {
            const row = document.createElement('div');
            row.classList.add('bubble-row');
            const circle = makeBubble(showKey && correctAnswer === k, detected === "unknown", detected === k, effective === k);
            circle.onclick = () => {
                setMultipleChoiceAnswer(currentItem, k);
                renderBubbles(optContainer, qType, currentItem, pts, numOptions);
            };
            row.appendChild(circle);
            row.appendChild(document.createTextNode(`Master Option ${perm[k] + 1}`));
            bubbleMain.appendChild(row);
        }
    } else if (qType === 'true_false') {
        const hr = document.createElement('div');
        hr.style.display = 'flex'; hr.style.gap = '20px';
        hr.innerHTML = `<span style="width:20px;text-align:center;">T</span><span style="width:20px;text-align:center;">F</span>`;
        bubbleMain.appendChild(hr);
        for (let k = 0; k < numOptions; k++) {
            const detectionUnknown = detected[k] === "unknown";
            const row = document.createElement('div');
            row.classList.add('bubble-row');
            const tCircle = makeBubble(showKey && correctAnswer.includes(k), detectionUnknown, detected[k] === true, effective[k] === true);
            const fCircle = makeBubble(showKey && !correctAnswer.includes(k), detectionUnknown, detected[k] === false, effective[k] === false);
            tCircle.onclick = () => {
                setTrueFalseStatement(currentItem, k, true, numOptions);
                renderBubbles(optContainer, qType, currentItem, pts, numOptions);
            };
            fCircle.onclick = () => {
                setTrueFalseStatement(currentItem, k, false, numOptions);
                renderBubbles(optContainer, qType, currentItem, pts, numOptions);
            };
            row.appendChild(tCircle);
            row.appendChild(fCircle);
            row.appendChild(document.createTextNode(`Master Statement ${perm[k] + 1}`));
            bubbleMain.appendChild(row);
        }
    }
    optContainer.insertBefore(bubbleContainer, scoreEl);
    if (scoreEl) {
        scoreEl.replaceWith(buildCurrentScoreRow({
            points,
            scoreValue: resolvedScore === null ? null : (Number.isInteger(resolvedScore) ? String(resolvedScore) : resolvedScore.toFixed(2)),
        }));
    } else {
        optContainer.appendChild(buildCurrentScoreRow({
            points,
            scoreValue: resolvedScore === null ? null : (Number.isInteger(resolvedScore) ? String(resolvedScore) : resolvedScore.toFixed(2)),
        }));
    }
}

function scoresEqual(a, b) {
    if (a == null || b == null) return false;
    return Number(a) === Number(b);
}

// Deduction sums such as 10 - 0.1 - 0.2 must not leak float noise into the score box.
function roundScore(value) {
    return Math.round(value * 1e6) / 1e6;
}

// Templates accumulate rather than replace: keep the existing note and start the new one two
// lines below it, topping up whatever newlines are already there.
function appendFeedbackTemplate(existing, template) {
    const current = String(existing || "");
    if (current === "") return template;
    const gap = current.endsWith("\n\n") ? "" : (current.endsWith("\n") ? "\n" : "\n\n");
    return current + gap + template;
}

// Server `typst eval` results keyed by text; graders revisit the same boxes and reuse templates.
const typstMarkupCheckCache = new Map();

// Resolves to null when `text` evaluates (or the check itself failed), else {message, line, column}.
function checkTypstMarkup(text) {
    if (!String(text).trim()) return Promise.resolve(null);
    if (!typstMarkupCheckCache.has(text)) {
        const pending = fetch('/api/check_typst_markup', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text }),
        })
            .then((res) => res.json())
            .then((data) => {
                if (data.status !== 'success') throw new Error(data.message || 'check failed');
                return data.error || null;
            })
            .catch(() => {
                typstMarkupCheckCache.delete(text);
                return null;
            });
        typstMarkupCheckCache.set(text, pending);
    }
    return typstMarkupCheckCache.get(text);
}

function formatTypstMarkupError(err) {
    const where = err.line ? ` (line ${err.line}, column ${err.column})` : '';
    return `Typst error${where}: ${err.message}`;
}

// Flags `field` and shows the Typst error under it once typing pauses or the field loses focus.
// `transform` maps the field text to what will actually be rendered. Returns a function that
// re-checks now and resolves to the error (or null).
function attachTypstMarkupCheck(field, { transform = (t) => t } = {}) {
    const box = field.closest('.typst-highlight-wrap') || field;
    const msg = document.createElement('div');
    msg.className = 'typst-check-error hidden';
    box.insertAdjacentElement('afterend', msg);
    let timer = null;
    const run = async () => {
        clearTimeout(timer);
        const text = transform(field.value || '');
        const err = await checkTypstMarkup(text);
        if (transform(field.value || '') !== text) return err;
        box.classList.toggle('typst-check-invalid', !!err);
        msg.textContent = err ? formatTypstMarkupError(err) : '';
        msg.classList.toggle('hidden', !err);
        return err;
    };
    field.addEventListener('input', () => {
        clearTimeout(timer);
        timer = setTimeout(run, 600);
    });
    field.addEventListener('blur', run);
    run();
    return run;
}

// Resolves to the typed template text, or null if the grader backed out. Passing `initialText`
// opens the modal to edit an existing template.
function openFeedbackTemplateModal(initialText = null) {
    return new Promise((resolve) => {
        const modal = document.getElementById('feedback-template-modal');
        const textarea = document.getElementById('feedback-template-text');
        const saveBtn = document.getElementById('feedback-template-save');
        const cancelBtn = document.getElementById('feedback-template-cancel');
        const closeBtn = document.getElementById('feedback-template-close');
        const title = document.getElementById('feedback-template-title');
        if (!modal || !textarea || !saveBtn || !cancelBtn || !closeBtn) {
            resolve(null);
            return;
        }
        const isEdit = initialText !== null;
        if (title) title.textContent = isEdit ? 'Edit Feedback Template' : 'New Feedback Template';
        saveBtn.textContent = isEdit ? 'Save Changes' : 'Save Template';
        textarea.value = isEdit ? initialText : '';
        if (typeof wrapTypstMarkupField === 'function') wrapTypstMarkupField(textarea);
        if (!textarea._typstCheck) {
            textarea._typstCheck = attachTypstMarkupCheck(textarea, {
                transform: (t) => t.split('{{name}}').join('Name'),
            });
        }
        const check = textarea._typstCheck;
        check();
        modal.classList.remove('hidden');
        textarea.focus();
        const finish = (value) => {
            modal.classList.add('hidden');
            saveBtn.onclick = null;
            cancelBtn.onclick = null;
            closeBtn.onclick = null;
            modal.onkeydown = null;
            resolve(value);
        };
        saveBtn.onclick = async () => {
            if (await check()) {
                textarea.focus();
                return;
            }
            finish(textarea.value);
        };
        cancelBtn.onclick = () => finish(null);
        closeBtn.onclick = () => finish(null);
        modal.onkeydown = (e) => {
            if (e.key === 'Escape') finish(null);
        };
    });
}

// Normalize a master-json rubric row into chip options for the grading UI.
// Supports legacy `{points, desc}` and newer `{desc, max, "0": "...", "<max>": "..."}` forms.
function parseRubricRow(entry, idx) {
    const desc = entry.desc || "";
    if (entry.max !== undefined) {
        const maxPoints = Number(entry.max);
        const options = Object.keys(entry)
            .filter(k => k !== "desc" && k !== "max")
            .map(k => ({ value: Number(k), label: String(entry[k]) }))
            .filter(o => Number.isFinite(o.value))
            .sort((a, b) => a.value - b.value);
        return { idx, desc, options, maxPoints, hasChipLabels: true };
    }
    const ptsArr = Array.isArray(entry.points) ? entry.points : [entry.points];
    const values = [0, ...ptsArr.map(Number).filter(v => v !== 0)];
    const unique = [...new Set(values)].sort((a, b) => a - b);
    const maxPoints = unique.length ? Math.max(...unique) : 0;
    return {
        idx,
        desc,
        options: unique.map(value => ({ value, label: null })),
        maxPoints,
        hasChipLabels: false,
    };
}

function buildCurrentScoreRow({ points, scoreValue = null, scoreInput = null, invalid = false, assignAllFullPoints = false }) {
    const wrap = document.createElement('div');
    wrap.classList.add('score-container');
    const label = document.createElement('span');
    label.classList.add('score-label');
    label.textContent = 'Score:';
    wrap.appendChild(label);
    if (scoreInput) {
        scoreInput.classList.add('score-input');
        scoreInput.classList.toggle('score-input-invalid', invalid);
        wrap.appendChild(scoreInput);
    } else {
        const value = document.createElement('span');
        value.classList.add('score-value');
        value.textContent = scoreValue == null ? '--' : String(scoreValue);
        wrap.appendChild(value);
    }
    const ptsInfo = document.createElement('span');
    ptsInfo.classList.add('score-points');
    ptsInfo.textContent = ` / ${points} points`;
    wrap.appendChild(ptsInfo);
    if (assignAllFullPoints) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.classList.add('score-full-points-btn');
        btn.textContent = 'Assign all students full points';
        btn.onclick = () => {
            const qid = questionIds[currentQIndex];
            const { assns } = questionsMap[qid] || {};
            const full = Number(points);
            if (!assns || !Number.isFinite(full)) return;
            Object.values(assns).forEach((item) => {
                item.points = full;
                item.is_graded = true;
                item.max_points = full;
            });
            if (scoreInput) {
                scoreInput.value = String(full);
                scoreInput.dispatchEvent(new Event('input', { bubbles: true }));
            }
            updateGradeDropdowns();
        };
        wrap.appendChild(btn);
    }
    if (invalid) {
        const msg = document.createElement('span');
        msg.classList.add('score-invalid-msg');
        msg.textContent = 'Score appears invalid';
        wrap.appendChild(msg);
    }
    return wrap;
}

function isScoreAboveMax(score, points) {
    return Number.isFinite(score) && score > points;
}

// Format a correct answer (string or list) for display in the grading panel.
function formatCorrectAnswerDisplay(answer) {
    if (answer == null) return null;
    if (Array.isArray(answer)) {
        if (answer.length === 0) return null;
        return answer.map((a, i) => `${i + 1}. ${a}`).join('\n');
    }
    const text = String(answer);
    return text.length ? text : null;
}

// Rendered fill_blank / essay answers: {svgs: [svg text], answers: {assnId: {qId: index into svgs}}}.
let answerSvgs = null;
let answerSvgsError = null;
let answerSvgsPromise = null;
let answerSvgsLoadSeq = 0;
let answerSvgUrls = [];

function loadAnswerSvgs() {
    const seq = ++answerSvgsLoadSeq;
    answerSvgUrls.forEach((url) => url && URL.revokeObjectURL(url));
    answerSvgUrls = [];
    answerSvgs = null;
    answerSvgsError = null;
    answerSvgsPromise = fetch('/api/answer_svgs')
        .then((res) => res.json())
        .then((data) => {
            if (seq !== answerSvgsLoadSeq) return;
            if (data.status === 'error') throw new Error(data.message);
            answerSvgs = data;
        })
        .catch((e) => {
            if (seq === answerSvgsLoadSeq) answerSvgsError = e.message || String(e);
        });
}

function answerSvgUrl(assnId, qId) {
    const idx = answerSvgs?.answers?.[assnId]?.[qId];
    if (idx === undefined) return null;
    if (!answerSvgUrls[idx]) {
        answerSvgUrls[idx] = URL.createObjectURL(new Blob([answerSvgs.svgs[idx]], { type: 'image/svg+xml' }));
    }
    return answerSvgUrls[idx];
}

// Typst SVGs reuse glyph ids, so each goes in its own <img> rather than inline in the page.
function renderTypedCorrectAnswer(assnId, qId, currentItem) {
    const source = formatCorrectAnswerDisplay(currentItem.correct_answer);
    if (source === null) return null;
    const block = document.createElement('div');
    block.classList.add('correct-answer-block');
    const label = document.createElement('b');
    label.textContent = 'Correct Answer:';
    block.appendChild(label);

    const url = answerSvgUrl(assnId, qId);
    if (url) {
        const img = document.createElement('img');
        img.classList.add('correct-answer-svg');
        img.src = url;
        img.alt = source;
        block.appendChild(img);
        return block;
    }

    const isLoading = !answerSvgs && !answerSvgsError;
    const note = document.createElement('div');
    note.classList.add('correct-answer-note');
    note.textContent = isLoading
        ? 'Rendering correct answers…'
        : `Could not render this answer, so its Typst source is shown.${answerSvgsError ? `\n${answerSvgsError}` : ''}`;
    block.appendChild(note);
    if (!isLoading) {
        const text = document.createElement('pre');
        text.classList.add('correct-answer-text');
        text.textContent = source;
        block.appendChild(text);
    }
    if (isLoading && answerSvgsPromise) {
        answerSvgsPromise.then(() => {
            if (block.isConnected) block.replaceWith(renderTypedCorrectAnswer(assnId, qId, currentItem));
        });
    }
    return block;
}

// The divider between the grading panel and the feedback panel below it (app-panes.js).
initStackDivider({
    divider: document.getElementById('grade-feedback-divider'),
    panel: document.getElementById('grade-feedback-panel'),
    above: document.getElementById('grade-right-top'),
    key: 'grade.feedback',
});

async function renderGradeStep() {
    updateGradeDropdowns();
    const { masterQ, assns } = questionsMap[questionIds[currentQIndex]];
    const currentAssnIdForQ = Object.keys(assns)[currentAssnIndexForQ]
    let currentItem = assns[currentAssnIdForQ];
    const qType = masterQ.type;
    const pts = masterQ?.points ?? null;
    // Keep question max_points aligned with the master (needed for feedback export).
    if (pts != null) currentItem.max_points = Number(pts);
    else delete currentItem.max_points;

    const infoEl = document.getElementById('question-info');
    infoEl.innerHTML = '';
    const isParticipation = (qType === 'multiple_choice' || qType === 'true_false')
        && (currentItem.correct_answer == null)
        && (masterQ.correct_answer == null);
    if (isParticipation) {
        const note = document.createElement('div');
        note.classList.add('participation-note');
        note.textContent = 'Participation question: any answer receives full credit; unanswered scores 0.';
        infoEl.appendChild(note);
    }
    setAssnScan(currentAssnIdForQ, currentItem.page, currentItem.q_height, false, currentItem.layout_q_frac).catch(err => {
        console.error(err);
        showMessageModal({
            title: 'Error',
            message: `Could not load annotated scan for assn ${currentAssnIdForQ}: ${err.message || err}`,
        });
    });
    
    const optContainer = document.getElementById('grading-options');
    optContainer.innerHTML = '';
    if (qType === 'fill_blank' || qType === 'essay') {
        const answerBlock = renderTypedCorrectAnswer(currentAssnIdForQ, questionIds[currentQIndex], currentItem);
        if (answerBlock) ensureScoreStatsRow(optContainer).querySelector('.grade-stats-main').appendChild(answerBlock);
    }

    // Set by the score-by-input branch below; the feedback box calls it so `(-N)` markers can drive
    // the score. Staying null means this question type has no such field and ignores the markers.
    let applyFeedbackDeductions = null;

    if (qType === 'multiple_choice' || qType === 'true_false') {
        if (pts != null) currentItem.max_points = Number(pts);
        renderBubbles(optContainer, qType, currentItem, pts, masterQ.options.length);
    } else {
        if (masterQ.rubric) {
            const rubricRows = masterQ.rubric.map((entry, idx) => parseRubricRow(entry, idx));
            const rubricChipGap = 6;

            if (!("rubric" in currentItem)) {
                currentItem.rubric = rubricRows.map((row) => ({
                    desc: row.desc,
                    points: null,
                    max_points: row.maxPoints
                }));
            } else {
                // Refresh max_points/desc from master in case the rubric definition changed.
                rubricRows.forEach((row, i) => {
                    if (!currentItem.rubric[i]) return;
                    currentItem.rubric[i].max_points = row.maxPoints;
                    currentItem.rubric[i].desc = row.desc;
                });
            }

            const scoreSlot = document.createElement('div');

            const recomputeRubric = () => {
                if (currentItem.rubric.some(r => r?.points === null)) {
                    delete currentItem.is_graded;
                    delete currentItem.points;
                    scoreSlot.replaceChildren(buildCurrentScoreRow({ points: pts, scoreValue: null }));
                    updateGradeDropdowns();
                    refreshScoreHistogram(optContainer, questionIds[currentQIndex], pts);
                    return;
                }
                const total = currentItem.rubric.reduce((acc, r) => acc + (Number(r?.points) || 0), 0);
                currentItem.points = total;
                currentItem.is_graded = true;
                scoreSlot.replaceChildren(buildCurrentScoreRow({
                    points: pts,
                    scoreValue: Number.isInteger(total) ? String(total) : total.toFixed(2),
                }));
                updateGradeDropdowns();
                refreshScoreHistogram(optContainer, questionIds[currentQIndex], pts);
            };

            const rubricList = document.createElement('div');
            rubricList.classList.add('rubric-list');

            rubricRows.forEach((row, i) => {
                const desc = document.createElement('div');
                desc.classList.add('rubric-desc');
                desc.textContent = row.desc;

                const optionsWrap = document.createElement('div');
                optionsWrap.classList.add('rubric-options');
                optionsWrap.style.gap = `${rubricChipGap}px`;

                row.options.forEach(opt => {
                    const chip = document.createElement('div');
                    chip.classList.add('rubric-chip');
                    if (row.hasChipLabels) {
                        const scoreEl = document.createElement('div');
                        scoreEl.classList.add('rubric-chip-score');
                        scoreEl.textContent = String(opt.value);
                        const labelEl = document.createElement('div');
                        labelEl.classList.add('rubric-chip-label');
                        labelEl.textContent = opt.label;
                        chip.appendChild(scoreEl);
                        chip.appendChild(labelEl);
                    } else {
                        chip.textContent = String(opt.value);
                    }
                    if (scoresEqual(currentItem.rubric[i]?.points, opt.value)) {
                        chip.classList.add('selected');
                    }
                    chip.onclick = () => {
                        const isSelected = scoresEqual(currentItem.rubric[i].points, opt.value);
                        Array.from(optionsWrap.children).forEach(el => el.classList.remove('selected'));
                        if (isSelected) {
                            currentItem.rubric[i].points = null;
                        } else {
                            currentItem.rubric[i].points = opt.value;
                            chip.classList.add('selected');
                        }
                        recomputeRubric();
                    };
                    optionsWrap.appendChild(chip);
                });

                rubricList.appendChild(desc);
                rubricList.appendChild(optionsWrap);
            });

            optContainer.appendChild(rubricList);
            optContainer.appendChild(scoreSlot);
            recomputeRubric();
        } else {
            if (masterQ.points === undefined) {
                currentItem.points = currentItem.points !== undefined ? currentItem.points : 0;
                currentItem.is_graded = true;
                const label = document.createElement('div');
                label.textContent = "No points assigned for this question.";
                updateGradeDropdowns();
                optContainer.appendChild(label);
            } else {
                const scoreInput = document.createElement('input');
                scoreInput.type = 'number';
                scoreInput.id = 'score-input';
                scoreInput.min = '0';
                scoreInput.placeholder = '0';
                scoreInput.value = currentItem.points ?? "";
                if (pts != null) scoreInput.dataset.maxPoints = String(pts);
                // Block minus / negative entry; keep the field non-negative.
                scoreInput.addEventListener('keydown', (e) => {
                    if (e.key === '-' || e.key === 'Minus' || e.code === 'Minus' || e.code === 'NumpadSubtract') {
                        e.preventDefault();
                    }
                });
                scoreInput.addEventListener('beforeinput', (e) => {
                    if (e.data && e.data.includes('-')) e.preventDefault();
                });
                const invalidMsg = document.createElement('span');
                invalidMsg.classList.add('score-invalid-msg');
                invalidMsg.textContent = 'Score appears invalid';

                // `(-N)` markers in the feedback deduct from the maximum. While any are present they
                // own the score and the field goes read-only, so the feedback text stays the single
                // source of truth for the grade.
                let deductionsDriveScore = parseFeedbackDeductions(currentItem.feedback || "").length > 0;

                const showScoreValidity = (value) => {
                    const invalid = Number.isFinite(value) && (value < 0 || isScoreAboveMax(value, pts));
                    scoreInput.classList.toggle('score-input-invalid', invalid);
                    invalidMsg.classList.toggle('hidden', !invalid);
                };

                const syncManualScore = () => {
                    if (deductionsDriveScore) return;
                    // Strip any minus that slipped through (paste, spinner, etc.).
                    if (scoreInput.value.includes('-')) {
                        scoreInput.value = scoreInput.value.replace(/-/g, '');
                    }
                    const raw = scoreInput.value;
                    const v = raw === "" ? undefined : parseFloat(raw);
                    if (v === undefined || Number.isNaN(v)) {
                        delete currentItem.points;
                        delete currentItem.is_graded;
                        showScoreValidity(undefined);
                    } else {
                        currentItem.points = v;
                        currentItem.is_graded = true;
                        showScoreValidity(v);
                    }
                    updateGradeDropdowns();
                    refreshScoreHistogram(optContainer, questionIds[currentQIndex], pts);
                };

                applyFeedbackDeductions = (text) => {
                    const deductions = parseFeedbackDeductions(text);
                    const wasDriven = deductionsDriveScore;
                    deductionsDriveScore = deductions.length > 0;
                    scoreInput.readOnly = deductionsDriveScore;
                    if (deductionsDriveScore) {
                        const total = roundScore(
                            Number(pts) + deductions.reduce((acc, d) => acc + d, 0)
                        );
                        currentItem.points = total;
                        currentItem.is_graded = true;
                        scoreInput.value = String(total);
                        showScoreValidity(total);
                    } else if (wasDriven) {
                        // Last marker removed: hand the field back, ungraded.
                        delete currentItem.points;
                        delete currentItem.is_graded;
                        scoreInput.value = "";
                        showScoreValidity(undefined);
                    } else {
                        return; // never had markers; leave a hand-typed score alone
                    }
                    updateGradeDropdowns();
                    refreshScoreHistogram(optContainer, questionIds[currentQIndex], pts);
                };

                scoreInput.oninput = syncManualScore;
                const scoreRow = buildCurrentScoreRow({
                    points: pts,
                    scoreInput,
                    invalid: false,
                    assignAllFullPoints: qType === 'essay' || qType === 'fill_blank',
                });
                scoreRow.appendChild(invalidMsg);
                optContainer.appendChild(scoreRow);
                if (deductionsDriveScore) applyFeedbackDeductions(currentItem.feedback || "");
                else syncManualScore();
            }
        }
        if (pts != null && Number(pts) > 0) {
            refreshScoreHistogram(optContainer, questionIds[currentQIndex], pts);
        }
    }

    // Feedback lives in its own panel below the grading options (every question type has it).
    const qId = questionIds[currentQIndex];
    const feedbackWrap = document.createElement('div');
    feedbackWrap.classList.add("feedback-container")
    const feedbackLabel = document.createElement('div');
    feedbackLabel.textContent = "Feedback";
    feedbackLabel.classList.add("feedback-label");
    const feedbackInput = document.createElement('textarea');
    feedbackInput.id = `feedback-input-${currentQIndex}-${currentAssnIndexForQ}`;
    feedbackInput.classList.add("feedback-input");
    // Highlight `(-N)` markers only where they actually drive a score.
    if (applyFeedbackDeductions) feedbackInput.dataset.feedbackDeductions = "1";
    feedbackInput.value = currentItem.feedback || "";
    const adjustFeedbackHeight = () => {
        feedbackInput.style.height = 'auto';
        feedbackInput.style.height = `${feedbackInput.scrollHeight}px`;
    };
    feedbackInput.oninput = (e) => {
        currentItem.feedback = e.target.value;
        scheduleAutosave();
        if (applyFeedbackDeductions) applyFeedbackDeductions(e.target.value);
        adjustFeedbackHeight();
    };
    feedbackWrap.appendChild(feedbackLabel);
    feedbackWrap.appendChild(feedbackInput);
    if (typeof enhanceTypstMarkupFields === 'function') enhanceTypstMarkupFields(feedbackWrap);
    attachTypstMarkupCheck(feedbackInput);

    const saveTemplateBtn = document.createElement('button');
    saveTemplateBtn.type = 'button';
    saveTemplateBtn.classList.add('feedback-template-save');
    saveTemplateBtn.textContent = '+ new feedback template';
    saveTemplateBtn.onclick = async () => {
        const typed = await openFeedbackTemplateModal();
        if (typed === null) return;
        const text = typed.trim();
        if (text === "") return;
        const current = questionTemplates(qId);
        if (flattenTemplates(current).includes(text)) return;
        if (templateGroupingOn(qId)) {
            // New templates join the last group, or start one when there are none.
            const groups = templatesAreGrouped(current) ? current : [];
            if (groups.length) groups[groups.length - 1].push(text);
            else groups.push([text]);
            setQuestionTemplates(qId, groups);
        } else {
            setQuestionTemplates(qId, [...current, text]);
        }
        scheduleAutosave();
        renderFeedbackTemplateList(templateList, qId, feedbackInput, currentItem);
    };

    // The data's shape (flat list or list of groups) records whether grouping is on.
    const groupToggle = document.createElement('label');
    groupToggle.classList.add('feedback-template-group-toggle');
    const groupCheckbox = document.createElement('input');
    groupCheckbox.type = 'checkbox';
    groupCheckbox.checked = templateGroupingOn(qId);
    groupCheckbox.onchange = () => {
        setTemplateGrouping(qId, groupCheckbox.checked);
        renderFeedbackTemplateList(templateList, qId, feedbackInput, currentItem);
    };
    groupToggle.append(groupCheckbox, ' Group templates');

    const templateActions = document.createElement('div');
    templateActions.classList.add('feedback-template-actions');
    templateActions.append(saveTemplateBtn, groupToggle);

    const templateList = document.createElement('div');
    templateList.classList.add('feedback-template-list');
    renderFeedbackTemplateList(templateList, qId, feedbackInput, currentItem);

    feedbackWrap.appendChild(templateActions);
    feedbackWrap.appendChild(templateList);
    document.getElementById('grade-feedback-panel').replaceChildren(feedbackWrap);
    adjustFeedbackHeight();

    // Empty manual score → focus it; otherwise stay in nav mode (sentinel).
    requestAnimationFrame(() => {
        const scoreInput = optContainer.querySelector('input.score-input');
        if (scoreInput && String(scoreInput.value).trim() === '') {
            scoreInput.focus({ preventScroll: true });
        } else {
            focusNavSentinel('grade-focus-sentinel');
        }
    });
}

function ensureFeedbackTemplates() {
    if (!gradingData["feedback-templates"] || typeof gradingData["feedback-templates"] !== "object" || Array.isArray(gradingData["feedback-templates"])) {
        gradingData["feedback-templates"] = {};
    }
    return gradingData["feedback-templates"];
}

// A question's templates are either a flat list of strings (grouping off) or a list of groups,
// each a list of strings (grouping on). Groups are only visual: they never change how a template
// applies.
function templatesAreGrouped(value) {
    return Array.isArray(value) && value.length > 0 && Array.isArray(value[0]);
}

const isTemplateText = (t) => typeof t === 'string' && t.trim() !== '';

// Drops empty strings and empty groups, keeping the shape. Stray items of the other shape are
// folded in: a string in a grouped list becomes a group of one, a group in a flat list is flattened.
function normalizeTemplates(value) {
    if (!Array.isArray(value)) return [];
    if (templatesAreGrouped(value)) {
        return value
            .map((g) => (Array.isArray(g) ? g : [g]).filter(isTemplateText))
            .filter((g) => g.length > 0);
    }
    return value.flat().filter(isTemplateText);
}

function flattenTemplates(value) {
    return normalizeTemplates(value).flat();
}

// Grouping turned on for a question that has no templates yet. The empty list cannot record it,
// so it lasts only for this session (until the first template is added).
const templateGroupingPending = new Set();

function questionTemplates(qId) {
    return normalizeTemplates(ensureFeedbackTemplates()[qId]);
}

function setQuestionTemplates(qId, value) {
    const templates = ensureFeedbackTemplates();
    const normalized = normalizeTemplates(value);
    if (normalized.length) {
        templates[qId] = normalized;
        if (templatesAreGrouped(normalized)) templateGroupingPending.delete(qId);
    } else {
        // Keep the checkbox on for this session when the last grouped template goes.
        if (templatesAreGrouped(templates[qId])) templateGroupingPending.add(qId);
        delete templates[qId];
    }
}

function templateGroupingOn(qId) {
    return templatesAreGrouped(questionTemplates(qId)) || templateGroupingPending.has(qId);
}

// On: one group holding every template. Off: the groups flattened in order (they are gone after).
function setTemplateGrouping(qId, on) {
    const flat = flattenTemplates(ensureFeedbackTemplates()[qId]);
    templateGroupingPending.delete(qId);
    if (on && flat.length === 0) templateGroupingPending.add(qId);
    setQuestionTemplates(qId, on && flat.length ? [flat] : flat);
    scheduleAutosave();
}

function pickFeedbackTemplatesSource() {
    pickFile('grade-import-templates', ['.assn']);
    setFilePickerTitle('Import Feedback Templates From .assn');
}

// Merge another .assn's templates into this one: each question keeps its own templates first,
// then gains any from the other file it doesn't already have. Nothing is removed.
async function importFeedbackTemplatesFromPath(path) {
    let data = {};
    try {
        const res = await fetch('/api/read_feedback_templates', {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({ assn_file: path }),
        });
        data = await res.json();
    } catch (e) {
        data = { status: 'error', message: e.message || String(e) };
    }
    if (data.status !== 'success') {
        showMessageModal({ title: 'Templates Not Imported', message: data.message || 'Could not read that .assn file.' });
        return;
    }
    const incoming = data.templates || {};
    if (!data.same_master) {
        const ok = await showConfirmModal({
            title: 'Different Assignment?',
            message: 'That .assn was made from a different master.json than this one, so its question '
                + 'numbers may not match. Import its templates anyway?',
            confirmLabel: 'Import Anyway',
            cancelLabel: 'Cancel',
        });
        if (!ok) return;
    }
    let added = 0;
    const touched = new Set();
    for (const [qId, list] of Object.entries(incoming)) {
        // The source may be either shape; new templates take this question's current shape.
        const current = questionTemplates(qId);
        const have = new Set(flattenTemplates(current));
        const fresh = [];
        for (const text of flattenTemplates(list)) {
            if (have.has(text)) continue;
            have.add(text);
            fresh.push(text);
        }
        if (!fresh.length) continue;
        if (templateGroupingOn(qId)) {
            setQuestionTemplates(qId, [...(templatesAreGrouped(current) ? current : []), fresh]);
        } else {
            setQuestionTemplates(qId, [...current, ...fresh]);
        }
        added += fresh.length;
        touched.add(qId);
    }
    if (added) scheduleAutosave();
    if (!gradeStep2.classList.contains('hidden') && questionIds.length) renderGradeStep();
    showMessageModal({
        title: 'Templates Imported',
        message: added
            ? `Added ${added} template(s) across ${touched.size} question(s). They are saved automatically.`
            : 'No new templates: this .assn already has every template from that file.',
    });
}

function clearTemplateDropMarkers(listEl) {
    const marks = ['drop-before', 'drop-after', 'drop-new-group-before', 'drop-new-group-after'];
    listEl.querySelectorAll(marks.map((m) => '.' + m).join(', ')).forEach((el) => {
        el.classList.remove(...marks);
    });
}

// With grouping on, a pointer this close (px) to a group's top or bottom edge, or in the gap
// between groups, drops the template into a new group there.
const TEMPLATE_NEW_GROUP_EDGE = 4;

// Drop slot (0..items.length) for a pointer at `clientY`: slot i means "before items[i]", and
// items.length means "after the last item". Gaps and padding count too, since the slot depends only on
// which item midpoints lie above the pointer.
function templateDropSlot(items, clientY) {
    for (let i = 0; i < items.length; i++) {
        const rect = items[i].getBoundingClientRect();
        if (clientY < rect.top + rect.height / 2) return i;
    }
    return items.length;
}

// Dropping an item at its own slot or the one just after it leaves the order unchanged.
function isNoMoveDropSlot(slot, from) {
    return slot === from || slot === from + 1;
}

// Show the drop marker for `slot`; none for a no-move slot.
function showTemplateDropMarker(listEl, items, slot, from) {
    clearTemplateDropMarkers(listEl);
    if (isNoMoveDropSlot(slot, from) || items.length === 0) return;
    if (slot < items.length) items[slot].classList.add('drop-before');
    else items[items.length - 1].classList.add('drop-after');
}

function renderFeedbackTemplateList(listEl, qId, feedbackInput, currentItem) {
    listEl.innerHTML = '';
    // The list element is reused across renders, so its handlers are assigned, not added.
    listEl.ondragover = null;
    listEl.ondrop = null;
    listEl.ondragleave = null;
    const data = questionTemplates(qId);
    const grouped = templatesAreGrouped(data);
    listEl.classList.toggle('grouped', grouped);
    if (data.length === 0) return;
    // Work on groups throughout; a flat list is one group drawn without its bar.
    const groups = grouped ? data : [data];
    const save = (newGroups) => {
        setQuestionTemplates(qId, grouped ? newGroups : (newGroups[0] || []));
        scheduleAutosave();
        renderFeedbackTemplateList(listEl, qId, feedbackInput, currentItem);
    };
    // Fresh copy of the stored groups, so a stale render never edits the wrong template.
    const currentGroups = () => {
        const now = questionTemplates(qId);
        if (templatesAreGrouped(now) !== grouped) return null;
        return grouped ? now.map((g) => [...g]) : [[...now]];
    };
    const canReorder = groups.flat().length > 1;
    let dragFrom = null; // { g, i }
    const groupEls = [];
    const itemEls = groups.map(() => []);

    // Where a drop at `clientY` lands: { g, i } joins group g before item i; { g, newGroup: true }
    // makes a new group before group g (g === groups.length: after the last).
    const dropSlotAt = (clientY) => {
        if (!grouped) return { g: 0, i: templateDropSlot(itemEls[0], clientY) };
        for (let g = 0; g < groupEls.length; g++) {
            const rect = groupEls[g].getBoundingClientRect();
            if (clientY < rect.top + TEMPLATE_NEW_GROUP_EDGE) return { g, newGroup: true };
            if (clientY <= rect.bottom - TEMPLATE_NEW_GROUP_EDGE) {
                return { g, i: templateDropSlot(itemEls[g], clientY) };
            }
        }
        return { g: groups.length, newGroup: true };
    };
    const isNoMove = (slot, from) => {
        if (!slot.newGroup) return slot.g === from.g && isNoMoveDropSlot(slot.i, from.i);
        // A template alone in its group, dropped as a new group right where it is.
        return groups[from.g].length === 1 && (slot.g === from.g || slot.g === from.g + 1);
    };
    const showMarker = (slot, from) => {
        clearTemplateDropMarkers(listEl);
        if (isNoMove(slot, from)) return;
        if (!slot.newGroup) {
            // -2: no slot is a no-move for an item coming from another group.
            showTemplateDropMarker(grouped ? groupEls[slot.g] : listEl, itemEls[slot.g], slot.i,
                slot.g === from.g ? from.i : -2);
        } else if (slot.g < groupEls.length) {
            groupEls[slot.g].classList.add('drop-new-group-before');
        } else {
            groupEls[groupEls.length - 1].classList.add('drop-new-group-after');
        }
    };
    if (canReorder) {
        listEl.ondragover = (e) => {
            if (dragFrom === null) return;
            e.preventDefault();
            const slot = dropSlotAt(e.clientY);
            e.dataTransfer.dropEffect = isNoMove(slot, dragFrom) ? 'none' : 'move';
            showMarker(slot, dragFrom);
        };
        listEl.ondragleave = (e) => {
            if (e.relatedTarget && listEl.contains(e.relatedTarget)) return;
            clearTemplateDropMarkers(listEl);
        };
        listEl.ondrop = (e) => {
            if (dragFrom === null) return;
            e.preventDefault();
            const from = dragFrom;
            dragFrom = null;
            const slot = dropSlotAt(e.clientY);
            clearTemplateDropMarkers(listEl);
            if (isNoMove(slot, from)) return;
            const next = currentGroups();
            if (!next || next[from.g]?.[from.i] !== groups[from.g][from.i]) return;
            const [moved] = next[from.g].splice(from.i, 1);
            if (slot.newGroup) {
                next.splice(slot.g, 0, [moved]);
            } else {
                let to = slot.i;
                if (slot.g === from.g && from.i < to) to--;
                next[slot.g].splice(to, 0, moved);
            }
            // Saving drops any group the move left empty.
            save(next);
        };
    }
    groups.forEach((group, g) => {
        let groupEl = listEl;
        if (grouped) {
            groupEl = document.createElement('div');
            groupEl.classList.add('feedback-template-group');
            listEl.appendChild(groupEl);
            groupEls.push(groupEl);
        }
        group.forEach((text, index) => {
            const item = document.createElement('div');
            item.classList.add('feedback-template-item');

            const body = document.createElement('div');
            body.classList.add('feedback-template-text');
            body.textContent = text;

            // Templates are copied into the feedback when applied, so editing one leaves past uses alone.
            const editBtn = document.createElement('button');
            editBtn.type = 'button';
            editBtn.classList.add('feedback-template-edit');
            editBtn.setAttribute('aria-label', 'Edit template');
            editBtn.textContent = '✎';
            editBtn.onclick = async (e) => {
                e.stopPropagation();
                const typed = await openFeedbackTemplateModal(text);
                if (typed === null) return;
                const edited = typed.trim();
                const next = currentGroups();
                if (edited === "" || !next || next[g]?.[index] !== text) return;
                // Editing into a template that already exists (in any group) merges the two.
                if (next.some((gr, gi) => gr.some((t, ti) => (gi !== g || ti !== index) && t === edited))) {
                    next[g].splice(index, 1);
                } else {
                    next[g][index] = edited;
                }
                save(next);
            };

            const removeBtn = document.createElement('button');
            removeBtn.type = 'button';
            removeBtn.classList.add('feedback-template-remove');
            removeBtn.setAttribute('aria-label', 'Delete template');
            removeBtn.textContent = '×';
            removeBtn.onclick = (e) => {
                e.stopPropagation();
                const next = currentGroups();
                if (!next || next[g]?.[index] !== text) return;
                next[g].splice(index, 1);
                save(next);
            };

            if (canReorder) {
                item.draggable = true;
                item.addEventListener('dragstart', (e) => {
                    dragFrom = { g, i: index };
                    item.classList.add('dragging');
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', text);
                });
                item.addEventListener('dragend', () => {
                    dragFrom = null;
                    item.classList.remove('dragging');
                    clearTemplateDropMarkers(listEl);
                });
            }

            item.onclick = () => {
                const applied = appendFeedbackTemplate(
                    feedbackInput.value,
                    applyFeedbackTemplateName(text),
                );
                feedbackInput.value = applied;
                currentItem.feedback = applied;
                // Drives the height, deduction, and syntax-highlight listeners in one go.
                feedbackInput.dispatchEvent(new Event('input', { bubbles: true }));
            };
            item.appendChild(editBtn);
            item.appendChild(body);
            item.appendChild(removeBtn);
            groupEl.appendChild(item);
            itemEls[g].push(item);
        });
    });
}

let exportModalState = {
    detailedCsvPath: null,
    scoresCsvPath: null,
    feedbackDir: null,
    nameTrainingDir: null,
    nameTrainingSummary: null,
    driveCanUpload: false,
    driveNeedsAuthorization: false,
    driveMissing: [],
};

function closeExportModal() {
    document.getElementById('export-modal').classList.add('hidden');
}

function openExportModal() {
    document.getElementById('export-modal').classList.remove('hidden');
}

function setExportModalContent({ title, bodyHtml, actionsHtml = "", showClose = true }) {
    document.getElementById('export-modal-title').textContent = title;
    document.getElementById('export-modal-body').innerHTML = bodyHtml;
    document.getElementById('export-modal-actions').innerHTML = actionsHtml;
    const closeBtn = document.getElementById('export-modal-close');
    closeBtn.classList.toggle('hidden', !showClose);
    closeBtn.onclick = closeExportModal;
    openExportModal();
}

function showGradeItem(questionId, assnId) {
    const qId = String(questionId ?? "");
    const qIdx = questionIds.indexOf(qId);
    if (qIdx < 0) return;
    currentQIndex = qIdx;
    const assnKeys = Object.keys(questionsMap[qId]?.assns || {});
    const aIdx = assnKeys.indexOf(String(assnId ?? ""));
    currentAssnIndexForQ = aIdx >= 0 ? aIdx : 0;
    renderGradeStep();
}

function showUngradedErrorModal(info) {
    showGradeItem(info.questionId, info.assnId);
    setExportModalContent({
        title: "Cannot Finish & Export",
        bodyHtml: `
            <p>All questions must be graded before exporting.</p>
            <p>First ungraded question:</p>
            <ul>
                <li><strong>Question:</strong> ${info.questionId}</li>
                <li><strong>Assn ID:</strong> ${info.assnId}</li>
            </ul>
            <p>Grade that question, then run Finish &amp; Export again.</p>
        `,
        actionsHtml: "",
        showClose: true,
    });
}

// Saved feedback that would fail to render, as [{assn_id, question_id, message, line, column}].
// A failed check returns [] so export proceeds and reports any error itself.
async function findInvalidFeedback() {
    try {
        const res = await fetch('/api/check_feedback', { method: 'POST' });
        const data = await res.json();
        return res.ok && data.status === "success" && Array.isArray(data.invalid) ? data.invalid : [];
    } catch (e) {
        return [];
    }
}

function showInvalidFeedbackModal(invalid) {
    const shown = invalid.slice(0, 20);
    const rows = shown.map((e, i) => `
        <li class="invalid-feedback-item">
            <button type="button" data-invalid-idx="${i}">Go</button>
            <span><strong>Question ${escapeHtml(e.question_id)}</strong>, Assn ${escapeHtml(e.assn_id)}:
            ${escapeHtml(formatTypstMarkupError(e))}</span>
        </li>`).join("");
    const more = invalid.length > shown.length ? `<p>…and ${invalid.length - shown.length} more.</p>` : "";
    setExportModalContent({
        title: "Cannot Finish & Export",
        bodyHtml: `
            <p>${invalid.length === 1 ? "This feedback has" : `These ${invalid.length} feedbacks have`} invalid Typst and would fail to render:</p>
            <ul class="invalid-feedback-list">${rows}</ul>
            ${more}
            <p>Fix ${invalid.length === 1 ? "it" : "them"}, then run Finish &amp; Export again.</p>
        `,
        actionsHtml: "",
        showClose: true,
    });
    document.querySelectorAll('#export-modal-body [data-invalid-idx]').forEach((btn) => {
        btn.onclick = () => {
            const e = shown[Number(btn.dataset.invalidIdx)];
            closeExportModal();
            showGradeItem(e.question_id, e.assn_id);
        };
    });
}

function showExportResultModal() {
    const lines = [];
    if (exportModalState.detailedCsvPath) {
        lines.push(`Detailed scores CSV:\n${exportModalState.detailedCsvPath}`);
    }
    if (exportModalState.scoresCsvPath) {
        lines.push(`Scores CSV:\n${exportModalState.scoresCsvPath}`);
    }
    if (exportModalState.feedbackDir) {
        lines.push(`Scan feedback exported to:\n${exportModalState.feedbackDir}`);
    }
    if (exportModalState.nameTrainingDir) {
        const summary = exportModalState.nameTrainingSummary;
        lines.push(`Name training data${summary ? ` (${summary})` : ''} stored in:\n${exportModalState.nameTrainingDir}. Use Validate Data on the Name Recognition screen to check it.`);
    }
    const bodyParts = [
        `<div class="path-block">${lines.join("\n\n")}</div>`,
        `<p>Upload feedback PDFs to Google Drive?</p>`,
    ];
    const canUpload = !!exportModalState.driveCanUpload && !!exportModalState.feedbackDir;
    const missing = Array.isArray(exportModalState.driveMissing) ? exportModalState.driveMissing.slice() : [];
    if (!exportModalState.feedbackDir) {
        missing.push("No feedback PDF export directory is available.");
    }
    const notes = [];
    if (canUpload && exportModalState.driveNeedsAuthorization) {
        notes.push("A browser window will open so you can link Google Drive (one-time). The app saves the token afterward.");
    }
    const missingHtml = (!canUpload && missing.length)
        ? `<p class="export-drive-missing">${missing.map((m) => escapeHtml(m)).join("<br>")}</p>`
        : "";
    const notesHtml = (canUpload && notes.length)
        ? `<p class="export-drive-missing">${notes.map((m) => escapeHtml(m)).join("<br>")}</p>`
        : "";
    const actionsHtml = `
        <button type="button" id="export-drive-yes"${canUpload ? "" : " disabled"}>Yes</button>
        <button type="button" id="export-drive-no">No</button>
        ${missingHtml}
        ${notesHtml}
    `;
    setExportModalContent({
        title: "Export Complete",
        bodyHtml: bodyParts.join(""),
        actionsHtml,
        showClose: true,
    });
    document.getElementById('export-drive-no').onclick = closeExportModal;
    const yesBtn = document.getElementById('export-drive-yes');
    if (canUpload) {
        yesBtn.onclick = runDriveUpload;
    }
}

async function runDriveUpload() {
    if (!exportModalState.feedbackDir) {
        setExportModalContent({
            title: "Upload Failed",
            bodyHtml: `<p>No feedback export directory is available to upload.</p>`,
            actionsHtml: "",
            showClose: true,
        });
        return;
    }

    let authAbort = null;
    try {
        if (exportModalState.driveNeedsAuthorization) {
            authAbort = new AbortController();
            setExportModalContent({
                title: "Link Google Drive…",
                bodyHtml: `<p>A browser window should open. Sign in and click Allow, then return here.</p>
                    <p>If you close the browser or change your mind, click Cancel.</p>`,
                actionsHtml: `<button type="button" id="export-drive-auth-cancel">Cancel</button>`,
                showClose: false,
            });
            document.getElementById('export-drive-auth-cancel').onclick = () => {
                authAbort.abort();
            };
            let authRes;
            try {
                authRes = await fetch('/api/authorize_google_drive', {
                    method: 'POST',
                    signal: authAbort.signal,
                });
            } catch (e) {
                if (e && e.name === 'AbortError') {
                    showExportResultModal();
                    return;
                }
                throw e;
            }
            let authData = {};
            try { authData = await authRes.json(); } catch (e) { /* fall through */ }
            if (!authRes.ok || authData.status !== "success") {
                setExportModalContent({
                    title: "Authorization Failed",
                    bodyHtml: `<p>${authData.message || "Could not link Google Drive."}</p>`,
                    actionsHtml: `<button type="button" id="export-drive-auth-back">Back</button>`,
                    showClose: true,
                });
                document.getElementById('export-drive-auth-back').onclick = showExportResultModal;
                return;
            }
            exportModalState.driveNeedsAuthorization = false;
        }

        setExportModalContent({
            title: "Checking Google Drive…",
            bodyHtml: `<p>Looking for existing files with the same assignment name…</p>`,
            actionsHtml: "",
            showClose: false,
        });

        const previewRes = await fetch('/api/drive_upload_preview', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ feedback_dir: exportModalState.feedbackDir }),
        });
        let previewData = {};
        try { previewData = await previewRes.json(); } catch (e) { /* fall through */ }
        if (!previewRes.ok || previewData.status !== "success") {
            setExportModalContent({
                title: "Upload Failed",
                bodyHtml: `<p>${previewData.message || "Could not preview Google Drive upload."}</p>`,
                actionsHtml: `<button type="button" id="export-drive-auth-back">Back</button>`,
                showClose: true,
            });
            document.getElementById('export-drive-auth-back').onclick = showExportResultModal;
            return;
        }

        const preview = previewData.preview || {};
        const conflicts = Array.isArray(preview.conflicts) ? preview.conflicts : [];
        if (conflicts.length > 0) {
            const conflictLines = conflicts.slice(0, 12).map((c) =>
                `- ${c.file} → ${c.drive_filename || preview.target_filename || ""}`
            );
            if (conflicts.length > 12) {
                conflictLines.push(`…and ${conflicts.length - 12} more`);
            }
            setExportModalContent({
                title: "Existing Files Found",
                bodyHtml: `
                    <p><strong>${conflicts.length}</strong> student folder(s) already have
                    <code>${escapeHtml(preview.target_filename || "this assignment")}</code>.</p>
                    <div class="upload-summary">${conflictLines.map(escapeHtml).join("\n")}</div>
                    <p>How should duplicates be handled?</p>
                `,
                actionsHtml: `
                    <button type="button" id="export-drive-replace">Replace</button>
                    <button type="button" id="export-drive-skip">Skip existing</button>
                    <button type="button" id="export-drive-add-new">Keep both (add new)</button>
                    <button type="button" id="export-drive-dup-cancel">Cancel</button>
                `,
                showClose: true,
            });
            document.getElementById('export-drive-replace').onclick = () => startDriveUploadWithPolicy('replace');
            document.getElementById('export-drive-skip').onclick = () => startDriveUploadWithPolicy('skip');
            document.getElementById('export-drive-add-new').onclick = () => startDriveUploadWithPolicy('add_new');
            document.getElementById('export-drive-dup-cancel').onclick = showExportResultModal;
            return;
        }

        startDriveUploadWithPolicy('add_new');
    } catch (e) {
        if (e && e.name === 'AbortError') {
            showExportResultModal();
            return;
        }
        setExportModalContent({
            title: "Upload Failed",
            bodyHtml: `<p>Failed to upload feedback to Google Drive.</p>`,
            actionsHtml: "",
            showClose: true,
        });
    }
}

function startDriveUploadWithPolicy(duplicatePolicy) {
    setExportModalContent({
        title: "Uploading to Google Drive…",
        bodyHtml: `<pre class="upload-summary" id="export-drive-log" style="min-height: 12em;"></pre>`,
        actionsHtml: `<button type="button" id="export-drive-upload-cancel">Cancel</button>`,
        showClose: false,
    });
    const logEl = document.getElementById('export-drive-log');
    let summaryPayload = null;
    const ws = new WebSocket(`ws://${location.host}/api/ws_upload_drive`);
    const appendLog = (text) => {
        if (!logEl) return;
        logEl.textContent += text;
        logEl.scrollTop = logEl.scrollHeight;
    };
    document.getElementById('export-drive-upload-cancel').onclick = () => {
        try { ws.close(1000, "Cancelled"); } catch (e) { /* ignore */ }
        showExportResultModal();
    };
    ws.onopen = () => {
        ws.send(JSON.stringify({
            feedback_dir: exportModalState.feedbackDir,
            duplicate_policy: duplicatePolicy,
        }));
    };
    ws.onmessage = (event) => {
        const raw = String(event.data);
        let sawDone = false;
        for (const line of raw.split("\n")) {
            if (!line) continue;
            if (line.startsWith("SUMMARY:")) {
                try {
                    summaryPayload = JSON.parse(line.slice("SUMMARY:".length));
                } catch (e) {
                    appendLog(line + "\n");
                }
                continue;
            }
            if (line.trim() === "Done") {
                sawDone = true;
                continue;
            }
            appendLog(line + "\n");
        }
        if (sawDone) {
            try { ws.close(1000, "Run complete"); } catch (e) { /* ignore */ }
            if (summaryPayload && summaryPayload.status === "success") {
                showDriveUploadSummary(summaryPayload);
            } else {
                setExportModalContent({
                    title: "Upload Failed",
                    bodyHtml: `<p>Google Drive upload did not complete successfully.</p>
                        <pre class="upload-summary">${escapeHtml(logEl ? logEl.textContent : "")}</pre>`,
                    actionsHtml: "",
                    showClose: true,
                });
            }
        }
    };
    ws.onerror = () => {
        appendLog("\nWebSocket Error\n");
    };
    ws.onclose = () => {
        // Summary handling is done when Done is received.
    };
}

function showDriveUploadSummary(data) {
    const summary = data.summary || {};
    const uploaded = Array.isArray(summary.uploaded) ? summary.uploaded : [];
    const skippedNoEmail = Array.isArray(summary.skipped_no_email) ? summary.skipped_no_email : [];
    const skippedDup = Array.isArray(summary.skipped_duplicate) ? summary.skipped_duplicate : [];
    const failed = Array.isArray(summary.failed) ? summary.failed : [];
    const total = summary.total_pdfs ?? (uploaded.length + skippedNoEmail.length + skippedDup.length + failed.length);
    const lines = [];
    if (data.class_name || data.assn_type || data.assn_name) {
        lines.push(
            `Class: ${data.class_name || summary.class_name || "(unknown)"}`,
            `Type: ${data.assn_type || "(unknown)"}`,
            `Name: ${data.assn_name || "(unknown)"}`,
            "",
        );
    }
    lines.push(`Uploaded ${uploaded.length} of ${total} PDF(s).`);
    if (uploaded.length) {
        lines.push("", "Succeeded:");
        for (const item of uploaded) {
            lines.push(`- ${item.file} → ${item.email || item.name || ""}`);
        }
    }
    if (skippedNoEmail.length) {
        lines.push("", "Skipped - No Email:");
        for (const item of skippedNoEmail) {
            lines.push(`- ${item.file}${item.name ? ` (${item.name})` : ""}`);
        }
    }
    if (skippedDup.length) {
        lines.push("", "Skipped - Already Exists:");
        for (const item of skippedDup) {
            lines.push(`- ${item.file}${item.name ? ` (${item.name})` : ""}`);
        }
    }
    if (failed.length) {
        lines.push("", "Failed:");
        for (const item of failed) {
            lines.push(`- ${item.file}: ${item.error || "unknown error"}`);
        }
    }
    setExportModalContent({
        title: "Google Drive Upload Summary",
        bodyHtml: `<div class="upload-summary">${lines.join("\n")}</div>`,
        actionsHtml: "",
        showClose: true,
    });
}

function setFinishExportLoading(isLoading) {
    const btn = document.getElementById('finish-export-btn');
    const spinner = document.getElementById('finish-export-spinner');
    const label = document.getElementById('finish-export-label');
    if (!btn || !spinner || !label) return;
    btn.disabled = isLoading;
    spinner.classList.toggle('hidden', !isLoading);
    label.textContent = isLoading ? "Exporting..." : "Finish & Export";
}

async function finishGrading() {
    const ungraded = findFirstUngradedQuestion();
    if (ungraded) {
        showUngradedErrorModal(ungraded);
        return;
    }

    setFinishExportLoading(true);
    try {
        if (!(await flushAutosave())) {
            showMessageModal({
                title: 'Work Not Saved',
                message: `Grading work could not be saved to the .assn file, so it was not exported:\n\n${autosaveState.error || 'Unknown error.'}`,
            });
            return;
        }

        const invalidFeedback = await findInvalidFeedback();
        if (invalidFeedback.length) {
            showInvalidFeedbackModal(invalidFeedback);
            return;
        }

        exportModalState = {
            detailedCsvPath: null,
            scoresCsvPath: null,
            feedbackDir: null,
            nameTrainingDir: null,
            nameTrainingSummary: null,
            driveCanUpload: false,
            driveNeedsAuthorization: false,
            driveMissing: [],
        };
        const errors = [];

        try {
            const csvRes = await fetch('/api/export_csv', { method: 'POST' });
            let csvData = {};
            try { csvData = await csvRes.json(); } catch (e) { /* fall through */ }
            if (csvRes.ok && csvData.status === "success") {
                exportModalState.detailedCsvPath = csvData.detailed_csv_path || null;
                exportModalState.scoresCsvPath = csvData.scores_csv_path || null;
            } else {
                errors.push(csvData.message || "Failed to export CSV.");
            }
        } catch (e) {
            errors.push("Failed to export CSV.");
        }

        try {
            const fbRes = await fetch('/api/export_feedback', { method: 'POST' });
            let fbData = {};
            try { fbData = await fbRes.json(); } catch (e) { /* fall through */ }
            if (fbRes.ok && fbData.status === "success") {
                exportModalState.feedbackDir = fbData.output_dir;
            } else {
                errors.push(fbData.message || "Failed to export feedback PDFs.");
            }
        } catch (e) {
            errors.push("Failed to export feedback PDFs.");
        }

        try {
            const ntRes = await fetch('/api/export_name_training_data', { method: 'POST' });
            let ntData = {};
            try { ntData = await ntRes.json(); } catch (e) { /* fall through */ }
            if (ntRes.ok && ntData.status === "success") {
                exportModalState.nameTrainingDir = ntData.output_dir || null;
                exportModalState.nameTrainingSummary = ntData.exported
                    ? `Added ${ntData.added} name images for ${ntData.students} students`
                        + `${ntData.skipped ? `, skipped ${ntData.skipped} already stored` : ''}`
                    : null;
            } else {
                errors.push(ntData.message || "Failed to store name training data.");
            }
        } catch (e) {
            errors.push("Failed to store name training data.");
        }

        if (errors.length && !exportModalState.detailedCsvPath && !exportModalState.scoresCsvPath && !exportModalState.feedbackDir && !exportModalState.nameTrainingDir) {
            setExportModalContent({
                title: "Export Failed",
                bodyHtml: `<p>${errors.join("</p><p>")}</p>`,
                actionsHtml: "",
                showClose: true,
            });
            return;
        }

        try {
            const credRes = await fetch('/api/drive_credentials_status');
            let credData = {};
            try { credData = await credRes.json(); } catch (e) { /* fall through */ }
            if (credRes.ok && credData.status === "success") {
                exportModalState.driveCanUpload = !!credData.can_upload;
                exportModalState.driveNeedsAuthorization = !!credData.needs_authorization;
                exportModalState.driveMissing = Array.isArray(credData.missing) ? credData.missing : [];
            } else {
                exportModalState.driveCanUpload = false;
                exportModalState.driveNeedsAuthorization = false;
                exportModalState.driveMissing = ["Could not check Google Drive upload requirements."];
            }
        } catch (e) {
            exportModalState.driveCanUpload = false;
            exportModalState.driveNeedsAuthorization = false;
            exportModalState.driveMissing = ["Could not check Google Drive upload requirements."];
        }

        showExportResultModal();
        if (errors.length) {
            const body = document.getElementById('export-modal-body');
            const note = document.createElement('p');
            note.textContent = errors.join(" ");
            body.prepend(note);
        }
    } finally {
        setFinishExportLoading(false);
    }
}
