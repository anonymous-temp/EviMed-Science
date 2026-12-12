Answers of DeepSeek's OCR tool (`POST https://api.deepseek.com/v1/tools/ocr`, multipart `file` + `purpose`), recorded
2026-12-12 from the production host with the platform's key, for small generated documents: a two-page clinical trial
summary as PDF and as DOCX (a heading, two paragraphs and a 4×3 table on page 1, a heading and two paragraphs on page 2),
one slide, and a PNG of a lab report line. What they show:

- `text_recognition` gives Markdown (`##` headings, tables as `<table border=1>` HTML, symbols as LaTeX such as `$\mu$`),
  page by page in `pages[].text`; it normalises some characters (an en dash becomes a hyphen, the space between Chinese
  and digits goes).
- `rich_layout_recognition` prefixes each block with `<｜ref｜>kind<｜/ref｜><｜box｜>[[x1,y1,x2,y2]]<｜/box｜>`
  (0–1000 coordinates).
- For the DOCX, `text_recognition` (DeepSeek's direct extraction for Word files without images) returned page 2 empty:
  the discussion and the reference were lost (`docx-text-recognition-lost-page.json`); `rich_layout_recognition` of the
  same file returned both pages (`docx-rich-layout-recognition.json`).
