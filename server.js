const express = require('express');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const multer = require('multer');

const app = express();
const PORT = process.env.PORT || 3000;

const DATA_DIR = path.join(__dirname, 'data');
const UPLOADS_DIR = path.join(__dirname, 'uploads');

if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR);

const upload = multer({ dest: UPLOADS_DIR });

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, 'public')));

function readJSON(file) {
  const fp = path.join(DATA_DIR, file);
  if (!fs.existsSync(fp)) return file.endsWith('notes.json') ? {} : [];
  return JSON.parse(fs.readFileSync(fp, 'utf8'));
}

function writeJSON(file, data) {
  fs.writeFileSync(path.join(DATA_DIR, file), JSON.stringify(data, null, 2));
}

// GET all data in one request
app.get('/api/data', (req, res) => {
  res.json({
    questions: readJSON('questions.json'),
    sessions: readJSON('sessions.json'),
    notes: readJSON('notes.json'),
  });
});

// Add a question
app.post('/api/questions', (req, res) => {
  const questions = readJSON('questions.json');
  const q = req.body;
  if (!q.id) q.id = `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  if (!q.addedAt) q.addedAt = new Date().toISOString();
  const existing = questions.findIndex(x => x.id === q.id);
  if (existing >= 0) {
    questions[existing] = q;
  } else {
    questions.push(q);
  }
  writeJSON('questions.json', questions);
  res.json(q);
});

// Bulk add questions (import)
app.post('/api/questions/bulk', (req, res) => {
  const questions = readJSON('questions.json');
  const incoming = req.body;
  let added = 0, updated = 0;
  for (const q of incoming) {
    if (!q.id) q.id = `q-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    if (!q.addedAt) q.addedAt = new Date().toISOString();
    const idx = questions.findIndex(x => x.id === q.id);
    if (idx >= 0) { questions[idx] = q; updated++; }
    else { questions.push(q); added++; }
  }
  writeJSON('questions.json', questions);
  res.json({ added, updated });
});

// Update a question
app.put('/api/questions/:id', (req, res) => {
  const questions = readJSON('questions.json');
  const idx = questions.findIndex(q => q.id === req.params.id);
  if (idx < 0) return res.status(404).json({ error: 'Not found' });
  questions[idx] = { ...questions[idx], ...req.body };
  writeJSON('questions.json', questions);
  res.json(questions[idx]);
});

// Delete a question
app.delete('/api/questions/:id', (req, res) => {
  const questions = readJSON('questions.json');
  const filtered = questions.filter(q => q.id !== req.params.id);
  writeJSON('questions.json', filtered);
  res.json({ ok: true });
});

// Save a session
app.post('/api/sessions', (req, res) => {
  const sessions = readJSON('sessions.json');
  const s = req.body;
  if (!s.id) s.id = `session-${Date.now()}`;
  sessions.push(s);
  writeJSON('sessions.json', sessions);
  res.json(s);
});

// Save/update a note
app.put('/api/notes/:questionId', (req, res) => {
  const notes = readJSON('notes.json');
  notes[req.params.questionId] = { ...req.body, updatedAt: new Date().toISOString() };
  writeJSON('notes.json', notes);
  res.json(notes[req.params.questionId]);
});

// Fetch and parse LSAC sample questions pages (public, no login required)
app.get('/api/fetch-lsac-samples', async (req, res) => {
  const LSAC_PAGES = [
    {
      url: 'https://www.lsac.org/lsat/taking-lsat/test-format/logical-reasoning/logical-reasoning-sample-questions',
      section: 'LR',
      source: 'LSAC Sample Questions',
    },
    {
      url: 'https://www.lsac.org/lsat/taking-lsat/test-format/reading-comprehension/reading-comprehension-sample-questions',
      section: 'RC',
      source: 'LSAC Sample Questions',
    },
  ];

  const allQuestions = [];
  const errors = [];

  for (const page of LSAC_PAGES) {
    try {
      const html = execSync(
        `curl -sL --max-time 20 -A "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36" "${page.url}"`,
        { encoding: 'utf8', maxBuffer: 10 * 1024 * 1024 }
      );
      const questions = parseLSACHtml(html, page.section, page.source);
      allQuestions.push(...questions);
    } catch (err) {
      errors.push(`${page.section}: ${err.message}`);
    }
  }

  res.json({ questions: allQuestions, errors });
});

function parseLSACHtml(html, section, source) {
  // Strip HTML tags, decode entities
  const stripTags = s => s
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s{2,}/g, ' ')
    .trim();

  const text = stripTags(html);
  return parseTextQuestions(text, section, source);
}

function parseTextQuestions(text, section, source) {
  const questions = [];
  const now = new Date().toISOString();

  // Split on question number patterns: "1.", "Question 1", "1 ." at start of logical breaks
  // LSAC pages typically use patterns like:  1.  or  Question 1
  const qPattern = /(?:^|\n)\s*(?:Question\s+)?(\d{1,2})[.)]\s+/gm;
  const matches = [...text.matchAll(qPattern)];

  if (matches.length < 2) return [];

  for (let i = 0; i < matches.length; i++) {
    const start = matches[i].index + matches[i][0].length;
    const end = i + 1 < matches.length ? matches[i + 1].index : text.length;
    const block = text.slice(start, end).trim();
    const qNum = parseInt(matches[i][1]);

    const q = parseQuestionBlock(block, section, source, qNum, i);
    if (q) questions.push(q);
  }

  return questions;
}

function parseQuestionBlock(block, section, source, qNum, idx) {
  const now = new Date().toISOString();

  // Choice patterns: (A), A., (1), 1.  at start of line
  const choicePattern = /\n\s*[\((]?([A-E]|[1-5])[\).)]\s+/g;
  const choiceMatches = [...block.matchAll(choicePattern)];

  if (choiceMatches.length < 3) return null;

  const preChoices = block.slice(0, choiceMatches[0].index).trim();
  const { stimulus, stem } = splitStimulusStem(preChoices);

  const choices = {};
  const letters = ['A', 'B', 'C', 'D', 'E'];
  choiceMatches.forEach((m, ci) => {
    const letter = letters[ci] || m[1];
    const end = ci + 1 < choiceMatches.length ? choiceMatches[ci + 1].index : block.length;
    // Stop at "Correct Answer" or "Explanation" sections
    let choiceText = block.slice(m.index + m[0].length, end).trim();
    choiceText = choiceText.replace(/\s*(?:Correct Answer|Explanation|Answer)[\s\S]*/i, '').trim();
    choices[letter] = choiceText;
  });

  // Try to extract correct answer from explanation text
  let correctAnswer = null;
  const correctMatch = block.match(/[Cc]orrect [Aa]nswer[:\s]+\(?([A-E])\)?/);
  if (correctMatch) correctAnswer = correctMatch[1];

  const id = `lsac-sample-${section.toLowerCase()}-q${qNum}`;

  return {
    id,
    source,
    section,
    sectionNumber: 1,
    questionNumber: qNum,
    type: null,
    difficulty: null,
    stimulus: stimulus.slice(0, 2000),
    questionStem: stem.slice(0, 500),
    choices,
    correctAnswer,
    passageId: section === 'RC' ? `lsac-sample-rc-p${Math.ceil(qNum / 6)}` : null,
    tags: [],
    addedAt: now,
    importedFrom: 'lsac-web',
  };
}

function splitStimulusStem(text) {
  const stemStarters = [
    'Which one of the following',
    'The argument',
    'The author',
    'The reasoning',
    'If the above',
    'It can be inferred',
    'Which of the following',
    'The main point',
    'The conclusion',
    'What is the',
    'The most serious flaw',
    'Which pattern',
    'The statements',
    'The passage',
    'According to',
    'The primary purpose',
    'The author would most',
  ];
  const pattern = new RegExp('(' + stemStarters.join('|') + ')', 'i');
  const matches = [...text.matchAll(new RegExp(pattern.source, 'gi'))];
  if (matches.length > 0) {
    const last = matches[matches.length - 1];
    return { stimulus: text.slice(0, last.index).trim(), stem: text.slice(last.index).trim() };
  }
  const sentences = text.split(/(?<=[.?!])\s+/);
  if (sentences.length > 1) {
    return { stimulus: sentences.slice(0, -1).join(' ').trim(), stem: sentences[sentences.length - 1].trim() };
  }
  return { stimulus: '', stem: text.trim() };
}

// Parse pasted text — handles LawHub, LSAC, generic LSAT formats
app.post('/api/parse-paste', (req, res) => {
  const { text, section, source } = req.body;
  if (!text || text.trim().length < 20) return res.json([]);
  const questions = parseTextQuestions(text.trim(), section || 'LR', source || 'Pasted');
  res.json(questions);
});

// PDF import — shells out to Python parser
app.post('/api/import/pdf', upload.single('pdf'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  const pdfPath = req.file.path;
  const scriptPath = path.join(__dirname, 'scripts', 'parse_preptest.py');
  try {
    const result = execSync(
      `uv run --project "${path.join(__dirname, 'scripts')}" python "${scriptPath}" "${pdfPath}"`,
      { timeout: 60000, encoding: 'utf8' }
    );
    fs.unlinkSync(pdfPath);
    res.json(JSON.parse(result));
  } catch (err) {
    try { fs.unlinkSync(pdfPath); } catch {}
    res.status(500).json({ error: err.message, stderr: err.stderr });
  }
});

app.listen(PORT, () => {
  console.log(`LSAT Prep running at http://localhost:${PORT}`);
});
