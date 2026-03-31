// ============================================================
// LSAT Prep — app.js
// ============================================================

const LR_TYPES = [
  'Must Be True','Main Point','Necessary Assumption','Sufficient Assumption',
  'Strengthen','Weaken','Flaw','Parallel Reasoning','Parallel Flaw','Evaluate',
  'Principle (Apply)','Principle (Identify)','Point at Issue','Point of Agreement',
  'Paradox / Explain','Cannot Be True',
];
const RC_TYPES = [
  'Main Point','Inference','Detail','Author Perspective / Attitude',
  'Analogy','Organization / Structure','Evaluate',
];

const TIMED_SECONDS = 35 * 60;
const LR_BUDGET_S  = 85;
const RC_BUDGET_S  = 90;

const state = {
  questions: [], sessions: [], notes: {},
  drill: {
    active: false, mode: 'untimed',
    queue: [], currentIndex: 0,
    answers: [], flagged: new Set(),
    questionStartTime: null, timerInterval: null,
    secondsRemaining: TIMED_SECONDS,
    sectionStart: null, sectionType: 'LR',
  },
  importedQuestions: [],
};

// ── Boot ──────────────────────────────────────────────────────

async function boot() {
  const res = await fetch('/api/data');
  const data = await res.json();
  state.questions = data.questions || [];
  state.sessions  = data.sessions  || [];
  state.notes     = data.notes     || {};

  buildTypeCheckboxes();
  buildGuide();
  updateTypeOptions();
  togglePassageField();

  document.querySelectorAll('.nav-btn, .nav-manage-btn').forEach(btn => {
    btn.addEventListener('click', () => showView(btn.dataset.view));
  });
  document.querySelectorAll('input[name="drill-section"]').forEach(r => {
    r.addEventListener('change', buildTypeCheckboxes);
  });
  document.getElementById('q-section')?.addEventListener('change', () => {
    updateTypeOptions(); togglePassageField();
  });

  showView('dashboard');
}

// ── Routing ───────────────────────────────────────────────────

function showView(name) {
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  document.querySelectorAll('.nav-btn, .nav-manage-btn').forEach(b => b.classList.remove('active'));
  const view = document.getElementById(`view-${name}`);
  if (!view) return;
  view.classList.add('active');
  const btn = document.querySelector(`[data-view="${name}"]`);
  if (btn) btn.classList.add('active');

  if (name === 'dashboard') renderDashboard();
  if (name === 'manage')    { renderBank(); showManageTab('bank'); }
  if (name === 'analytics') renderAnalytics();
  if (name === 'drill' && !state.drill.active) showDrillSetup();
}

// ── Dashboard ─────────────────────────────────────────────────

function renderDashboard() {
  // Welcome bar
  const recent50 = state.sessions.flatMap(s => s.questions).slice(-50);
  const recentAcc = recent50.length
    ? Math.round(recent50.filter(q => q.correct).length / recent50.length * 100) : null;
  const projected = recentAcc !== null ? projectScore(recentAcc / 100) : null;

  document.getElementById('welcome-bar').innerHTML = `
    <div>
      <h2>LSAT Prep</h2>
      <p>${state.questions.length} official questions in bank &nbsp;·&nbsp; ${state.sessions.length} sessions completed</p>
    </div>
    ${projected !== null ? `<div style="text-align:right">
      <div style="font-size:.75rem;color:var(--muted);text-transform:uppercase;letter-spacing:.06em">Projected Score</div>
      <div class="target-score">${projected}</div>
      <div style="font-size:.72rem;color:var(--muted)">based on last 50 answers</div>
    </div>` : ''}
  `;

  // Stats
  let total = 0, correct = 0;
  for (const s of state.sessions) for (const q of s.questions) { total++; if (q.correct) correct++; }
  const acc = total ? Math.round(correct / total * 100) : null;

  document.getElementById('stat-chips').innerHTML = `
    <div class="stat-chip">
      <div class="chip-label">All-time Accuracy</div>
      <div class="chip-value" style="color:${acc>=90?'var(--green)':acc>=75?'var(--yellow)':'var(--red)'}">${acc !== null ? acc+'%' : '—'}</div>
      <div class="chip-sub">${total} questions answered</div>
    </div>
    <div class="stat-chip">
      <div class="chip-label">Sessions</div>
      <div class="chip-value">${state.sessions.length}</div>
      <div class="chip-sub">practice sessions</div>
    </div>
    <div class="stat-chip">
      <div class="chip-label">Questions in Bank</div>
      <div class="chip-value">${state.questions.length}</div>
      <div class="chip-sub">official LSAC questions</div>
    </div>
  `;

  // Priority weaknesses
  const weaknesses = computeWeaknesses();
  const priorityEl = document.getElementById('priority-list');
  const emptyEl    = document.getElementById('priority-empty');
  if (!weaknesses.length) {
    emptyEl.classList.remove('hidden'); priorityEl.innerHTML = '';
  } else {
    emptyEl.classList.add('hidden');
    priorityEl.innerHTML = weaknesses.slice(0, 5).map(w => `
      <div class="priority-item">
        <span style="min-width:175px;font-size:.85rem">${w.type}</span>
        <div class="priority-bar-wrap">
          <div class="priority-bar" style="width:${Math.round(w.score*100)}%;background:${w.score>.6?'var(--red)':'var(--yellow)'}"></div>
        </div>
        <span style="font-size:.78rem;color:var(--muted);min-width:36px;text-align:right">${Math.round(w.accuracy*100)}%</span>
        <button class="btn-sm" onclick="drillType('${w.type}')">Drill</button>
      </div>
    `).join('');
  }

  // Recent sessions
  const recent5 = state.sessions.slice(-5).reverse();
  const recentEl = document.getElementById('recent-sessions');
  if (!recent5.length) {
    recentEl.innerHTML = '<p class="muted">No sessions yet. Start practicing above.</p>';
  } else {
    recentEl.innerHTML = recent5.map(s => {
      const pct = s.total ? Math.round(s.score / s.total * 100) : 0;
      const date = new Date(s.startedAt).toLocaleDateString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
      const color = pct>=90?'var(--green)':pct>=75?'var(--yellow)':'var(--red)';
      return `<div class="session-row">
        <span>${date}</span>
        <span class="session-mode">${fmtMode(s.mode)} · ${s.sectionType}</span>
        <span style="font-weight:700;color:${color}">${s.score}/${s.total}</span>
      </div>`;
    }).join('');
  }
}

function fmtMode(m) {
  return { 'untimed-drill':'Untimed Drill','timed-drill':'Timed Drill','timed-section':'Timed Section' }[m] || m;
}

function projectScore(acc) {
  const wrong = Math.round((1 - acc) * 79);
  const curve = [180,179,178,177,176,175,174,173,172,171,170,169,168,167,166,165,163,161,159,157,155,152,149,147,145,143,141,139,137,135,133];
  return curve[Math.min(wrong, curve.length - 1)];
}

// ── Weakness scoring ──────────────────────────────────────────

function computeWeaknesses() {
  const stats = {};
  for (const s of state.sessions) for (const qa of s.questions) {
    const q = state.questions.find(x => x.id === qa.questionId);
    if (!q) continue;
    const t = q.type;
    if (!t) continue;
    if (!stats[t]) stats[t] = { correct:0, total:0, timeMs:0 };
    stats[t].total++;
    if (qa.correct) stats[t].correct++;
    stats[t].timeMs += qa.timeSpentMs || 0;
  }
  return Object.entries(stats)
    .filter(([,s]) => s.total >= 2)
    .map(([type, s]) => {
      const accuracy = s.correct / s.total;
      const avgS = s.timeMs / s.total / 1000;
      const budget = RC_TYPES.includes(type) ? RC_BUDGET_S : LR_BUDGET_S;
      const score = (1 - accuracy) * 0.6 + Math.min(avgS / budget, 2) * 0.2;
      return { type, accuracy, avgS, score };
    })
    .sort((a,b) => b.score - a.score);
}

// ── Drill setup ───────────────────────────────────────────────

function buildTypeCheckboxes() {
  const section = document.querySelector('input[name="drill-section"]:checked')?.value || 'LR';
  const types = section === 'both' ? [...LR_TYPES,...RC_TYPES] : (section==='LR'?LR_TYPES:RC_TYPES);
  document.getElementById('type-checkboxes').innerHTML = types.map(t =>
    `<label><input type="checkbox" class="type-cb" value="${t}"> ${t}</label>`
  ).join('');
}

function showDrillSetup() {
  document.getElementById('drill-setup').classList.remove('hidden');
  document.getElementById('drill-active').classList.add('hidden');
  document.getElementById('drill-results').classList.add('hidden');
}

function quickStart(section, mode) {
  showView('drill');
  document.querySelector(`input[name="drill-section"][value="${section}"]`).checked = true;
  document.querySelector(`input[name="drill-mode"][value="${mode}"]`).checked = true;
  buildTypeCheckboxes();
  if (mode === 'timed') startDrill();
}

function drillType(type) {
  showView('drill');
  buildTypeCheckboxes();
  document.querySelector('input[name="drill-mode"][value="untimed"]').checked = true;
  setTimeout(() => {
    document.querySelectorAll('.type-cb').forEach(cb => cb.checked = cb.value === type);
  }, 50);
}

function startDrill() {
  const mode    = document.querySelector('input[name="drill-mode"]:checked').value;
  const section = document.querySelector('input[name="drill-section"]:checked').value;
  const selTypes = [...document.querySelectorAll('.type-cb:checked')].map(c => c.value);
  const count   = Math.min(parseInt(document.getElementById('drill-count').value)||10, 200);
  const errEl   = document.getElementById('setup-error');

  let pool = state.questions.filter(q => {
    if (section !== 'both' && q.section !== section) return false;
    if (selTypes.length && !selTypes.includes(q.type)) return false;
    return true;
  }).sort(() => Math.random() - .5).slice(0, count);

  if (!pool.length) {
    errEl.textContent = 'No questions match. Try a different filter or add more questions.';
    errEl.classList.remove('hidden');
    return;
  }
  errEl.classList.add('hidden');

  const d = state.drill;
  d.active = true;
  d.mode = mode === 'timed' ? 'timed-section' : 'untimed-drill';
  d.queue = pool; d.currentIndex = 0; d.answers = [];
  d.flagged = new Set();
  d.sectionType = section === 'both' ? 'LR+RC' : section;
  d.sectionStart = Date.now();
  d.questionStartTime = Date.now();

  document.getElementById('drill-setup').classList.add('hidden');
  document.getElementById('drill-active').classList.remove('hidden');
  document.getElementById('drill-results').classList.add('hidden');

  const isTimed = mode === 'timed';
  document.getElementById('drill-timer').classList.toggle('hidden', !isTimed);
  document.getElementById('question-navigator').classList.toggle('hidden', !isTimed);

  if (isTimed) { d.secondsRemaining = TIMED_SECONDS; startTimer(); }
  renderCurrentQuestion();
  renderNavigator();
}

// ── Timer ─────────────────────────────────────────────────────

function startTimer() {
  clearInterval(state.drill.timerInterval);
  updateTimerDisplay();
  state.drill.timerInterval = setInterval(() => {
    state.drill.secondsRemaining--;
    updateTimerDisplay();
    if (state.drill.secondsRemaining <= 0) {
      clearInterval(state.drill.timerInterval);
      endDrill(true);
    }
  }, 1000);
}

function updateTimerDisplay() {
  const s = state.drill.secondsRemaining;
  const mm = String(Math.floor(s/60)).padStart(2,'0');
  const ss = String(s%60).padStart(2,'0');
  document.getElementById('timer-display').textContent = `${mm}:${ss}`;
  const wrap = document.getElementById('drill-timer');
  wrap.className = 'timer' + (s<=300&&s>60?' warning':s<=60?' danger':'');
}

// ── Question rendering ────────────────────────────────────────

function renderCurrentQuestion() {
  const d = state.drill;
  const q = d.queue[d.currentIndex];
  if (!q) return;
  d.questionStartTime = Date.now();

  document.getElementById('drill-progress-label').textContent = `Question ${d.currentIndex+1} / ${d.queue.length}`;
  document.getElementById('drill-type-badge').textContent = `${q.section} · ${q.type||'?'}`;
  document.getElementById('flag-btn').className = 'btn-flag' + (d.flagged.has(q.id)?' flagged':'');

  document.getElementById('drill-stimulus').textContent = q.stimulus || '';
  document.getElementById('drill-stem').textContent = q.questionStem || '';

  document.getElementById('drill-choices').innerHTML = ['A','B','C','D','E'].map(l => `
    <button class="choice-btn" data-choice="${l}" onclick="selectChoice('${l}')">
      <span class="choice-letter">${l}</span>
      <span>${q.choices?.[l] || ''}</span>
    </button>
  `).join('');

  document.getElementById('submit-btn').classList.remove('hidden');
  document.getElementById('next-btn').classList.add('hidden');
  document.getElementById('end-btn').classList.add('hidden');
  document.getElementById('answer-reveal').classList.add('hidden');
}

function selectChoice(letter) {
  document.querySelectorAll('.choice-btn').forEach(btn =>
    btn.classList.toggle('selected', btn.dataset.choice === letter)
  );
}

function toggleFlag() {
  const q = state.drill.queue[state.drill.currentIndex];
  if (!q) return;
  if (state.drill.flagged.has(q.id)) state.drill.flagged.delete(q.id);
  else state.drill.flagged.add(q.id);
  document.getElementById('flag-btn').className = 'btn-flag' + (state.drill.flagged.has(q.id)?' flagged':'');
  renderNavigator();
}

function submitAnswer() {
  const d = state.drill;
  const q = d.queue[d.currentIndex];
  const selected = document.querySelector('.choice-btn.selected')?.dataset.choice || null;
  const timeMs = Date.now() - d.questionStartTime;
  const correct = selected === q.correctAnswer;

  if (!d.answers.find(a => a.questionId === q.id)) {
    d.answers.push({ questionId:q.id, selectedAnswer:selected, correct, timeSpentMs:timeMs, flagged:d.flagged.has(q.id) });
  }

  document.querySelectorAll('.choice-btn').forEach(btn => {
    btn.disabled = true;
    if (btn.dataset.choice === q.correctAnswer) btn.classList.add('correct');
    if (btn.dataset.choice === selected && !correct) btn.classList.add('wrong');
  });

  const revealEl = document.getElementById('answer-reveal');
  revealEl.classList.remove('hidden');

  const verdictEl = document.getElementById('reveal-verdict');
  verdictEl.className = 'verdict ' + (correct ? 'correct' : 'wrong');
  verdictEl.textContent = correct ? '✓ Correct' : `✗ Wrong — correct answer: ${q.correctAnswer || 'not set'}`;

  const note = state.notes[q.id];
  document.getElementById('reveal-explanation').textContent = note?.userNote ? `Note: ${note.userNote}` : '';
  document.getElementById('note-input').value = note?.userNote || '';

  const guideBtn = document.getElementById('guide-link');
  guideBtn.textContent = q.type ? `See strategy for "${q.type}" →` : '';
  guideBtn.onclick = q.type ? () => showGuideForType(q.section, q.type) : null;
  guideBtn.style.display = q.type ? '' : 'none';

  document.getElementById('submit-btn').classList.add('hidden');
  const isLast = d.currentIndex >= d.queue.length - 1;
  document.getElementById(isLast ? 'end-btn' : 'next-btn').classList.remove('hidden');

  renderNavigator();
}

function nextQuestion() {
  state.drill.currentIndex++;
  renderCurrentQuestion();
  renderNavigator();
}

function renderNavigator() {
  if (state.drill.mode === 'untimed-drill') return;
  const d = state.drill;
  document.getElementById('nav-grid').innerHTML = d.queue.map((q,i) => {
    const answered = d.answers.find(a => a.questionId === q.id);
    const flagged  = d.flagged.has(q.id);
    const current  = i === d.currentIndex;
    let cls = 'nav-cell';
    if (current) cls += ' current';
    else if (answered && flagged) cls += ' answered flagged';
    else if (answered) cls += ' answered';
    else if (flagged) cls += ' flagged';
    return `<div class="${cls}" onclick="jumpTo(${i})">${i+1}</div>`;
  }).join('');
}

function jumpTo(idx) {
  if (state.drill.mode !== 'timed-section') return;
  state.drill.currentIndex = idx;
  renderCurrentQuestion();
  renderNavigator();
}

async function saveNote() {
  const q = state.drill.queue[state.drill.currentIndex];
  if (!q) return;
  const text = document.getElementById('note-input').value;
  state.notes[q.id] = { userNote: text, updatedAt: new Date().toISOString() };
  await fetch(`/api/notes/${q.id}`, {
    method:'PUT', headers:{'Content-Type':'application/json'}, body:JSON.stringify({userNote:text}),
  });
  document.getElementById('reveal-explanation').textContent = text ? `Note: ${text}` : '';
}

async function endDrill(timeUp = false) {
  const d = state.drill;
  clearInterval(d.timerInterval);
  d.active = false;

  const score = d.answers.filter(a => a.correct).length;
  const total = d.queue.length;
  const session = {
    id: `session-${Date.now()}`,
    startedAt: new Date(d.sectionStart).toISOString(),
    endedAt:   new Date().toISOString(),
    mode: d.mode, sectionType: d.sectionType,
    questions: d.answers, score, total,
  };
  state.sessions.push(session);
  await fetch('/api/sessions', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(session)});

  document.getElementById('drill-active').classList.add('hidden');
  document.getElementById('drill-results').classList.remove('hidden');

  const pct = total ? Math.round(score/total*100) : 0;
  const color = pct>=90?'var(--green)':pct>=75?'var(--yellow)':'var(--red)';

  const byType = {};
  for (const a of d.answers) {
    const q = state.questions.find(x => x.id === a.questionId);
    const t = q?.type || 'Unknown';
    if (!byType[t]) byType[t] = {correct:0,total:0};
    byType[t].total++;
    if (a.correct) byType[t].correct++;
  }
  const typeRows = Object.entries(byType)
    .sort((a,b) => b[1].correct/b[1].total - a[1].correct/a[1].total)
    .map(([t,s]) => {
      const p = Math.round(s.correct/s.total*100);
      return `<div class="result-type-row"><span>${t}</span><span style="color:${p>=90?'var(--green)':p>=70?'var(--yellow)':'var(--red)'}">  ${s.correct}/${s.total} (${p}%)</span></div>`;
    }).join('');

  document.getElementById('results-summary').innerHTML = `
    <div class="results-row">
      <div class="stat-chip" style="flex:0 0 auto">
        <div class="chip-label">Score</div>
        <div class="chip-value" style="color:${color}">${score}/${total}</div>
        <div class="chip-sub">${pct}% accuracy</div>
      </div>
      ${timeUp?'<p style="color:var(--yellow)">Time ran out.</p>':''}
    </div>
    ${typeRows ? `<h4 style="margin-bottom:.5rem;font-size:.85rem;color:var(--muted);text-transform:uppercase;letter-spacing:.05em">By Type</h4>${typeRows}` : ''}
  `;
}

// ── Manage tabs ───────────────────────────────────────────────

function showManageTab(name, evt) {
  ['bank','add','import'].forEach(t => {
    document.getElementById(`manage-tab-${t}`)?.classList.toggle('hidden', t!==name);
  });
  document.querySelectorAll('#view-manage .manage-tabs .tab-btn').forEach((btn,i) => {
    btn.classList.toggle('active', ['bank','add','import'][i]===name);
  });
  if (name==='bank') renderBank();
  if (name==='add')  { cancelEdit(); updateTypeOptions(); togglePassageField(); }
}

// ── Question form ─────────────────────────────────────────────

function updateTypeOptions() {
  const section = document.getElementById('q-section')?.value || 'LR';
  const types = section==='LR' ? LR_TYPES : RC_TYPES;
  const sel = document.getElementById('q-type');
  if (!sel) return;
  sel.innerHTML = types.map(t => `<option value="${t}">${t}</option>`).join('');
}

function togglePassageField() {
  const section = document.getElementById('q-section')?.value;
  const el = document.getElementById('passage-group');
  if (el) el.style.display = section==='RC' ? '' : 'none';
}

async function submitQuestion(e) {
  e.preventDefault();
  const section = document.getElementById('q-section').value;
  const source  = document.getElementById('q-source').value.trim();
  const secNum  = document.getElementById('q-section-num').value;
  const qNum    = document.getElementById('q-num').value;
  const editId  = document.getElementById('q-edit-id').value;

  const q = {
    id: editId || buildId(source, section, secNum, qNum),
    source, section,
    sectionNumber: secNum ? parseInt(secNum) : null,
    questionNumber: qNum ? parseInt(qNum) : null,
    type: document.getElementById('q-type').value,
    stimulus: document.getElementById('q-stimulus').value.trim(),
    questionStem: document.getElementById('q-stem').value.trim(),
    choices: {
      A: document.getElementById('q-a').value.trim(),
      B: document.getElementById('q-b').value.trim(),
      C: document.getElementById('q-c').value.trim(),
      D: document.getElementById('q-d').value.trim(),
      E: document.getElementById('q-e').value.trim(),
    },
    correctAnswer: document.querySelector('input[name="q-correct"]:checked')?.value || null,
    passageId: section==='RC' ? (document.getElementById('q-passage-id').value.trim()||null) : null,
    tags:[], difficulty:null, addedAt:new Date().toISOString(), importedFrom:'manual',
  };

  const method = editId ? 'PUT' : 'POST';
  const url    = editId ? `/api/questions/${editId}` : '/api/questions';
  const saved  = await fetch(url,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(q)}).then(r=>r.json());

  const idx = state.questions.findIndex(x => x.id===saved.id);
  if (idx>=0) state.questions[idx]=saved; else state.questions.push(saved);

  document.getElementById('add-status').textContent = editId ? 'Saved.' : 'Question added!';
  setTimeout(() => document.getElementById('add-status').textContent='', 2000);
  if (editId) cancelEdit(); else document.getElementById('add-question-form').reset();
  updateTypeOptions(); togglePassageField();
  renderBank();
}

function buildId(source, section, secNum, qNum) {
  const s = (source||'q').toLowerCase().replace(/\s+/g,'').replace(/[^a-z0-9]/g,'');
  return `${s}-${section.toLowerCase()}${secNum||''}-q${qNum||Date.now()}`;
}

function cancelEdit() {
  document.getElementById('q-edit-id').value = '';
  document.getElementById('add-form-title').textContent = 'Add Question';
  document.getElementById('add-submit-btn').textContent = 'Add Question';
  document.getElementById('cancel-edit-btn').classList.add('hidden');
  document.getElementById('add-question-form')?.reset();
  updateTypeOptions(); togglePassageField();
}

function editQuestion(id) {
  const q = state.questions.find(x => x.id===id);
  if (!q) return;
  showManageTab('add');
  document.getElementById('q-edit-id').value = id;
  document.getElementById('add-form-title').textContent = 'Edit Question';
  document.getElementById('add-submit-btn').textContent = 'Save Changes';
  document.getElementById('cancel-edit-btn').classList.remove('hidden');
  document.getElementById('q-section').value = q.section;
  updateTypeOptions(); togglePassageField();
  document.getElementById('q-type').value = q.type||'';
  document.getElementById('q-source').value = q.source||'';
  document.getElementById('q-section-num').value = q.sectionNumber||'';
  document.getElementById('q-num').value = q.questionNumber||'';
  document.getElementById('q-stimulus').value = q.stimulus||'';
  document.getElementById('q-stem').value = q.questionStem||'';
  ['a','b','c','d','e'].forEach(l => document.getElementById(`q-${l}`).value = q.choices?.[l.toUpperCase()]||'');
  if (q.correctAnswer) {
    const r = document.querySelector(`input[name="q-correct"][value="${q.correctAnswer}"]`);
    if (r) r.checked = true;
  }
  if (q.passageId) document.getElementById('q-passage-id').value = q.passageId;
  document.getElementById('manage-tab-add').scrollIntoView({behavior:'smooth',block:'start'});
}

async function deleteQuestion(id) {
  if (!confirm('Delete this question?')) return;
  await fetch(`/api/questions/${id}`,{method:'DELETE'});
  state.questions = state.questions.filter(q => q.id!==id);
  renderBank();
}

function renderBank() {
  const search = (document.getElementById('bank-search')?.value||'').toLowerCase();
  const qs = state.questions.filter(q =>
    !search || [q.type,q.source,q.stimulus,q.questionStem,q.section].some(f=>f&&f.toLowerCase().includes(search))
  );
  document.getElementById('bank-count').textContent = state.questions.length;
  const container = document.getElementById('question-bank');
  if (!container) return;
  if (!qs.length) {
    container.innerHTML = '<p class="muted" style="margin-top:.5rem">No questions. Run <code>node scripts/seed.js</code> to fetch official free questions.</p>';
    return;
  }
  container.innerHTML = qs.map(q => `
    <div class="bank-item">
      <div class="bank-item-info">
        <div style="margin-bottom:.15rem">
          <span class="type-badge">${q.section} · ${q.type||'(no type)'}</span>
          ${q.source?`<span style="font-size:.78rem;color:var(--muted);margin-left:.4rem">${q.source}${q.questionNumber?' Q'+q.questionNumber:''}</span>`:''}
          ${!q.correctAnswer?`<span style="font-size:.72rem;color:var(--yellow);margin-left:.5rem">⚠ no answer</span>`:''}
        </div>
        <div class="bank-item-stimulus">${q.stimulus||q.questionStem||''}</div>
      </div>
      <div class="bank-item-actions">
        <button class="btn-sm" onclick="editQuestion('${q.id}')">Edit</button>
        <button class="btn-sm" onclick="deleteQuestion('${q.id}')" style="color:var(--red)">Del</button>
      </div>
    </div>
  `).join('');
}

// ── Analytics ─────────────────────────────────────────────────

function renderAnalytics() {
  let total=0, correct=0;
  for (const s of state.sessions) for (const q of s.questions) { total++; if(q.correct)correct++; }
  const acc = total ? Math.round(correct/total*100) : null;
  const proj = acc !== null ? projectScore(acc/100) : null;

  document.getElementById('analytics-chips').innerHTML = `
    <div class="stat-chip">
      <div class="chip-label">All-time Accuracy</div>
      <div class="chip-value" style="color:${acc>=90?'var(--green)':acc>=75?'var(--yellow)':'var(--red)'}">${acc!==null?acc+'%':'—'}</div>
      <div class="chip-sub">${total} answered</div>
    </div>
    <div class="stat-chip">
      <div class="chip-label">Projected Score</div>
      <div class="chip-value" style="color:${proj>=175?'var(--green)':proj>=165?'var(--yellow)':'var(--red)'}">${proj!==null?proj:'—'}</div>
    </div>
    <div class="stat-chip">
      <div class="chip-label">Sessions</div>
      <div class="chip-value">${state.sessions.length}</div>
    </div>
  `;

  const typeStats = {};
  for (const s of state.sessions) for (const qa of s.questions) {
    const q = state.questions.find(x=>x.id===qa.questionId);
    if (!q?.type) continue;
    if (!typeStats[q.type]) typeStats[q.type]={correct:0,total:0,timeMs:0};
    typeStats[q.type].total++;
    if (qa.correct) typeStats[q.type].correct++;
    typeStats[q.type].timeMs += qa.timeSpentMs||0;
  }

  const types = Object.keys(typeStats).sort();
  const accs  = types.map(t => Math.round(typeStats[t].correct/typeStats[t].total*100));
  const times = types.map(t => Math.round(typeStats[t].timeMs/typeStats[t].total/1000));

  drawBar('accuracy-chart', types, accs, '%', 100, v => v>=90?'#22c55e':v>=70?'#f59e0b':'#ef4444');
  drawBar('time-chart', types, times, 's', null, (v,t) => {
    const b = RC_TYPES.includes(t) ? RC_BUDGET_S : LR_BUDGET_S;
    return v<=b?'#22c55e':v<=b*1.3?'#f59e0b':'#ef4444';
  });

  const histEl = document.getElementById('session-history');
  if (!state.sessions.length) { histEl.innerHTML = '<p class="muted">No sessions yet.</p>'; return; }
  histEl.innerHTML = [...state.sessions].reverse().map(s => {
    const pct = s.total ? Math.round(s.score/s.total*100) : 0;
    const date = new Date(s.startedAt).toLocaleDateString('en-US',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
    const dur  = s.endedAt ? Math.round((new Date(s.endedAt)-new Date(s.startedAt))/60000)+'m' : '';
    const c = pct>=90?'var(--green)':pct>=75?'var(--yellow)':'var(--red)';
    return `<div class="session-row">
      <span>${date}</span>
      <span class="session-mode">${fmtMode(s.mode)} · ${s.sectionType}</span>
      <span class="session-mode">${dur}</span>
      <span style="font-weight:700;color:${c}">${s.score}/${s.total} (${pct}%)</span>
    </div>`;
  }).join('');
}

function drawBar(canvasId, labels, values, unit, max, colorFn) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  const dpr = window.devicePixelRatio||1;
  const W = canvas.parentElement.clientWidth - 48;
  const barH = 22, rowH = barH+8;
  const labelW = 195, valueW = 52;
  const barW = Math.max(W - labelW - valueW - 20, 80);
  const H = Math.max(labels.length * rowH + 20, 40);
  canvas.width  = W * dpr; canvas.height = H * dpr;
  canvas.style.height = H + 'px';
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr); ctx.clearRect(0, 0, W, H);

  if (!labels.length) {
    ctx.fillStyle='#6b7299'; ctx.font='13px system-ui';
    ctx.fillText('Complete practice sessions to see data.', 10, 24);
    return;
  }
  const maxVal = max || Math.max(...values, 1);
  labels.forEach((label, i) => {
    const y = i * rowH + 10;
    const val = values[i];
    const bw  = Math.max(val/maxVal*barW, 2);
    const col = typeof colorFn==='function' ? colorFn(val, label) : colorFn;
    ctx.fillStyle='#6b7299'; ctx.font='11px system-ui'; ctx.textAlign='right';
    ctx.fillText(label.length>24?label.slice(0,22)+'…':label, labelW-8, y+barH-6);
    ctx.fillStyle='#1f2235'; ctx.beginPath(); ctx.roundRect(labelW,y,barW,barH,4); ctx.fill();
    ctx.fillStyle=col; ctx.beginPath(); ctx.roundRect(labelW,y,bw,barH,4); ctx.fill();
    ctx.fillStyle='#e8eaf0'; ctx.font='bold 11px system-ui'; ctx.textAlign='left';
    ctx.fillText(`${val}${unit}`, labelW+barW+6, y+barH-6);
  });
}

// ── Study guide ───────────────────────────────────────────────

const GUIDE_DATA = {
  LR: [
    { type:'Must Be True',             definition:'Asks what must be true based on the stimulus — the correct answer is a provable inference.', traps:'Avoid answers that go beyond what the stimulus proves. "Could be true" ≠ "must be true".', strategy:'Treat the stimulus as facts. The correct answer follows necessarily — if you can imagine it false while the stimulus holds, eliminate it.' },
    { type:'Main Point',               definition:'Asks for the main conclusion of the argument.', traps:'Premises are tempting. Conclusions can appear in the middle of the stimulus.', strategy:'Find what the author is most trying to convince you of. Use the "because" test: plug each statement as conclusion and see if the rest become support.' },
    { type:'Necessary Assumption',     definition:'Asks what the argument requires to be true to hold together.', traps:'Sufficient assumptions are too strong. Necessary assumptions bridge gaps but don\'t alone guarantee the conclusion.', strategy:'Find the gap between evidence and conclusion. Apply the Negation Test: negate the answer — if it destroys the argument, it\'s necessary.' },
    { type:'Sufficient Assumption',    definition:'Asks for an assumption that, if added to the premises, guarantees the conclusion.', traps:'These are often broad conditional statements. Necessary assumptions would be too weak.', strategy:'Diagram the logic. The correct answer is typically a conditional that bridges from the last premise to the conclusion.' },
    { type:'Strengthen',               definition:'Asks for information that makes the argument more convincing.', traps:'Answers that just restate a premise don\'t strengthen. Look for answers that close the reasoning gap.', strategy:'Find the gap between evidence and conclusion. The correct answer makes the conclusion more probable.' },
    { type:'Weaken',                   definition:'Asks for information that undermines the conclusion.', traps:'The answer doesn\'t have to destroy the argument — just make it less convincing. Off-topic answers are common traps.', strategy:'Find the core assumption and attack it. The correct answer shows the evidence is compatible with a different conclusion.' },
    { type:'Flaw',                     definition:'Asks you to identify the logical error in the argument.', traps:'Answers use abstract language — match the description to what actually happened in the argument.', strategy:'Common flaws: ad hominem, correlation/causation, sampling bias, equivocation, necessary/sufficient confusion, straw man. Name the flaw before reading answers.' },
    { type:'Parallel Reasoning',       definition:'Asks you to find an argument with the same logical structure as the stimulus.', traps:'Same topic ≠ same structure. Validity and invalidity must match.', strategy:'Diagram the stimulus in abstract form (A→B, etc.). Match structure, validity/invalidity, and direction of reasoning.' },
    { type:'Parallel Flaw',            definition:'Like Parallel Reasoning but both arguments must commit the same logical error.', traps:'The subject matter differs — focus entirely on the flawed reasoning pattern.', strategy:'Identify the flaw first. Then find the answer that commits the exact same type of error.' },
    { type:'Evaluate',                 definition:'Asks which information would be most useful to assess the argument\'s strength.', traps:'Answers that are relevant but don\'t directly test the reasoning gap are traps.', strategy:'Find the key assumption. The correct answer is a question whose answer would significantly strengthen or weaken the argument.' },
    { type:'Principle (Apply)',        definition:'Gives a general principle and asks which situation it applies to.', traps:'Read the principle precisely — every condition must be satisfied.', strategy:'Treat the principle as a conditional. The correct answer satisfies all conditions for the principle to apply.' },
    { type:'Principle (Identify)',     definition:'Gives a specific argument and asks which general principle supports or underlies it.', traps:'The principle must be general enough to apply broadly, not just to this case.', strategy:'Abstract the argument: identify what general rule would make this specific reasoning valid.' },
    { type:'Point at Issue',           definition:'Two speakers disagree. Find what they actually disagree about.', traps:'Both speakers must have expressed an opinion on the point — not just implied it.', strategy:'Agree/Disagree Test: Speaker 1 agrees AND Speaker 2 disagrees with the correct answer. Both must hold.' },
    { type:'Point of Agreement',       definition:'Two speakers discuss a topic. Find what they both agree on.', traps:'One speaker may not have directly addressed the point.', strategy:'Agree Test: both speakers must be able to say "yes, I believe this" about the correct answer.' },
    { type:'Paradox / Explain',        definition:'Presents two facts that seem contradictory. Explain how both can be true.', traps:'The answer must explain both facts, not just one.', strategy:'Identify the contradiction clearly. The correct answer introduces a third fact that dissolves the paradox.' },
    { type:'Cannot Be True',           definition:'Asks which answer is inconsistent with — cannot possibly be true given — the stimulus.', traps:'Merely unlikely or surprising answers are not the same as logically incompatible.', strategy:'The correct answer directly contradicts the stimulus. Does accepting the stimulus force this to be false?' },
  ],
  RC: [
    { type:'Main Point',               definition:'Asks for the central thesis or argument of the passage.', traps:'Details and sub-arguments are tempting. The main point is the broadest claim the author defends.', strategy:'Ask: what is the author\'s purpose in writing this? The main point captures the full scope — not too broad, not too narrow.' },
    { type:'Inference',                definition:'Asks what can be concluded from the passage based on what is stated or implied.', traps:'Do not go beyond the passage. Inferences must be provably supported, not just plausible.', strategy:'Treat the passage as facts. Apply Must Be True rigor — if you can imagine it false while the passage holds, eliminate it.' },
    { type:'Detail',                   definition:'Asks about specific information explicitly stated in the passage.', traps:'Answers may paraphrase the text in misleading ways. Return to the exact location.', strategy:'Note locations while reading. On detail questions, go back and verify word by word.' },
    { type:'Author Perspective / Attitude', definition:'Asks about the author\'s opinion, tone, or stance.', traps:'Extreme language (strongly condemns, enthusiastically endorses) is usually wrong unless the passage is unusually pointed.', strategy:'Look for evaluative language: "unfortunately," "importantly," "fails to." The author\'s tone is usually measured.' },
    { type:'Analogy',                  definition:'Asks you to apply a reasoning or principle from the passage to a new situation.', traps:'The subject matter differs — focus on the underlying logic or relationship, not the topic.', strategy:'Identify the relationship stated in the passage. The correct answer mirrors the same relationship in a different domain.' },
    { type:'Organization / Structure', definition:'Asks how the passage or a paragraph is organized.', traps:'Answers that are partially correct (accurate for one section but not the whole) are traps.', strategy:'Map the passage as you read: intro → development → [counter] → conclusion. The correct answer matches the full flow.' },
    { type:'Evaluate',                 definition:'Asks which information would strengthen, weaken, or help evaluate an argument in the passage.', traps:'Off-topic answers are common. Must bear directly on the specific claim being evaluated.', strategy:'Locate the specific claim. Apply Strengthen/Weaken logic from LR to that claim.' },
  ],
};

function buildGuide() {
  for (const [sec, items] of Object.entries(GUIDE_DATA)) {
    const el = document.getElementById(`guide-${sec}`);
    if (!el) continue;
    el.innerHTML = items.map(item => `
      <div class="guide-card" id="guide-card-${item.type.replace(/[^a-z]/gi,'-')}">
        <h4>${item.type}</h4>
        <div class="guide-definition"><strong>What it is:</strong> ${item.definition}</div>
        <div class="guide-traps"><strong>Traps:</strong> ${item.traps}</div>
        <div class="guide-strategy"><strong>Strategy:</strong> ${item.strategy}</div>
      </div>
    `).join('');
  }
}

function showGuideTab(section, evt) {
  document.querySelectorAll('.guide-section').forEach(el => el.classList.add('hidden'));
  document.querySelectorAll('#view-guide .tab-btn').forEach(b => b.classList.remove('active'));
  document.getElementById(`guide-${section}`)?.classList.remove('hidden');
  if (evt?.target) evt.target.classList.add('active');
}

function showGuideForType(section, type) {
  showView('guide');
  showGuideTab(section);
  setTimeout(() => {
    const card = document.getElementById(`guide-card-${type.replace(/[^a-z]/gi,'-')}`);
    if (card) card.scrollIntoView({behavior:'smooth',block:'center'});
  }, 100);
}

// ── Import (in Manage) ────────────────────────────────────────

function showImportTab(name, evt) {
  ['paste','pdf'].forEach(t => {
    document.getElementById(`import-tab-${t}`)?.classList.toggle('hidden', t!==name);
  });
  document.querySelectorAll('#manage-tab-import .guide-tabs .tab-btn').forEach((btn,i) => {
    btn.classList.toggle('active', ['paste','pdf'][i]===name);
  });
  clearImport();
}

async function fetchLSACSamples() {
  const statusEl = document.getElementById('fetch-status');
  statusEl.textContent = 'Fetching from LSAC.org…';
  statusEl.style.color = 'var(--muted)';
  try {
    const res  = await fetch('/api/fetch-lsac-samples');
    const data = await res.json();
    if (!data.questions?.length) {
      statusEl.textContent = 'No questions found. ' + (data.errors?.join('; ')||'');
      statusEl.style.color = 'var(--red)';
      return;
    }
    state.importedQuestions = data.questions;
    statusEl.textContent = `Found ${data.questions.length} questions. Review below.`;
    statusEl.style.color = 'var(--green)';
    renderImportReview(data.questions);
  } catch (err) {
    statusEl.textContent = 'Error: ' + err.message;
    statusEl.style.color = 'var(--red)';
  }
}

async function parsePaste() {
  const text    = document.getElementById('paste-text').value.trim();
  const section = document.getElementById('paste-section').value;
  const source  = document.getElementById('paste-source').value.trim() || 'Pasted';
  const statusEl = document.getElementById('paste-status');
  if (!text) { statusEl.textContent = 'Paste some text first.'; return; }
  statusEl.textContent = 'Parsing…'; statusEl.style.color = 'var(--muted)';
  try {
    const parsed = await fetch('/api/parse-paste',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text,section,source})}).then(r=>r.json());
    if (!parsed.length) {
      statusEl.textContent = 'No questions found. Make sure text has numbered questions and (A)-(E) choices.';
      statusEl.style.color = 'var(--yellow)'; return;
    }
    state.importedQuestions = parsed;
    statusEl.textContent = `Parsed ${parsed.length} questions. Review below.`;
    statusEl.style.color = 'var(--green)';
    renderImportReview(parsed);
  } catch (err) { statusEl.textContent = 'Error: '+err.message; statusEl.style.color='var(--red)'; }
}

async function importPDF() {
  const file = document.getElementById('pdf-file').files[0];
  const statusEl = document.getElementById('import-status');
  if (!file) { statusEl.textContent = 'Select a PDF first.'; return; }
  statusEl.textContent = 'Parsing PDF… up to 30 seconds.'; statusEl.style.color = 'var(--muted)';
  const form = new FormData(); form.append('pdf', file);
  try {
    const res = await fetch('/api/import/pdf',{method:'POST',body:form});
    if (!res.ok) { const e=await res.json(); statusEl.textContent='Error: '+(e.error||'unknown'); statusEl.style.color='var(--red)'; return; }
    const parsed = await res.json();
    state.importedQuestions = parsed;
    statusEl.textContent = `Parsed ${parsed.length} questions. Review below.`;
    statusEl.style.color = 'var(--green)';
    renderImportReview(parsed);
  } catch (err) { statusEl.textContent='Error: '+err.message; statusEl.style.color='var(--red)'; }
}

function renderImportReview(questions) {
  document.getElementById('parsed-count').textContent = questions.length;
  document.getElementById('import-review').classList.remove('hidden');
  const allTypes = [...LR_TYPES,...RC_TYPES];
  document.getElementById('import-list').innerHTML = questions.map((q,i) => {
    const typeOpts    = [`<option value="">— set type —</option>`,...allTypes.map(t=>`<option ${t===q.type?'selected':''} value="${t}">${t}</option>`)].join('');
    const sectionOpts = ['LR','RC'].map(s=>`<option ${s===q.section?'selected':''} value="${s}">${s}</option>`).join('');
    const answerOpts  = [`<option value="">—</option>`,...['A','B','C','D','E'].map(l=>`<option ${l===q.correctAnswer?'selected':''} value="${l}">${l}</option>`)].join('');
    return `<div class="import-item">
      <div class="import-item-header">
        <strong>Q${q.questionNumber||i+1}</strong>
        <span class="muted" style="font-size:.78rem">${q.source||''}</span>
        <select onchange="state.importedQuestions[${i}].section=this.value">${sectionOpts}</select>
        <select onchange="state.importedQuestions[${i}].type=this.value">${typeOpts}</select>
        <label style="font-size:.8rem;display:flex;align-items:center;gap:.3rem">✓ <select onchange="state.importedQuestions[${i}].correctAnswer=this.value">${answerOpts}</select></label>
      </div>
      <div style="font-size:.78rem;color:var(--muted)">${(q.stimulus||'').slice(0,160)}${(q.stimulus||'').length>160?'…':''}</div>
    </div>`;
  }).join('');
}

async function saveImported() {
  const qs = state.importedQuestions;
  if (!qs.length) return;
  const result = await fetch('/api/questions/bulk',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(qs)}).then(r=>r.json());
  const data = await fetch('/api/data').then(r=>r.json());
  state.questions = data.questions;
  ['import-status','paste-status','fetch-status'].forEach(id => {
    const el = document.getElementById(id);
    if (el) { el.textContent=`Saved: ${result.added} added, ${result.updated} updated.`; el.style.color='var(--green)'; }
  });
  clearImport(); renderBank();
}

function clearImport() {
  state.importedQuestions = [];
  document.getElementById('import-review')?.classList.add('hidden');
  const list = document.getElementById('import-list');
  if (list) list.innerHTML = '';
}

document.addEventListener('DOMContentLoaded', boot);

// ── Theme toggle ──────────────────────────────────────────────
(function() {
  const btn = document.getElementById('theme-toggle');
  if (!btn) return;

  function currentTheme() {
    return document.documentElement.getAttribute('data-theme') ||
      (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  }

  function applyTheme(theme) {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('theme', theme);
    btn.textContent = theme === 'dark' ? '☀️' : '🌙';
    btn.title = theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode';
  }

  // Set initial icon
  applyTheme(currentTheme());

  btn.addEventListener('click', () => {
    applyTheme(currentTheme() === 'dark' ? 'light' : 'dark');
  });
})();
