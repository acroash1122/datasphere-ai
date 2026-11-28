# SDD update kit (plan step 7.3)

Replacement text for the SDD Word document. Refreshed against the current working
tree on 16–17 October 2026, including measured test counts, the direct model baseline
and the final complete 50-question pipeline evaluation (74% execution accuracy).
The source SDD PDF is not modified by this kit.

| File | What it is |
|---|---|
| [SDD_ALIGNMENT.md](SDD_ALIGNMENT.md) | The plan's SDD alignment checklist (items A to L) plus further contradictions found (M). Each entry gives the SDD location, the problem, the replacement text and the code it was checked against. |
| [SDD_4_2_RESULTS.md](SDD_4_2_RESULTS.md) | A full replacement for Section 4.2 (Training Results & Model Evaluation) with the real training run and the real pipeline evaluation. |
| [SDD_CHAPTER5_TESTS.md](SDD_CHAPTER5_TESTS.md) | Chapter 5 replacement: 922 passing tests in four suites, with real/mocked boundaries and fresh-clone skip limitations. |
| [fig_loss_curve.png](fig_loss_curve.png) | Figure 4.1: training and evaluation loss (300 dpi, white background). |
| [make_loss_curve.py](make_loss_curve.py) | Regenerates the figure from `ai-pipeline/output/checkpoint-875/trainer_state.json`: `ai-pipeline/venv/Scripts/python.exe docs/sdd/make_loss_curve.py` (needs matplotlib, installed in that venv). |

## What to paste where

Work through the SDD from front to back:

| SDD place (printed page) | Take the text from |
|---|---|
| Cover, certificate, acknowledgement (i to v) | ALIGNMENT L2, L3, L4 |
| Abbreviations (vi) | ALIGNMENT L1 |
| Abstract (iv), 1.1 (5), 1.4 (6) | ALIGNMENT A1, A2 |
| 1.6.1 L-3, L-6 (10) | ALIGNMENT C5 (L-3), A3 (L-6) |
| 1.9 Table 1.2 (14) | ALIGNMENT I1 |
| 1.11 Cybersecurity row (17) | ALIGNMENT B1 |
| 2.1 User classes (18) | ALIGNMENT A4 |
| 2.2 OE-4, OE-6 (19) | ALIGNMENT C5, J2 |
| 2.3 CON-5, CON-6, CON-7, CON-8 (20) | ALIGNMENT B2, A5, C5 |
| 2.4 use case captions (21 to 23) | ALIGNMENT A6 (the diagrams must be redrawn) |
| 2.7 / 2.8: SEC-3, USE-1, INT-2, UI-2, UI-3, SI-6, CI-2, CI-5 (62 to 65) | ALIGNMENT A7, C5, M8 |
| 3.1.1.3, 3.1.1.4, 3.1.1.5 (67 to 68) | ALIGNMENT C4, B3, A8 |
| 3.1.2 (68) | ALIGNMENT H1 |
| Table 3.1 (71), 3.3.2 (74), 3.3.4 (74) | ALIGNMENT M2, K1, C5 |
| 3.5.1, 3.5.2, 3.5.3.2.4 (85 to 88) | ALIGNMENT A9, M3, B3 |
| Chapter 4 intro (89) | ALIGNMENT M1 |
| 4.1.1 steps 4 to 6 (92 to 94) | ALIGNMENT M4, C3, J1 |
| Algorithms 3 to 12 (95 to 100) | ALIGNMENT B4, B5, M7 (5, 11), C1 (6), C2 (7), D1 (8), E1 (9), F1 (10), G1 (12) |
| AI/ML and cybersecurity summary tables (100 to 101) | ALIGNMENT C3, B7, M4 |
| **4.2 (101 to 105), whole section** | **SDD_4_2_RESULTS.md** |
| 4.3.1, 4.3.2, 4.3.4, 4.3.5, 4.3.6, 4.3.8, 4.3.9 (106 to 108) | ALIGNMENT M5, A10, B6, D2, M6, G2, B7 |
| 4.4 APIs/SDKs table (108 to 111) | ALIGNMENT I2 |
| 4.6 Deployment (115) | ALIGNMENT J3 |
| **Chapter 5 (116 to 141), whole chapter** | **SDD_CHAPTER5_TESTS.md** |
| 6.1 Conclusion, 6.2 Future Work (142 to 143) | ALIGNMENT M10, I3 |

## Decisions for you before pasting

1. **Supervisor's name and title** (ALIGNMENT L2): the SDD has "Mr.", "Dr." and "Sir",
   and "Ahmad" and "Ahmed". The kit assumes "Dr. Tanveer Ahmad".
2. **Deployment plan** (ALIGNMENT J): the kit keeps the AWS EC2 single-server plan from
   4.6 and marks it as post-60%. Change it if your supervisor prefers another host.
3. **KPIs the results do not meet** (ALIGNMENT M9): keep them as targets (the new 4.2
   says so) or lower them.
4. **Figure numbers**: Section 4.5 already uses Figures 4.1 to 4.7; renumber either the
   screenshots or the new loss-curve figure (see SDD_4_2_RESULTS.md).
5. **Re-run the tests before pasting Chapter 5** with root `npm.cmd run verify` if code
   changes after the 16 October run. Keep its pytest skip summary.
