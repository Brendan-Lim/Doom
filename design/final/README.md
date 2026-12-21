# Doom site · final design (21 Dec 2026)
Open `site/index.html`. Night colourway with Morning's layout, chosen by the owner from `../looks-r5`.
- `index.html`: one-screen home; header opens Problem, How it works, Proof, Safety.
- `run.html`: replay of the real recorded run (runs/daytona-qwen-1606). `report.html`: its proof report.
- `assets/sprites.js`, `assets/stampede.js`: original pixel art and scene. `assets/tokens.css`: colours and type. Fonts are OFL, licences in `assets/fonts`.
Not connected: "Break my app" offers the recorded run; "Open a fix PR" and "Download report" are placeholders. How it works steps 02 and 03 describe the planned engine.
Checks: `node overflow.mjs` (text overflow, clipping and overlap: 22 pages and run stages at 14 widths) and `node ~/.agents/skills/hackathon-demo-website/scripts/pipeline.mjs site.json --only check`. Not tested: Safari, real phones, screen readers.
