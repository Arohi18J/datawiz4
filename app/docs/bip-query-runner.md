# BIP query runner: one-time setup on the Oracle instance

DataWiz's **BIP reconciliation report** reads loaded records back from Oracle's own tables. It runs its read-only
queries through **one** BI Publisher report, the *DataWiz query runner*, which a BI administrator creates once per
Oracle instance. After that, every query DataWiz writes, and every saved query, runs through it with nothing more to
upload (D-080).

> Status: built and tested against DataWiz's simulated BI Publisher only. The first run on a real instance confirms the
> setup; if something differs, DataWiz shows Oracle's message.

## What you need

- A user with **BI Author** rights (to create the data model and report), for example a BI Administrator.
- The DataWiz **integration user** (the one stored in DataWiz Settings) needs:
  - a role that can **run BI Publisher reports** (for example a BI Consumer role), and
  - read access to the report's folder and to the HCM data it reads (HDL key map, grades and any other object you
    reconcile). In Oracle HCM this usually comes from the same data roles the integration user already has.

## 1. Create the data model

1. Sign in to Oracle, open **Tools > Reports and Analytics**, then **Browse Catalog**.
2. Go to **Shared Folders > Custom**, create a folder **DataWiz**.
3. **New > Data Model**. Data source: **ApplicationDB_HCM**.
4. Add a **parameter**: name `P_SQL`, data type *String*, parameter type *Text*, default value `select 1 as x from dual`.
5. Add a **SQL query** data set, data source *ApplicationDB_HCM*, type *Standard SQL*, with **one** of these queries:

   **Option A (recommended): any query's columns come back**
   ```sql
   SELECT DBMS_XMLGEN.GETXML(:P_SQL) AS RESULT FROM DUAL
   ```

   **Option B: lexical reference** (use if your instance does not allow Option A)
   ```sql
   &P_SQL
   ```

6. Save the data model as **DataWiz Query Runner DM** in `/Custom/DataWiz`.

## 2. Create the report

1. **New > Report**, *Use existing data model*: `DataWiz Query Runner DM`.
2. Do not add a layout (DataWiz asks for the data as XML, which needs none). Under *Properties > Formatting*, make sure the
   output format **Data (XML)** is allowed.
3. Save as **DataWiz Query Runner** in `/Custom/DataWiz`. Its catalog path is
   `/Custom/DataWiz/DataWiz Query Runner.xdo`.
4. Give the integration user's role **Read** and **Run Publisher Report** permission on the folder.

## 3. Turn it on in DataWiz

An admin opens **Settings > BI Publisher reports**, enters the catalog path (`/Custom/DataWiz/DataWiz Query Runner.xdo`)
and saves. Personal columns stay masked in shared reports unless the admin ticks *Show personal columns*.

## How DataWiz uses it

- **After a load:** a migration's results page shows **BIP reconciliation report**. DataWiz writes the query for the
  records it sent (found through Oracle's key map, `HRC_INTEGRATION_KEY_MAP`), and **Check tables in Oracle** confirms
  every table and column exists on the instance (`ALL_TAB_COLUMNS`). **Run DataWiz's query** compares each record in
  Oracle with what was sent. **Download BIP reconciliation report** gives the Excel to share with the client: Summary,
  Comparison, Oracle data and the exact Query.
- **Own and saved queries:** approvers and admins can change the query, write their own and save it for the project.
  Consultants run DataWiz's query or a saved one. Saved queries can use `:CONTENT_ID`, `:REQUEST_ID` and
  `:SOURCE_SYSTEM_OWNER`, filled in from the migration.
- **Read only:** DataWiz accepts one `SELECT` (or `WITH ... SELECT`) and refuses anything that writes, locks or runs
  code (`INSERT`, `UPDATE`, `DELETE`, `MERGE`, DDL, `BEGIN`, `DBMS_*`, `UTL_*`, database links...). The rule is checked
  in DataWiz and again inside its Oracle component before anything is sent. Each run is recorded in the audit log with
  the query text; results are stored encrypted.
- **Objects:** DataWiz writes the query for objects whose Oracle tables are in `packages/hdl/catalog/oracle_tables.json`
  (Grade first). For other objects, write the query yourself and save it.
