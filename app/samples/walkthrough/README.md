# Walkthrough samples (made-up data only)

Every person, grade, code and value here is invented. The files were made by DataWiz itself against the **practice Oracle** on this computer; nothing was sent to a real Oracle instance. Do not load them into one.

| File | What it shows |
|---|---|
| `0-flexfields-to-import.csv`, `0-value-sets-to-import.csv` | The two import files for Set up > Flexfields and Set up > Import from Oracle |
| `1-grade-with-flexfields.xlsx`, `.Grade.dat` | Grades with a global and two context-sensitive flexfield segments, and the HDL file made from them |
| `2-worker-multiple-assignments.xlsx`, `.Worker.dat` | A person with two assignments, each with its own work terms |
| `3-worker-effective-dated.xlsx`, `.Worker.dat` | Four dated rows of one assignment, two of them on the same day |
| `4-invalid-lookups.xlsx`, `.validation-report.xlsx`, `.error-report.xlsx` | Codes Oracle does not have: reported with a suggestion, never replaced |
| `5-ten-people.xlsx`, `.first-load.Worker.dat`, `.only-the-two-refused.Worker.dat`, `.error-report.xlsx`, `.transformation-report.xlsx` | Ten sent, two refused; the next file carries only those two |
| `6-field-level-reconciliation.report.xlsx` | The reconciliation of sample 1: one value was changed in the practice Oracle, so 4 loaded, 3 match, 1 differs |
| `7-approved-cross-reference.xlsx`, `.transformation-report.xlsx` | An approved mapping (Female becomes F) with its approval, and one still waiting, which changes nothing |
| `8-delete-two-grades.csv` | A delete file: only what identifies each grade |

