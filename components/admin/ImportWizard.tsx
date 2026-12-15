"use client";

import { useCallback, useMemo, useRef, useState, useTransition } from "react";
import Papa from "papaparse";
import {
  parseCsv,
  detectMapping,
  validateCsv,
  summarize,
  type CsvMapping,
  type ImportContext,
  type ImportProblem,
  type RowError,
} from "@/lib/csv";
import { commitCsvImport } from "@/app/admin/(dashboard)/imports/actions";
import { UploadStep } from "./import/UploadStep";
import { ReviewStep } from "./import/ReviewStep";
import { DoneStep } from "./import/DoneStep";
import { ColumnMatches, type SingleColumnKey } from "./import/ColumnMatches";
import { resolveApplied, resolveFix, type AppliedFix, type RowFix } from "./import/fixable";

type Step = "upload" | "review" | "done";

/**
 * Step machine only: Upload → Review → Done. It holds state and handlers;
 * every pixel lives in the child components under `./import/`.
 *
 * The central inversion versus the old wizard: a dropped file goes straight
 * to Review. Configuration is reachable from Review, never ahead of it.
 */
export function ImportWizard({ events, mealOptions }: ImportContext) {
  const context = useMemo<ImportContext>(() => ({ events, mealOptions }), [events, mealOptions]);

  const [step, setStep] = useState<Step>("upload");
  const [filename, setFilename] = useState<string>("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<Record<string, string>[]>([]);
  const [mapping, setMapping] = useState<CsvMapping | null>(null);
  const validation = useMemo(
    () => mapping ? validateCsv(rows, mapping, context) : null,
    [rows, mapping, context],
  );
  const [commitErrors, setCommitErrors] = useState<RowError[] | null>(null);
  const [done, setDone] = useState<{ households: number; guests: number; skipped: ImportProblem[]; replayed: boolean } | null>(null);
  const [reading, setReading] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [columnsOpen, setColumnsOpen] = useState(false);
  const [columnsReason, setColumnsReason] = useState<string | null>(null);
  /**
   * Rows repaired in place on this screen — the numerator of "3 of 12 fixed",
   * and the record that lets every one of them be read back and re-edited.
   * Only which cell was written is kept here; the value itself is read out of
   * `rows`, so the read-back cannot drift from what will actually be imported.
   */
  const [applied, setApplied] = useState<AppliedFix[]>([]);
  /**
   * Warnings the most recent repair *added*. Filling in a name can resurrect a
   * whole invitation, which then draws its own "someone may be missing" check —
   * so her own correction can push the count up. That is correct, and it is
   * also the single most alarming thing on the screen if left unexplained.
   */
  const [warningsBeforeFix, setWarningsBeforeFix] = useState<number | null>(null);
  const [pending, startTransition] = useTransition();

  const readingFile = useRef(0);
  const submitting = useRef(false);

  const summary = useMemo(
    () => (validation && mapping ? summarize(validation, rows, mapping) : null),
    [validation, mapping, rows],
  );

  /** The repairs as editable rows again, read straight out of the current data. */
  const fixed = useMemo(
    () => (mapping ? resolveApplied(applied, rows, mapping) : []),
    [applied, rows, mapping],
  );

  /** No name columns is the one case where the mapping surface opens unprompted. */
  const needsColumns = !mapping?.firstName || !mapping?.lastName;

  async function onFile(file: File) {
    setFileError(null);
    setReading(true);
    setFilename(file.name);
    const request = ++readingFile.current;
    try {
      const text = await readSpreadsheet(file);
      if (request !== readingFile.current) return;
      const parsed = parseCsv(text);
      if (parsed.rows.length === 0) {
        setFileError(
          "That file didn't have any guests in it. If your spreadsheet has more than one tab, export the tab with your guest list on it and try again.",
        );
        return;
      }
      const detected = detectMapping(parsed.headers);
      const missingNames = !detected.firstName || !detected.lastName;
      setHeaders(parsed.headers);
      setRows(parsed.rows);
      setMapping(detected);
      setCommitErrors(null);
      setDone(null);
      setApplied([]);
      setWarningsBeforeFix(null);
      setColumnsOpen(missingNames);
      setColumnsReason(
        missingNames
          ? "We couldn't tell which columns hold names. Choose your first name and last name columns below and your guests will appear."
          : null,
      );
      setStep("review");
    } catch {
      if (request !== readingFile.current) return;
      setFileError(
        "We couldn't read that file. It needs to be a spreadsheet saved as CSV or Excel — in Google Sheets that's File → Download → Comma-separated values.",
      );
    } finally {
      if (request === readingFile.current) setReading(false);
    }
  }

  function applyMapping(next: CsvMapping) {
    if (submitting.current) return;
    setMapping(next);
    setCommitErrors(null);
    // Inline fixes were written into the previously mapped name column. Point
    // either name column somewhere else and those repairs no longer apply to
    // what is being validated, so the tally that counts them must reset too —
    // otherwise "11 of 22 fixed" appears above eleven errors that are back.
    if (next.firstName !== mapping?.firstName || next.lastName !== mapping?.lastName) {
      setApplied([]);
    }
    // Whatever the last repair did to the warning count, the note explaining it
    // is about a screen that no longer exists after a remap.
    setWarningsBeforeFix(null);
    if (next.firstName && next.lastName) setColumnsReason(null);
  }

  function applyRowFix(fix: RowFix, raw: string) {
    if (!mapping || submitting.current) return;
    const value = raw.trim();
    if (!value) return;

    const index = fix.line - 2; // line 1 is the header
    if (index < 0 || index >= rows.length) return;
    if ((rows[index]?.[fix.column] ?? "").trim() === value) return;

    const next = rows.map((row, i) => (i === index ? { ...row, [fix.column]: value } : row));
    setWarningsBeforeFix(validation?.warnings.length ?? 0);
    setRows(next);
    setCommitErrors(null);
    setApplied((list) => {
      const entry: AppliedFix = { line: fix.line, field: fix.field, column: fix.column };
      return list.some((a) => a.line === fix.line)
        ? list.map((a) => (a.line === fix.line ? entry : a))
        : [...list, entry];
    });
  }

  const fixFor = useCallback(
    (problem: ImportProblem) => (mapping ? resolveFix(problem, rows, mapping) : null),
    [rows, mapping],
  );

  function remap(key: SingleColumnKey, value: string) {
    if (!mapping) return;
    applyMapping({ ...mapping, [key]: value || undefined } as CsvMapping);
  }

  function onTagsChange(next: Array<{ column: string; prefix?: string }>) {
    if (!mapping) return;
    applyMapping({ ...mapping, tags: next.length > 0 ? next : undefined });
  }

  function onEventsChange(next: Array<{ column: string; eventId: string }>) {
    if (!mapping) return;
    applyMapping({ ...mapping, events: next.length > 0 ? next : undefined });
  }

  function importNow() {
    if (!mapping || pending || submitting.current) return;
    submitting.current = true;
    const skipped = summary?.problems.errors ?? [];
    setCommitErrors(null);
    startTransition(async () => {
      try {
        const result = await commitCsvImport(filename, rows, mapping, context);
        if (!result.ok) {
          setCommitErrors(result.errors);
          return;
        }
        setDone({ ...result, skipped });
        setStep("done");
      } catch {
        setCommitErrors([{ line: 0, message: "We couldn’t confirm this import. Check your guest list, or retry with the same file and column choices." }]);
      } finally {
        submitting.current = false;
      }
    });
  }

  function startOver() {
    if (submitting.current) return;
    setStep("upload");
    setFilename("");
    setHeaders([]);
    setRows([]);
    setMapping(null);
    setCommitErrors(null);
    setDone(null);
    setFileError(null);
    setColumnsOpen(false);
    setColumnsReason(null);
    setApplied([]);
    setWarningsBeforeFix(null);
  }

  /**
   * Builds a CSV of just the offending rows, with a plain-language column
   * saying what to fix, so the sheet can be corrected and re-uploaded.
   * Household-level problems carry no row of their own (they're reported at
   * the header line); they're still listed, with the cells left blank.
   */
  function downloadProblems(problems: ImportProblem[], name: string) {
    const data = problems.map((p) => {
      const row = p.line >= 2 ? rows[p.line - 2] : undefined;
      const out: Record<string, string> = {};
      for (const h of headers) out[h] = row?.[h] ?? "";
      out["Spreadsheet row"] = p.line >= 2 ? String(p.line) : "";
      out["What to fix"] = p.message;
      return out;
    });
    const csv = Papa.unparse({ fields: [...headers, "Spreadsheet row", "What to fix"], data });
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  if (step === "done" && done) {
    return (
      <DoneStep
        households={done.households}
        guests={done.guests}
        replayed={done.replayed}
        skipped={done.skipped}
        onDownloadSkipped={downloadProblems}
        onImportAnother={startOver}
      />
    );
  }

  if (step === "review" && summary && mapping) {
    return (
      <ReviewStep
        summary={summary}
        filename={filename}
        importing={pending}
        needsColumns={needsColumns}
        commitErrors={commitErrors}
        onImport={importNow}
        onStartOver={startOver}
        onDownloadProblems={downloadProblems}
        fixFor={fixFor}
        onFix={applyRowFix}
        fixed={fixed}
        warningsAdded={warningsBeforeFix === null ? 0 : Math.max(0, summary.problems.warnings.length - warningsBeforeFix)}
        columnMatches={
          <ColumnMatches
            open={columnsOpen}
            onToggle={() => setColumnsOpen((v) => !v)}
            headers={headers}
            mapping={mapping}
            events={events}
            reason={columnsReason}
            disabled={pending}
            onRemap={remap}
            onTagsChange={onTagsChange}
            onEventsChange={onEventsChange}
          />
        }
      />
    );
  }

  return <UploadStep onFile={onFile} reading={reading} readingName={filename} error={fileError} />;
}

/**
 * CSV goes straight to the tested parser. Excel workbooks are converted to
 * CSV first and then take the identical path, so there is exactly one parsing
 * code path. `xlsx` is already a dependency (the export routes use it) and is
 * loaded dynamically, so it stays out of the bundle unless someone actually
 * drops a workbook.
 */
async function readSpreadsheet(file: File): Promise<string> {
  if (!/\.xlsx?$/i.test(file.name)) return file.text();
  const XLSX = await import("xlsx");
  const workbook = XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: "array" });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet) throw new Error("empty workbook");
  return XLSX.utils.sheet_to_csv(sheet);
}
