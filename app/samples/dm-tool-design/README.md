# The ten pages, with the design workbook's own example

Made-up grades. Open **Set up**: the ten pages are listed there in order, each with a **View** link. Don't send this data to a real Oracle environment.

| Page | What to do | File |
|---|---|---|
| 1 Template Page | Open "Optional: import templates from a file" and import the .zip. Grade comes with Grade Step and Grade Legislative under it. | `1-template-repository.zip` (or `1-grade-template.csv` for Grade alone) |
| 2 Cross Reference page | Upload one file in Section A and one in Section B. | `2-cross-reference-action-reason.csv`, `2-cross-reference-generic.csv` |
| 3 Import Configuration from Oracle | Import the report, then approve ACTIVE_INACTIVE. One row is refused: "User Input DFF" is not a country. | `3-oracle-values.xls` |
| 4 Column Header Matching | Choose Grade and the client's file, press **Match columns**, save, approve. | `4-client-grades.csv` |
| 5 .csv Template generation page | Choose Grade and download the blank file. | |
| 6 Validation Rules | Add the rules below. | |
| 7 Transformation Rules | Add the rules below, then activate each one. | |
| 8 Oracle Connection Config | An administrator adds the Oracle environment. Not needed to try the rest. | |
| 9 HDL Generation Page | Start with Grade and the client's file: Pre-Validate, Transform, look at the output, Generate HDL, Download .zip. | `4-client-grades.csv` |
| 10 Reconciliation page | Compare the client's file with what Oracle holds. | `4-client-grades.csv`, `5-oracle-grades.xls` |

## Rules to type in

Choose **Describe it in words** as the check type or operation, type the sentence and press **Turn into a rule**.

Validation:

- Concatenate all columns data of a row and remove duplicate row in case available
- In case of history for any Grade Code then the dates for the rows needs to be in continuation
- As a form: Column Wise, Column1 `EffectiveEndDate`, condition `<`, Column2 `{EffectiveStartDate}`, "The error itself", message "End Date can not be before start date"

Transformation:

- As a form, order 10: Remove leading zeros, field `GradeCode`, Column1 `Substr(GradeCode,0,1)`, condition `=`, Column2 `0`
- Order 20: If set code is empty use COMMON
- Order 30: If grade name is empty then copy grade code

## What you should see

- After Transform: 00101 is 101, the empty name of 102 is 102, empty sets are COMMON, Y is A and N is I. Row 5 has the status "Maybe", which has no mapping, so it is an error.
- The HDL holds 5 grades. Row 5 is left out, and the repeated row of 105 is written once.
- Reconciliation: 2 missing (00104 and 123, shown with their full source line), 3 with different values (the name of 103, and the status of 105, which is in the file twice), and 1 extra in Oracle (900).

## How rules in words work

It is built into DataWiz and works offline: no AI service, no key, and no data leaves the computer. It recognises the kinds of checks and changes DataWiz has rules for, shows what it understood, and refuses a sentence it can't turn into a rule. The saved rule, not the sentence, runs on the data, so the same file always gives the same result.
