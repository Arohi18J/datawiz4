# Test scenario: Acme Corp grades

Acme sends 6 grade records from its legacy system. Its columns use its own names (Designation Code, Set, From…), its status is Y/N instead of Oracle's A/I, and the file has mistakes. You prepare the data, send the error report back, load the corrected file into HDL and reconcile it with Oracle's results.

Made-up test data only. Do not approve sending it to the TEST pod.

| File | What it is |
|---|---|
| 1-test-grade-template.csv | The Grade template definition (6 fields) |
| 2-acme-grades.csv | The client's first file, with planted mistakes |
| 3-acme-grades-corrected.csv | The file after the client fixed it |
| 4-oracle-results.csv | What Oracle holds after the load (G105 is missing) |

Planted in file 2: G102 has no Set (the template default fills COMMON), G103 has no name, G104 ends before it starts, G105 has status "Maybe" (no mapping), and G101 appears twice.

## Part 1: Configuration (once)

1. Configuration → Template Definition → Import templates. File 1, template name `Test Grade`, business object `Grade`, Import. Open it: 6 fields, GradeCode is the key, SetCode defaults to COMMON.
2. Configuration → Cross Reference → Generic → Add: Xlookup `Status`, Legacy code `Y`, Oracle code `A`. Again for `N` → `I`.
3. Configuration → Validation Rules → New rule, template Test Grade:
   - `End after start`: Date comparison, Field EffectiveEndDate, Column1 `EffectiveEndDate`, condition `>=`, Column2 `{EffectiveStartDate}`, message `End Date cannot be before Start Date.`
   - `Duplicate grade`: Duplicate record, Field GradeCode, Column1 `GradeCode`, message `Duplicate row detected.`
4. Configuration → Transformation Rules → New rule, template Test Grade: `Status mapping`, Field ActiveStatus, Cross-reference lookup, Value `Status`. Save, then Activate (nothing changes data until it is active).

## Part 2: First file

5. Configured migration → business object Grade, template Test Grade, file 2, name `Acme grades wave 1`, Upload and start.
6. Data preview: the 6 rows as sent. Mapping: ActiveStatus is Suggested; the other five are Needs Review because the names differ. Pick Designation Code → GradeCode, Designation Name → GradeName, Set → SetCode, From → EffectiveStartDate, To → EffectiveEndDate, Use this mapping. Notes is ignored.
7. Approve mapping (save it as `Acme grades` to reuse it).
8. Pre-validate: 4 errors, 1 warning.
9. Apply approved transformations: 6 values changed (5 statuses, 1 SetCode), 1 value without a mapping (Maybe, kept as it is). Result: 1 valid record (G102), 5 with errors.
10. Validation results: rows 2 and 7 duplicate, row 4 GradeName is required, row 5 end before start, row 6 ActiveStatus "Maybe" is too long (not mapped). Click a row number for its details; filter by Error; download the CSV to send to the client.
    Transformation log tab: before/after for every change. Missing cross references tab: Maybe.

## Part 3: Corrected file

11. On the component card: Upload corrected file → file 3. It becomes version 2; version 1 stays unchanged; the mapping is kept.
12. Pre-validate, then Apply approved transformations: 0 errors, 5 valid.
13. Generate HDL: 5 records in Grade.dat. Download the ZIP or Grade.dat: METADATA line, then 5 MERGE lines with COMMON, A and I filled in.
14. Load to Oracle: stop here. Do not approve sending this test data.

## Part 4: Reconciliation

15. Reconciliation & reports → Source-to-target reconciliation (#/recon). Template Test Grade, source file 3, Oracle results file 4, Reconcile.
16. Result: 5 source, 4 target, 4 matched, 1 missing (G105), 80%. Download the missing records; it appears in the history.

Optional: Configuration home → Export configuration, to see that the file holds the template, rules and mappings but no connection or client records.
