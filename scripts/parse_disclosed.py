#!/usr/bin/env python3
"""
parse_disclosed.py  —  Parser for LSAC Disclosed Test PDFs
Usage: python3 parse_disclosed.py <pdf_path> <label>
Outputs JSON array of question objects to stdout.

PDF layout (April 2025):
  - Pages with "Time—35" mark section starts (LR1, LR2, RC)
  - Each page uses a two-column layout (x < COL_SPLIT = left, x >= right)
  - Questions read: left col top→bottom, then right col top→bottom, per page
  - Answer key is on the last 2-3 pages

OCR notes:
  - Letters may be doubled: "LLooggiiccaall" → "Logical"
    Fix: dedup LETTERS only (not digits — "11." should stay "11.")
  - Answer key may show "1 E" for Q11 (leading digit dropped)
    Fix: sequential tracking in answer key parser
"""

import sys
import re
import json
from datetime import datetime, timezone

try:
    import pdfplumber
except ImportError:
    sys.exit('pdfplumber not installed. Run: uv run --project scripts python3 parse_disclosed.py ...')


# ── Character deduplication ────────────────────────────────────────────────────

def dedup(text):
    """Fix doubled OCR characters (letters only): "LLooggiiccaall" → "Logical".
    Does NOT dedup digits so "11." stays "11." not "1.".
    """
    result = []
    i = 0
    while i < len(text):
        ch = text[i]
        if ch.isalpha() and i + 1 < len(text) and text[i+1] == ch:
            result.append(ch)
            i += 2
        else:
            result.append(ch)
            i += 1
    return ''.join(result)


def clean_text(s):
    return re.sub(r'[ \t]+', ' ', s).strip()


# ── Question type detection ────────────────────────────────────────────────────

def detect_type(stem, section):
    if not stem:
        return None
    s = stem.lower()
    if section == 'RC':
        if re.search(r'primary purpose|main point|main idea|primarily concerned', s): return 'Main Point'
        if re.search(r'according to|passage states|explicitly|passage indicates|author mention', s): return 'Detail'
        if re.search(r'infer|most strongly supported|most reasonably|best supported|would most likely agree', s): return 'Inference'
        if re.search(r'author.{0,20}(attitude|view|thinks?|believes?|agrees?|holds?)', s): return 'Author Perspective / Attitude'
        if re.search(r'most analogous|most similar', s): return 'Analogy'
        if re.search(r'organiz|structur|passage proceed', s): return 'Organization / Structure'
        if re.search(r'evaluate|assess|help determine', s): return 'Evaluate'
        return 'Inference'
    # LR
    if re.search(r'parallel.{0,10}flaw|same flaw', s): return 'Parallel Flaw'
    if re.search(r'parallel|same (?:pattern|method|reasoning)', s): return 'Parallel Reasoning'
    if re.search(r'help.{0,15}explain|resolv|paradox|apparent discrepancy', s): return 'Paradox / Explain'
    if re.search(r'cannot be true|impossible|must be false', s): return 'Cannot Be True'
    if re.search(r'point.{0,5}(?:at issue|of disagreement)|disagre', s): return 'Point at Issue'
    if re.search(r'(?:both|they) (?:agree|would agree)', s): return 'Point of Agreement'
    if re.search(r'main.{0,10}(?:conclusion|point)|best states the.*conclusion', s): return 'Main Point'
    if re.search(r'(?:required|necessary).{0,30}assumption|assumption.{0,30}(?:required|necessary)', s): return 'Necessary Assumption'
    if re.search(r'follows logically if which|assumption.{0,20}conclusion drawn', s): return 'Sufficient Assumption'
    if re.search(r'most (?:strengthen|support|bolster)', s): return 'Strengthen'
    if re.search(r'most (?:weaken|undermine|damage|challenge)', s): return 'Weaken'
    if re.search(r'flaw|error.{0,15}reasoning|vulnerable to criticism|reasoning is flawed', s): return 'Flaw'
    if re.search(r'most help.{0,15}evaluat|assess the (?:argument|reasoning)', s): return 'Evaluate'
    if re.search(r'illustrat.{0,15}principle|conforms?.{0,15}principle|most helps? to justify', s): return 'Principle (Apply)'
    if re.search(r'principle', s): return 'Principle (Identify)'
    if re.search(r'must be true|properly concluded|properly inferred|can be properly', s): return 'Must Be True'
    if re.search(r'most strongly supported|best supported', s): return 'Must Be True'
    return None


# ── Stem splitting ─────────────────────────────────────────────────────────────

STEM_STARTERS = [
    'Which one of the following', 'Which of the following', 'The argument',
    'The author', 'The reasoning', 'If the above', 'It can be inferred',
    'The main point', 'The conclusion', 'What is', 'The most serious',
    'The primary purpose', 'According to', 'The passage', 'The statements',
    'How does', 'The dialogue', 'The principle', 'The claim', 'The pattern',
    'Each of the following',
]
_STEM_RE = re.compile('(' + '|'.join(re.escape(s) for s in STEM_STARTERS) + ')', re.IGNORECASE)

def split_stimulus_stem(text):
    matches = list(_STEM_RE.finditer(text))
    if matches:
        last = matches[-1]
        return text[:last.start()].strip(), text[last.start():].strip()
    sentences = re.split(r'(?<=[.?!])\s+', text)
    if len(sentences) > 1:
        return ' '.join(sentences[:-1]).strip(), sentences[-1].strip()
    return '', text.strip()


# ── Page text extraction ───────────────────────────────────────────────────────

COL_SPLIT_X = 310  # x boundary between left and right columns

def page_to_lines(page):
    """Extract lines from page, left column first then right column."""
    words = page.extract_words(x_tolerance=3, y_tolerance=3)
    if not words:
        return []
    left  = [w for w in words if w['x0'] < COL_SPLIT_X]
    right = [w for w in words if w['x0'] >= COL_SPLIT_X]

    def words_to_lines(wlist):
        if not wlist:
            return []
        rows = {}
        for w in wlist:
            y = round(w['top'] / 4) * 4
            rows.setdefault(y, []).append(w)
        lines = []
        for y in sorted(rows):
            row_words = sorted(rows[y], key=lambda w: w['x0'])
            lines.append(' '.join(w['text'] for w in row_words))
        return lines

    return words_to_lines(left) + words_to_lines(right)


def page_has_time35(page):
    """Return True if page contains 'Time—35' or 'Time-35' (section start marker)."""
    words = page.extract_words(x_tolerance=3, y_tolerance=3)
    bits = [dedup(w['text']) for w in words]
    joined = ' '.join(bits)
    return bool(re.search(r'Time.{0,3}35', joined))


def page_section_type(page):
    """Return 'LR', 'RC', 'AR', or None based on the running header."""
    words = page.extract_words(x_tolerance=3, y_tolerance=3)
    bits = [dedup(w['text']) for w in words[:10]]  # check first few words (header)
    joined = ''.join(bits).upper()
    if 'LOGICALREASONING' in joined or 'LOGICALL' in joined:
        return 'LR'
    if 'READINGCOMPREHENSION' in joined or 'READINGC' in joined:
        return 'RC'
    if 'ANALYTICALREASONING' in joined or 'LOGICALGAMES' in joined:
        return 'AR'
    return None


# ── Answer key parsing ─────────────────────────────────────────────────────────

def parse_answer_key(lines):
    """
    Parse answer key from last pages of PDF.

    April 2025 format:
      Single-column block for LR1:   "N X"  (N=q_num, X=answer letter)
        Q11 often appears as "1 X" (leading digit dropped by OCR)
        Q22 often appears as "2 X"
      Two-column block for LR2+RC:   "X Y"  (no question numbers, count from 1)
        Some rows have only 1 letter (for Q26-27 of RC when LR2 has 25 questions)

    Older format (Feb 2024, Jan 2023) may have 3+ columns.
    Returns dict: { (section_idx, q_num): answer_letter }
      section_idx: 0=LR1 or first LR, 1=LR2 or second LR, 2=RC
    """
    answers = {}

    in_single_col = False       # tracking "Q# Answer" rows for first section
    in_multi_col = False        # tracking paired answer rows
    single_col_is_ar = False    # True if single-col block is Analytical Reasoning (skip)
    single_col_prev = 0         # last q_num seen in single-col block
    pending_section_label = None  # label line seen just before "Question Reasoning"
    multi_col_q = 0             # current q_num in multi-col block
    multi_col_sections = []     # which section indices to assign for multi-col

    for line in lines:
        line = line.strip()
        if not line:
            continue

        # Detect "Answer Key" header
        if re.search(r'answer\s*key', line, re.IGNORECASE):
            in_single_col = True
            single_col_prev = 0
            continue

        # Track label preceding "Question Reasoning" (e.g., "Logical" or "Analytical")
        if re.search(r'^(Logical|Analytical)', line, re.IGNORECASE) and not in_multi_col:
            pending_section_label = line
            continue

        # "Question Reasoning" marks the single-col section header
        if re.search(r'Question\s+Reasoning', line, re.IGNORECASE):
            label_upper = (pending_section_label or '').upper()
            single_col_is_ar = 'ANALYTICAL' in label_upper
            pending_section_label = None
            continue

        # Detect multi-column header ("Logical ... Reading" or "Reasoning ... Comprehension" on same line)
        if re.search(r'Reasoning', line, re.IGNORECASE) and re.search(r'Comprehension', line, re.IGNORECASE):
            in_multi_col = True
            multi_col_q = 0
            # If single-col was AR (skipped), LR is the first section (idx 0), RC is second (idx 1)
            # If single-col was LR1 (counted), LR2 is idx 1, RC is idx 2
            multi_col_sections = [0, 1] if single_col_is_ar else [1, 2]
            continue

        # Single-column: "N X" rows
        if in_single_col and not in_multi_col and not single_col_is_ar:
            m = re.match(r'^(\d{1,2})\s+([A-E])\s*$', line)
            if m:
                raw_n = int(m.group(1))
                ans = m.group(2)
                # Fix OCR digit-drop for Q11, Q22
                if raw_n == 1 and single_col_prev >= 9:
                    q_num = 11
                elif raw_n == 2 and single_col_prev >= 19:
                    q_num = 22
                else:
                    q_num = raw_n
                single_col_prev = q_num
                answers[(0, q_num)] = ans
                continue
            # Bare number with no answer (placeholder row like "26" or "27")
            if re.match(r'^(\d{1,2})\s*$', line):
                continue

        # Multi-column: "X Y" or "X Y Z" rows (no question numbers)
        if in_multi_col:
            m2 = re.match(r'^([A-E])(?:\s+([A-E]))?(?:\s+([A-E]))?\s*$', line)
            if m2:
                multi_col_q += 1
                letters = [g for g in m2.groups() if g]
                if len(letters) == 1:
                    # Only one letter: beyond the shorter section (LR2 has 25 qs).
                    # Assign to the LAST section index (RC).
                    answers[(multi_col_sections[-1], multi_col_q)] = letters[0]
                else:
                    for i, ans in enumerate(letters):
                        if i < len(multi_col_sections):
                            answers[(multi_col_sections[i], multi_col_q)] = ans
                continue

    return answers


# ── Question parsing ───────────────────────────────────────────────────────────

CHOICE_RE = re.compile(r'^\(([A-E])\)\s+(.+)$')
Q_NUM_RE  = re.compile(r'^(\d{1,2})\.\s+(.+)$')

# Lines to skip (boilerplate)
SKIP_RE = re.compile(
    r'^(?:Logical Reasoning|Reading Comprehension|Analytical Reasoning|'
    r'Logic Games|Time.{0,5}35|Directions?:|'
    r'-\d+-|STOP\.|GO ON|Do not break|Do not turn)',
    re.IGNORECASE
)

def parse_questions_from_lines(lines, section, source, label, section_idx, section_number, answer_key):
    questions = []
    now = datetime.now(timezone.utc).isoformat()

    current_qnum = None
    body_lines = []
    choices = {}
    current_choice = None
    choice_text_lines = []

    def save_choice():
        if current_choice and choice_text_lines:
            choices[current_choice] = clean_text(' '.join(choice_text_lines))

    def flush_question():
        nonlocal current_qnum, body_lines, choices, current_choice, choice_text_lines
        save_choice()
        current_choice = None
        choice_text_lines = []

        if current_qnum is None or len(choices) < 3:
            current_qnum = None
            body_lines = []
            choices = {}
            return

        full_body = clean_text(' '.join(body_lines))
        stimulus, stem = split_stimulus_stem(full_body)

        correct = answer_key.get((section_idx, current_qnum))

        q_id_label = re.sub(r'[^a-z0-9]+', '-', label.lower()).strip('-')
        sec_label = f"lr{section_number}" if section == 'LR' else 'rc'
        q_id = f"{q_id_label}-{sec_label}-q{current_qnum}"

        questions.append({
            'id': q_id,
            'source': label,
            'section': section,
            'sectionNumber': section_number,
            'questionNumber': current_qnum,
            'type': detect_type(stem, section),
            'difficulty': None,
            'stimulus': stimulus,
            'questionStem': stem,
            'choices': choices.copy(),
            'correctAnswer': correct,
            'passageId': (f"{q_id_label}-rc-p{(current_qnum-1)//7+1}" if section == 'RC' else None),
            'tags': [],
            'addedAt': now,
            'importedFrom': 'lsac-pdf',
        })

        current_qnum = None
        body_lines = []
        choices = {}

    for raw_line in lines:
        line = dedup(raw_line.strip())
        if not line:
            continue

        # Skip boilerplate
        if SKIP_RE.match(line):
            continue

        # Skip page numbers like "-4-"
        if re.match(r'^-\d+-$', line):
            continue

        # New question number?
        qm = Q_NUM_RE.match(line)
        if qm:
            save_choice()
            flush_question()
            current_choice = None
            choice_text_lines = []
            current_qnum = int(qm.group(1))
            body_lines = [qm.group(2).strip()]
            continue

        if current_qnum is None:
            continue

        # Answer choice?
        cm = CHOICE_RE.match(line)
        if cm:
            save_choice()
            current_choice = cm.group(1)
            choice_text_lines = [cm.group(2).strip()]
            continue

        # Continuation line
        if current_choice:
            choice_text_lines.append(line)
        else:
            body_lines.append(line)

    # Flush last question
    save_choice()
    flush_question()

    return questions


# ── Main parser ────────────────────────────────────────────────────────────────

def parse_pdf(pdf_path, label):
    with pdfplumber.open(pdf_path) as pdf:
        num_pages = len(pdf.pages)

        # 1. Find section boundaries (pages where "Time—35" appears)
        #    Each such page starts a new section; the section type is the running header.
        section_starts = []  # list of (page_idx, section_type)

        for pn, page in enumerate(pdf.pages):
            if page_has_time35(page):
                sec_type = page_section_type(page)
                if sec_type:
                    section_starts.append((pn, sec_type))

        # Build ranges: [(sec_type, start_pn, end_pn), ...]
        sections = []
        for i, (start_pn, sec_type) in enumerate(section_starts):
            end_pn = section_starts[i+1][0] if i+1 < len(section_starts) else num_pages
            sections.append((sec_type, start_pn, end_pn))

        # 2. Parse answer key from last pages
        ak_lines = []
        for pg in pdf.pages[max(0, num_pages-4):]:
            raw_lines = page_to_lines(pg)
            for raw in raw_lines:
                ak_lines.append(dedup(raw))
        answer_key = parse_answer_key(ak_lines)

        # 3. Parse questions per section (skip AR)
        all_questions = []
        global_sec_idx = 0   # matches answer_key indices: 0=LR1, 1=LR2, 2=RC
        lr_count = 0
        rc_count = 0

        for sec_type, start_pn, end_pn in sections:
            if sec_type == 'AR':
                continue  # Logic Games — not on current LSAT

            sec_idx = global_sec_idx  # use this for answer key lookup
            global_sec_idx += 1
            if sec_type == 'LR':
                lr_count += 1
            else:
                rc_count += 1

            # Collect page lines for this section
            section_lines = []
            for pn in range(start_pn, min(end_pn, num_pages)):
                section_lines.extend(page_to_lines(pdf.pages[pn]))

            qs = parse_questions_from_lines(
                section_lines, sec_type, 'LSAC Disclosed Test', label,
                sec_idx, lr_count if sec_type == 'LR' else rc_count, answer_key
            )
            all_questions.extend(qs)

    return all_questions


# ── Entry point ────────────────────────────────────────────────────────────────

if __name__ == '__main__':
    if len(sys.argv) < 3:
        print('Usage: parse_disclosed.py <pdf_path> <label>', file=sys.stderr)
        sys.exit(1)

    pdf_path = sys.argv[1]
    label = sys.argv[2]

    try:
        questions = parse_pdf(pdf_path, label)
        print(json.dumps(questions, ensure_ascii=False))
    except Exception as e:
        import traceback
        traceback.print_exc(file=sys.stderr)
        sys.exit(f'Parse error: {e}')
