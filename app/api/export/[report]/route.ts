import { NextResponse } from "next/server";
import { unstable_rethrow } from "next/navigation";
import { requireAdmin } from "@/lib/admin-auth";
import { forWedding } from "@/lib/data/scope";
import { buildReport, reports, type Table } from "@/lib/reports/guest";
import { toCsv } from "@/lib/reports/csv";

/**
 * Echoes the client's one-time download token back as a short-lived cookie.
 *
 * This is the only way the page can honestly know the file arrived: an `<a
 * href>` download fires no load event and leaves no trace in the document, so
 * without a signal from the response itself any "downloaded ✓" would just be a
 * timer guessing. Deliberately not HttpOnly — reading it is the entire point —
 * and it carries no data beyond the opaque token the client just minted, so
 * there is nothing here worth stealing. Format-validated because it lands in a
 * response header.
 */
function downloadReceipt(request: Request): Record<string, string> {
  const token = new URL(request.url).searchParams.get("dl");
  if (!token || !/^[A-Za-z0-9_-]{1,64}$/.test(token)) return {};
  return { "Set-Cookie": `export_download=${token}; Path=/; Max-Age=60; SameSite=Lax` };
}

export async function GET(request: Request, { params }: { params: Promise<{ report: string }> }) {
  const admin = await requireAdmin();
  const { report } = await params;
  const format = new URL(request.url).searchParams.get("format") ?? "csv";
  const kind = reports.find(key => key === report);
  if (!kind) return NextResponse.json({ error: "Unknown report" }, { status: 404 });
  if (format !== "xlsx" && format !== "csv") {
    return NextResponse.json({ error: "Choose CSV or Excel" }, { status: 400 });
  }
  const receipt = { ...downloadReceipt(request), "Cache-Control": "private, no-store" };

  let table: Table;
  try {
    table = await buildReport(forWedding(admin.weddingId), kind);
  } catch (error) {
    unstable_rethrow(error);
    return NextResponse.json({ error: "Could not load the complete report. Please retry." }, { status: 500 });
  }

  const stamp = new Date().toISOString().slice(0, 10);
  if (format === "xlsx") {
    const XLSX = await import("xlsx");
    const ws = XLSX.utils.json_to_sheet(table.rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, table.name.slice(0, 31));
    const buf = XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
    return new NextResponse(new Uint8Array(buf), {
      headers: {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${report}-${stamp}.xlsx"`,
        ...receipt,
      },
    });
  }

  return new NextResponse(toCsv(table.rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${report}-${stamp}.csv"`,
      ...receipt,
    },
  });
}
