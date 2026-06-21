# lsat-prep

A personal LSAT practice tracker. Upload disclosed PrepTest results, parse them into per-section /
per-question-type performance, and track score trends over time.

## Stack

- **Server:** Node.js + Express (`server.js`), file uploads via `multer`.
- **Front-end:** static `public/` (`index.html`, `app.js`, `styles.css`).
- **Parsers:** Python in `scripts/` (`parse_preptest.py`, `parse_disclosed.py`) to extract answers/sections
  from disclosed PrepTest files; `seed.js` seeds initial data.
- Data persisted as JSON under `data/`.

## Run

```bash
npm install
npm start          # serves on http://localhost:3000 (or $PORT)
```

Then open the app, upload a PrepTest, and review the breakdown (Logical Reasoning, Reading Comprehension,
section timing, and scaled-score estimate).

## Why

Built to track LSAT prep with more granularity than a spreadsheet — surfacing weak question types and
score trajectory across practice tests.
