# Handwriting eval samples (Stage 7, gate G5)

The Stage 7 handwriting accuracy eval is **BLOCKED/PARTIAL** until real
samples with ground truth are provided here. No accuracy number is reported
in `qa/COPILOT_EVAL.md` for handwriting until then — synthetic strokes are
not a substitute for real handwriting.

To unblock, add at least 10 samples. Each sample is a pair of files with the
same basename:

- `<name>.png` — a picture of handwritten text/equations on whiteboard ink
  (export PNG from the board, or a photo/screenshot of handwriting placed on
  a board), and
- `<name>.txt` — the exact ground-truth transcription of what is written.

Suggested mix: 4 plain English lines, 3 math expressions (equations,
fractions, exponents), 2 mixed/underscored words, 1 messy or rushed sample.

File naming: `hw-01.png` + `hw-01.txt`, `hw-02.png` + `hw-02.txt`, ...

Once samples exist, the eval runs each image through the vision
transcription path (`transcribeBlocks` with the real model), loads any
cached correction, and scores exact-match rate plus character error rate
against the `.txt` ground truth. Results land in `qa/COPILOT_EVAL.md`.
