#!/usr/bin/env python3
"""
LSAT PrepTest PDF Parser
Extracts LR and RC questions from official LSAC PrepTest PDFs.

Usage:
    uv run --project /path/to/scripts python parse_preptest.py <preptest.pdf> [answers.pdf]

Outputs JSON array of question objects to stdout.

Notes:
- LSAC PrepTest PDFs have consistent structure; this parser handles PT 36+
- RC passages use two-column layout; LR is single column
- Correct answers must come from the answer key (separate file or provided in some bundles)
- If no answer key provided, correctAnswer will be null — fill in manually in the review UI
"""

import sys
import re
import json
import os

try:
    import pdfplumber
except ImportError:
    print(json.dumps({"error": "pdfplumber not installed. Run: uv run --project scripts python scripts/parse_preptest.py"}))
    sys.exit(1)


# ── Helpers ────────────────────────────────────────────────

def clean(text):
    if not text:
        return ''
    # Normalize whitespace
    text = re.sub(r'\n{3,}', '\n\n', text)
    text = re.sub(r'[ \t]+', ' ', text)
    return text.strip()


def extract_text_from_pdf(path):
    """Extract all text from PDF, page by page."""
    pages = []
    with pdfplumber.open(path) as pdf:
        for i, page in enumerate(pdf.pages):
            # Try to get words with positions for two-column detection
            words = page.extract_words(x_tolerance=3, y_tolerance=3)
            text = page.extract_text(x_tolerance=3, y_tolerance=3) or ''
            pages.append({'text': text, 'words': words, 'number': i + 1})
    return pages


def detect_section_type(text):
    """Detect if a page belongs to LR or RC section."""
    upper = text.upper()
    if 'READING COMPREHENSION' in upper:
        return 'RC'
    if 'LOGICAL REASONING' in upper:
        return 'LR'
    return None


def find_section_boundaries(pages):
    """
    Find page ranges for each section.
    Returns list of dicts: {type, start_page, end_page}
    """
    sections = []
    current_type = None
    start = 0

    for i, page in enumerate(pages):
        t = detect_section_type(page['text'])
        if t and t != current_type:
            if current_type:
                sections.append({'type': current_type, 'start': start, 'end': i - 1})
            current_type = t
            start = i

    if current_type:
        sections.append({'type': current_type, 'start': start, 'end': len(pages) - 1})

    return sections


# ── LR Parser ──────────────────────────────────────────────

def parse_lr_section(pages, source, section_num):
    """Parse a Logical Reasoning section from its pages."""
    full_text = '\n'.join(p['text'] for p in pages)
    questions = split_into_questions(full_text)
    result = []

    for i, qtext in enumerate(questions):
        q = parse_lr_question(qtext, source, section_num, i + 1)
        if q:
            result.append(q)

    return result


def split_into_questions(text):
    """Split full section text into individual question blocks."""
    # Questions start with a number followed by a period at the start of a line
    pattern = re.compile(r'(?m)^\s*(\d{1,2})\.\s')
    matches = list(pattern.finditer(text))

    if not matches:
        return []

    chunks = []
    for i, m in enumerate(matches):
        start = m.start()
        end = matches[i + 1].start() if i + 1 < len(matches) else len(text)
        chunks.append(text[start:end].strip())

    return chunks


def parse_lr_question(text, source, section_num, q_num):
    """Parse a single LR question block into a question object."""
    # Split on answer choices — pattern: (A) or A.
    choice_pattern = re.compile(r'(?m)^\s*\(([A-E])\)\s+')
    choice_matches = list(choice_pattern.finditer(text))

    if len(choice_matches) < 3:
        return None  # not enough choices, skip

    # Text before first choice = stimulus + stem
    pre_choice = text[:choice_matches[0].start()].strip()

    # Split stimulus and stem: stem typically ends with '?' or starts with "Which"/"The"
    stimulus, stem = split_stimulus_and_stem(pre_choice)

    # Extract choices
    choices = {}
    for i, m in enumerate(choice_matches):
        letter = m.group(1)
        end = choice_matches[i + 1].start() if i + 1 < len(choice_matches) else len(text)
        choice_text = text[m.end():end].strip()
        choices[letter] = clean(choice_text)

    # Build question number from text
    num_match = re.match(r'^\s*(\d+)\.', text)
    actual_num = int(num_match.group(1)) if num_match else q_num

    pt_clean = source.lower().replace(' ', '').replace('-', '')
    qid = f"{pt_clean}-lr{section_num}-q{actual_num}"

    return {
        'id': qid,
        'source': source,
        'section': 'LR',
        'sectionNumber': section_num,
        'questionNumber': actual_num,
        'type': None,
        'difficulty': None,
        'stimulus': clean(stimulus),
        'questionStem': clean(stem),
        'choices': choices,
        'correctAnswer': None,
        'passageId': None,
        'tags': [],
        'addedAt': None,
        'importedFrom': 'pdf',
    }


def split_stimulus_and_stem(text):
    """
    Heuristically split stimulus + stem block.
    The stem is typically the last sentence, often starting with:
    Which one, The argument, The author, If the, etc.
    """
    stem_starters = [
        r'Which one of the following',
        r'The argument',
        r'The author',
        r'The reasoning',
        r'If the',
        r'It can be inferred',
        r'Which of the following',
        r'The main point',
        r'The conclusion',
        r'What is the',
        r'The most serious flaw',
        r'Which pattern',
        r'The statements above',
    ]
    pattern = re.compile('(' + '|'.join(stem_starters) + ')', re.IGNORECASE)

    # Find last occurrence of a stem starter
    matches = list(pattern.finditer(text))
    if matches:
        last = matches[-1]
        stimulus = text[:last.start()].strip()
        stem = text[last.start():].strip()
        return stimulus, stem

    # Fallback: last sentence is stem
    sentences = re.split(r'(?<=[.?!])\s+', text.strip())
    if len(sentences) > 1:
        return ' '.join(sentences[:-1]).strip(), sentences[-1].strip()

    return text.strip(), ''


# ── RC Parser ──────────────────────────────────────────────

def parse_rc_section(pages, source, section_num):
    """Parse a Reading Comprehension section."""
    full_text = '\n'.join(p['text'] for p in pages)
    questions = split_into_questions(full_text)
    result = []

    # RC passages: group questions by passage (typically groups of 5-8)
    passage_num = 0
    last_q_num = 0
    for i, qtext in enumerate(questions):
        num_match = re.match(r'^\s*(\d+)\.', qtext)
        actual_num = int(num_match.group(1)) if num_match else i + 1
        # New passage detection: question numbers reset or large gap suggests passage change
        if i == 0 or actual_num < last_q_num or (actual_num - last_q_num > 5):
            passage_num += 1
        last_q_num = actual_num

        q = parse_lr_question(qtext, source, section_num, actual_num)
        if q:
            q['section'] = 'RC'
            q['id'] = q['id'].replace('-lr', '-rc')
            pt_clean = source.lower().replace(' ', '').replace('-', '')
            q['passageId'] = f"{pt_clean}-rc-p{passage_num}"
            result.append(q)

    return result


# ── Answer Key Parser ──────────────────────────────────────

def parse_answer_key(path):
    """
    Parse an answer key PDF or extract inline answer key.
    Returns dict: {section_label: [A, B, C, ...]}
    Format varies; this handles common LSAC answer key layouts.
    """
    answers = {}
    try:
        with pdfplumber.open(path) as pdf:
            for page in pdf.pages:
                text = page.extract_text() or ''
                # Look for patterns like: 1. A  2. B  3. C or Section I: 1-A 2-B
                # Pattern: digit(s) followed by A/B/C/D/E
                pairs = re.findall(r'(\d{1,2})\s*[.\-:]\s*([A-E])', text)
                for q_num, answer in pairs:
                    answers[int(q_num)] = answer
    except Exception:
        pass
    return answers


# ── Main ───────────────────────────────────────────────────

def main():
    if len(sys.argv) < 2:
        print(json.dumps({'error': 'Usage: parse_preptest.py <preptest.pdf> [answers.pdf]'}), file=sys.stderr)
        sys.exit(1)

    pdf_path = sys.argv[1]
    answer_key_path = sys.argv[2] if len(sys.argv) > 2 else None

    if not os.path.exists(pdf_path):
        print(json.dumps({'error': f'File not found: {pdf_path}'}), file=sys.stderr)
        sys.exit(1)

    # Infer source name from filename
    filename = os.path.basename(pdf_path)
    name_match = re.search(r'(?:pt|preptest|prep.?test)\s*(\d+)', filename, re.IGNORECASE)
    source = f"PrepTest {name_match.group(1)}" if name_match else filename.replace('.pdf', '')

    pages = extract_text_from_pdf(pdf_path)

    # Find sections
    sections = find_section_boundaries(pages)

    all_questions = []
    lr_count = 0
    rc_count = 0

    for sec in sections:
        sec_pages = pages[sec['start']:sec['end'] + 1]
        if sec['type'] == 'LR':
            lr_count += 1
            qs = parse_lr_section(sec_pages, source, lr_count)
            all_questions.extend(qs)
        elif sec['type'] == 'RC':
            rc_count += 1
            qs = parse_rc_section(sec_pages, source, rc_count)
            all_questions.extend(qs)

    # Apply answer key if provided
    if answer_key_path and os.path.exists(answer_key_path):
        key = parse_answer_key(answer_key_path)
        for q in all_questions:
            if q['questionNumber'] in key:
                q['correctAnswer'] = key[q['questionNumber']]

    # Set addedAt timestamps
    from datetime import datetime, timezone
    now = datetime.now(timezone.utc).isoformat()
    for q in all_questions:
        q['addedAt'] = now

    print(json.dumps(all_questions, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
