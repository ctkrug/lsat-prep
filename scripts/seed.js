#!/usr/bin/env node
/**
 * LSAT Question Seeder
 * Fetches official free questions from:
 *   1. LSAC's public sample question pages (no login)
 *   2. LSAC Disclosed Test PDFs (free, no login)
 *
 * Run: node scripts/seed.js
 */

const fs   = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const DATA_FILE    = path.join(__dirname, '..', 'data', 'questions.json');
const SCRIPTS_DIR  = __dirname;
const PARSER       = path.join(SCRIPTS_DIR, 'parse_disclosed.py');

// Free LSAC Disclosed Test PDFs — publicly downloadable, no login needed
const DISCLOSED_PDFS = [
  { url: 'https://www.lsac.org/document-library/909', label: 'April 2025 LSAT',    year: '2024-25' },
  { url: 'https://www.lsac.org/document-library/804', label: 'February 2024 LSAT', year: '2023-24' },
  { url: 'https://www.lsac.org/document-library/810', label: 'January 2023 LSAT',  year: '2022-23' },
];

const LSAC_SAMPLE_PAGES = [
  { url: 'https://www.lsac.org/lsat/taking-lsat/test-format/logical-reasoning/logical-reasoning-sample-questions', section: 'LR', label: 'LSAC Sample Questions', idPrefix: 'lsac-sample-lr' },
  { url: 'https://www.lsac.org/lsat/taking-lsat/test-format/reading-comprehension/reading-comprehension-sample-questions', section: 'RC', label: 'LSAC Sample Questions', idPrefix: 'lsac-sample-rc' },
];

// ── Helpers ───────────────────────────────────────────────────

function clean(s) {
  return s
    .replace(/&nbsp;/g,' ').replace(/&#39;/g,"'").replace(/&amp;/g,'&')
    .replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"')
    .replace(/&#\d+;/g,' ').replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').trim();
}

function extractCorrectAnswer(expHtml) {
  if (!expHtml) return null;
  const t = clean(expHtml);
  const patterns = [
    /[Cc]orrect (?:response|answer) is \(?([A-E])\)?/,
    /[Rr]esponse \(?([A-E])\)? is (?:the )?correct/,
    /[Cc]hoice \(?([A-E])\)? is (?:the )?correct/,
    /\(?([A-E])\)? is the correct (?:response|answer)/,
  ];
  for (const p of patterns) { const m = t.match(p); if (m) return m[1]; }
  return null;
}

function detectType(stem, section) {
  if (!stem) return null;
  const s = stem.toLowerCase();
  if (section === 'RC') {
    if (/primary purpose|main point|main idea|primarily concerned/.test(s)) return 'Main Point';
    if (/according to|passage states|explicitly|passage indicates|author mention/.test(s)) return 'Detail';
    if (/infer|most strongly supported|most reasonably|best supported|would most likely agree/.test(s)) return 'Inference';
    if (/author.{0,20}(attitude|view|thinks?|believes?|agrees?|holds?)/.test(s)) return 'Author Perspective / Attitude';
    if (/most analogous|most similar/.test(s)) return 'Analogy';
    if (/organiz|structur|passage proceed/.test(s)) return 'Organization / Structure';
    if (/evaluate|assess|help determine/.test(s)) return 'Evaluate';
    return 'Inference';
  }
  if (/parallel.{0,10}flaw|same flaw/.test(s)) return 'Parallel Flaw';
  if (/parallel|same (?:pattern|method|reasoning)/.test(s)) return 'Parallel Reasoning';
  if (/help.{0,15}explain|resolv|paradox|apparent discrepancy/.test(s)) return 'Paradox / Explain';
  if (/cannot be true|impossible|must be false/.test(s)) return 'Cannot Be True';
  if (/point.{0,5}(?:at issue|of disagreement)|disagre/.test(s)) return 'Point at Issue';
  if (/(?:both|they) (?:agree|would agree)/.test(s)) return 'Point of Agreement';
  if (/main.{0,10}(?:conclusion|point)|best states the.*conclusion/.test(s)) return 'Main Point';
  if (/(?:required|necessary).{0,30}assumption|assumption.{0,30}(?:required|necessary)/.test(s)) return 'Necessary Assumption';
  if (/follows logically if which|assumption.{0,20}conclusion drawn/.test(s)) return 'Sufficient Assumption';
  if (/most (?:strengthen|support|bolster)/.test(s)) return 'Strengthen';
  if (/most (?:weaken|undermine|damage|challenge)/.test(s)) return 'Weaken';
  if (/flaw|error.{0,15}reasoning|vulnerable to criticism|reasoning is flawed/.test(s)) return 'Flaw';
  if (/most help.{0,15}evaluat|assess the (?:argument|reasoning)/.test(s)) return 'Evaluate';
  if (/illustrat.{0,15}principle|conforms?.{0,15}principle|most helps? to justify/.test(s)) return 'Principle (Apply)';
  if (/principle/.test(s)) return 'Principle (Identify)';
  if (/must be true|properly concluded|properly inferred|can be properly/.test(s)) return 'Must Be True';
  if (/most strongly supported|best supported/.test(s)) return 'Must Be True';
  return null;
}

function splitStimulusStem(text) {
  const stems = ['Which one of the following','Which of the following','The argument','The author','The reasoning',
    'If the above','It can be inferred','The main point','The conclusion','What is','The most serious',
    'The primary purpose','According to','The passage','The statements','How does','The dialogue',
    'The principle','The claim','The pattern','Each of the following'];
  const re = new RegExp('(' + stems.join('|') + ')', 'i');
  const matches = [...text.matchAll(new RegExp(re.source, 'gi'))];
  if (matches.length > 0) {
    const last = matches[matches.length - 1];
    return { stimulus: text.slice(0, last.index).trim(), stem: text.slice(last.index).trim() };
  }
  const sentences = text.split(/(?<=[.?!])\s+/);
  if (sentences.length > 1) return { stimulus: sentences.slice(0,-1).join(' ').trim(), stem: sentences[sentences.length-1].trim() };
  return { stimulus: '', stem: text.trim() };
}

// ── Parse LSAC sample HTML pages ─────────────────────────────

function parseLSACPage(html, section, label, idPrefix) {
  const questions = [];
  const now = new Date().toISOString();
  const letters = ['A','B','C','D','E'];
  const qNums = [...html.matchAll(/<h2[^>]*>Question (\d+)<\/h2>/gi)].map(m => parseInt(m[1]));

  for (let i = 0; i < qNums.length; i++) {
    const qn = qNums[i];
    const blockMatch = html.match(new RegExp(`<h2[^>]*>Question ${qn}<\\/h2>([\\s\\S]*?)(?=class="paragraph-accordion|<h2[^>]*>(?:Question|Passage)\\s+\\d+)`));
    if (!blockMatch) continue;
    const block = blockMatch[1];
    const preList = block.includes('<ol') ? block.slice(0, block.indexOf('<ol')) : block;
    const paras = (preList.match(/<p[^>]*>([\s\S]*?)<\/p>/gi)||[]).map(p=>clean(p)).filter(p=>p.length>5);
    const olMatch = block.match(/<ol[^>]*>([\s\S]*?)<\/ol>/i);
    if (!olMatch) continue;
    const items = (olMatch[1].match(/<li[^>]*>([\s\S]*?)<\/li>/gi)||[]).map(li=>clean(li)).filter(li=>li).slice(0,5);
    if (items.length < 3) continue;
    const choices = {};
    items.forEach((text,idx) => { choices[letters[idx]] = text; });
    const stem = paras[paras.length-1] || '';
    const stimulus = paras.slice(0,-1).join('\n\n');
    const expMatch = html.match(new RegExp(`Explanation for Question ${qn}([\\s\\S]{0,4000}?)(?=Explanation for Question|<\\/main>|<\\/article>)`));
    const correctAnswer = extractCorrectAnswer(expMatch ? expMatch[1] : '');
    questions.push({
      id: `${idPrefix}-q${qn}`, source: label, section,
      sectionNumber: 1, questionNumber: qn,
      type: detectType(stem, section), difficulty: null,
      stimulus, questionStem: stem, choices, correctAnswer,
      passageId: section==='RC' ? `${idPrefix}-p${Math.ceil(qn/7)}` : null,
      tags: [], addedAt: now, importedFrom: 'lsac-web',
    });
  }
  return questions;
}

// ── Download + parse disclosed test PDFs via Python ───────────

function parseDisclosedPDF(pdfPath, label) {
  try {
    const result = execSync(
      `uv run --project "${SCRIPTS_DIR}" python3 "${PARSER}" "${pdfPath}" "${label}"`,
      { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, timeout: 120000 }
    );
    return JSON.parse(result);
  } catch (err) {
    throw new Error(err.stderr || err.message);
  }
}

// ── Main ──────────────────────────────────────────────────────

function main() {
  console.log('LSAT Question Seeder\n====================\n');

  let existing = [];
  if (fs.existsSync(DATA_FILE)) existing = JSON.parse(fs.readFileSync(DATA_FILE,'utf8'));
  const existingIds = new Set(existing.map(q=>q.id));
  const allNew = [];

  // ── 1. LSAC sample question pages ─────────────────────────
  console.log('Fetching LSAC sample questions...');
  for (const src of LSAC_SAMPLE_PAGES) {
    process.stdout.write(`  ${src.section} sample page... `);
    try {
      const html = execSync(`curl -sL --max-time 20 -A "Mozilla/5.0" "${src.url}"`, {encoding:'utf8',maxBuffer:10*1024*1024});
      const parsed = parseLSACPage(html, src.section, src.label, src.idPrefix);
      const newOnes = parsed.filter(q => !existingIds.has(q.id));
      allNew.push(...newOnes);
      newOnes.forEach(q => existingIds.add(q.id));
      console.log(`${parsed.length} questions (${newOnes.length} new)`);
    } catch (err) { console.log(`FAILED: ${err.message}`); }
  }

  // ── 2. Disclosed Test PDFs ─────────────────────────────────
  console.log('\nDownloading + parsing Disclosed Test PDFs...');
  const tmpDir = '/tmp/lsac-pdfs';
  if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir);

  for (const src of DISCLOSED_PDFS) {
    process.stdout.write(`  ${src.label}... `);
    try {
      const pdfPath = path.join(tmpDir, `lsac-${src.year}.pdf`);
      if (!fs.existsSync(pdfPath)) {
        execSync(`curl -sL --max-time 30 -A "Mozilla/5.0" -o "${pdfPath}" "${src.url}"`, {timeout:35000});
      }
      const parsed = parseDisclosedPDF(pdfPath, src.label);
      const newOnes = parsed.filter(q => !existingIds.has(q.id));
      allNew.push(...newOnes);
      newOnes.forEach(q => existingIds.add(q.id));
      console.log(`${parsed.length} questions (${newOnes.length} new)`);
    } catch (err) { console.log(`FAILED: ${err.message.slice(0,120)}`); }
  }

  if (!allNew.length) {
    console.log('\nNo new questions to add. Database has', existing.length, 'questions.');
    return;
  }

  const combined = [...existing, ...allNew];
  fs.writeFileSync(DATA_FILE, JSON.stringify(combined, null, 2));

  console.log(`\n✓ Added ${allNew.length} questions (${combined.length} total)\n`);
  const bySection = {};
  for (const q of combined) { bySection[q.section]=(bySection[q.section]||0)+1; }
  Object.entries(bySection).forEach(([s,n]) => console.log(`  ${s}: ${n}`));

  const noAnswer = combined.filter(q=>!q.correctAnswer).length;
  const noType   = combined.filter(q=>!q.type).length;
  if (noAnswer) console.log(`\n⚠  ${noAnswer} questions missing correct answer`);
  if (noType)   console.log(`⚠  ${noType} questions missing type`);
  console.log('\nDone! Run: node server.js  then open http://localhost:3000');
}

main();
