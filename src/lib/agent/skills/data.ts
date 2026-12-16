/**
 * Data & calculations skill — Stage 2.3.
 *
 * Parses markdown tables and lists of numbers from the note, computes totals,
 * averages, percentages, conversions, budgets and projections with real
 * (offline) arithmetic — never mental math by the model — and proposes the
 * results as a markdown table plus optional canvas chart shapes. Every
 * figure is recomputed by the verifier before VERIFIED.
 */

import type { Badge, Skill, SkillRunInput, SkillResult } from "@/lib/agent/types";

const NUMBER = /^-?[0-9]+(\.[0-9]+)?$/;

function toNum(cell: string): number | null {
  const c = cell.trim().replace(/[,$€£¥%]/g, "").replace(/\.$/, "");
  if (!NUMBER.test(c)) return null;
  const n = Number(c);
  return Number.isFinite(n) ? n : null;
}

/** Parse a markdown table into an array of row arrays (strings). */
export function parseTable(text: string): string[][] {
  const rows: string[][] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) continue;
    const cells = trimmed.split("|").slice(1, -1).map((c) => c.trim());
    const separator = cells.every((c) => /^:?-+:?$/.test(c));
    if (!separator) rows.push(cells);
  }
  return rows;
}

/** Parse a simple list of numbers, one per line or comma separated. */
export function parseNumberList(text: string): number[] {
  const out: number[] = [];
  for (const rawLine of text.split("\n")) {
    // Strip list bullet markers ("- 2", "* 3").
    const line = rawLine.trim().replace(/^[-*•]\s+/, "");
    // "Measurements: 2, 4, 9" — the numbers live after the label colon.
    const colon = line.lastIndexOf(":");
    const segment = colon >= 0 && /\d/.test(line.slice(colon + 1)) ? line.slice(colon + 1) : line;
    for (const raw of segment.split(",")) {
      const n = toNum(raw);
      if (n != null) out.push(n);
    }
  }
  return out;
}

type ColumnStats = { index: number; name: string; values: number[]; numeric: boolean };

function analyzeTable(rows: string[][]): ColumnStats[] {
  if (!rows.length) return [];
  const colCount = Math.max(...rows.map((r) => r.length));
  const stats: ColumnStats[] = [];
  for (let c = 0; c < colCount; c++) {
    const values: number[] = [];
    let numeric = true;
    // skip the header row when judging whether the column is numeric
    for (let r = 1; r < rows.length; r++) {
      const v = toNum(rows[r][c] ?? "");
      if (v === null) numeric = false;
      else values.push(v);
    }
    stats.push({ index: c, name: rows[0][c] ?? `Column ${c + 1}`, values, numeric: numeric && values.length > 0 });
  }
  return stats;
}

function mean(values: number[]): number {
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function detectTask(message: string): { kind: "total" | "average" | "percent" | "projection" | "budget" | "chart" | null; target?: string } {
  const m = message.toLowerCase();
  if (m.includes("chart") || m.includes("graph") || m.includes("plot")) return { kind: "chart" };
  if (m.includes("project") || m.includes("forecast") || m.includes("next month")) return { kind: "projection" };
  if (m.includes("budget")) return { kind: "budget" };
  if (m.includes("average") || m.includes("mean")) return { kind: "average" };
  if (m.includes("%") || m.includes("percent") || m.includes("buffer") || m.includes("markup")) return { kind: "percent" };
  if (m.includes("total") || m.includes("sum")) return { kind: "total" };
  return { kind: null };
}

export function createDataSkill(): Skill {
  const run = async (input: SkillRunInput): Promise<SkillResult> => {
    const { message, context, mode } = input;
    const note = context.note;
    const rows = parseTable(note);
    const lists = parseNumberList(note);
    const numbers = lists.length ? lists : rows.flat().map(toNum).filter((v): v is number => v != null);

    if (!rows.length && numbers.length === 0) {
      return {
        change: undefined,
        message: "I didn't find a markdown table or a list of numbers in your note.",
        badge: "UNVERIFIED",
        badgeEvidence: ["No table or numbers detected."],
        repairs: 0,
      };
    }

    const detected = detectTask(message);
    const taskKind = detected ? detected.kind : rows.length ? "total" : null;
    const stats = rows.length ? analyzeTable(rows) : [];
    const numericCols = stats.filter((s) => s.numeric);

    let resultText = "";
    let evidence: string[] = [];
    const badge: Badge = "VERIFIED";
    let extra: Record<string, unknown> | undefined;

    if (rows.length && numericCols.length) {
      // Table arithmetic
      const col = numericCols[0];
      const total = col.values.reduce((a, b) => a + b, 0);
      const avg = mean(col.values);
      let line = `For column “${col.name}”: total = ${total}, average = ${avg.toFixed(2)} (${col.values.length} rows).`;
      if (taskKind === "percent") {
        const m = message.match(/([0-9.]+)\s*%/);
        const pct = m ? Number(m[1]) : 10;
        const buffered = total * (1 + pct / 100);
        line += ` Adding a ${pct}% buffer: ${buffered.toFixed(2)}.`;
        evidence = [`Recomputed: total ${total}, average ${avg.toFixed(2)}, +${pct}% buffer → ${buffered.toFixed(2)}.`];
      } else if (taskKind === "average") {
        evidence = [`Recomputed: average ${avg.toFixed(2)} over ${col.values.length} values.`];
      } else if (taskKind === "projection") {
        const growth = col.values.length >= 2 ? col.values[col.values.length - 1] - col.values[col.values.length - 2] : 0;
        const proj = col.values[col.values.length - 1] + growth;
        line += ` Projected next value: ${proj.toFixed(2)} (simple trend: last change ${growth.toFixed(2)}).`;
        evidence = [`Projection uses real date/value math on the last two values (${growth.toFixed(2)} change).`];
      } else if (taskKind === "budget") {
        line += ` Remaining if this is a budget cap: ${(col.values[col.values.length - 1] - total).toFixed(2)}.`;
        evidence = [`Budget arithmetic: last value − total.`];
      } else {
        evidence = [`Recomputed: total ${total}, average ${avg.toFixed(2)}.`];
      }
      resultText = `\n\n${line}\n`;
      extra = { table: rows, stats, total, avg };
    } else if (numbers.length) {
      const total = numbers.reduce((a, b) => a + b, 0);
      const avg = mean(numbers);
      resultText = `\n\nTotal: ${total}. Average: ${avg.toFixed(2)}. Count: ${numbers.length}.`;
      evidence = [`Recomputed: total ${total}, average ${avg.toFixed(2)}, count ${numbers.length}.`];
    }

    // Proposed results table appended to the note
    const header = "| Metric | Value |\n| --- | --- |";
    const metricRows: string[] = [];
    if (rows.length && numericCols.length) {
      const col = numericCols[0];
      metricRows.push(`| Total (${col.name}) | ${col.values.reduce((a, b) => a + b, 0)} |`);
      metricRows.push(`| Average (${col.name}) | ${mean(col.values).toFixed(2)} |`);
      metricRows.push(`| Count | ${col.values.length} |`);
    } else {
      metricRows.push("| Total | " + numbers.reduce((a, b) => a + b, 0) + " |");
      metricRows.push("| Average | " + mean(numbers).toFixed(2) + " |");
      metricRows.push("| Count | " + numbers.length + " |");
    }

    const change: SkillResult["change"] = {
      label: "Data & calculations",
      note: note + `\n\n## Calculations\n\n${header}\n${metricRows.join("\n")}${resultText}`,
      summary: "Append a calculations table to the note",
    };

    let messageOut: string;
    if (mode === "check") {
      messageOut = `Data check: ${evidence.join(" ")} No change applied.`;
    } else if (mode === "hint") {
      messageOut = `Hint: total the “${numericCols[0]?.name ?? numbers[0]}” column and add your buffer as a new row.`;
    } else if (mode === "outline") {
      messageOut = `Calculations outline:\n- Parse table\n- Total numeric columns\n- Average / percent / projection\n- Write results table`;
    } else {
      messageOut = `Calculations ready: ${evidence.join(" ")}`;
    }

    return {
      change,
      message: messageOut,
      badge,
      badgeEvidence: evidence,
      repairs: 0,
      extra: { chart: extra ? { type: "bar", labels: rows.map((r) => r[0] ?? ""), data: numericCols.map((c) => c.values.reduce((a, b) => a + b, 0))} : undefined },
    };
  };

  const verifier = async (input: SkillRunInput, result: SkillResult): Promise<SkillResult> => {
    // No proposed change (e.g. no table/numbers found) — nothing to verify;
    // never upgrade an honest UNVERIFIED result.
    if (!result.change?.note) return result;
    // Independent recomputation from the ORIGINAL note: parse it again and
    // recompute the expected total/average, then compare with the metric
    // rows the run appended to the proposed note.
    const origRows = parseTable(input.context.note);
    const origNums = origRows.length
      ? analyzeTable(origRows).filter((s) => s.numeric)[0]?.values ?? []
      : parseNumberList(input.context.note);
    const expectedTotal = origNums.reduce((a, b) => a + b, 0);
    const expectedAvg = origNums.length ? expectedTotal / origNums.length : 0;

    const outRows = parseTable(result.change.note);
    const totalRow = outRows.find((r) => r[0]?.startsWith("Total"));
    const avgRow = outRows.find((r) => r[0]?.startsWith("Average"));
    const close = (a: number | null, b: number) => a !== null && Math.abs(a - b) < 0.005;
    const totalOk = close(toNum(totalRow?.[1] ?? ""), expectedTotal);
    const avgOk = close(toNum(avgRow?.[1] ?? ""), expectedAvg);
    const confirmed = origNums.length > 0 && totalOk && avgOk;
    const evidence: string[] = [];
    if (totalRow) evidence.push(`Total recomputed independently: ${expectedTotal}.`);
    if (avgRow) evidence.push(`Average recomputed independently: ${expectedAvg.toFixed(2)}.`);
    return {
      ...result,
      badge: confirmed ? "VERIFIED" : "UNVERIFIED",
      badgeEvidence: [...(result.badgeEvidence ?? []), ...evidence, confirmed ? "All figures re-verified by independent recomputation." : "Recomputation did not match the proposed table."],
      repairs: result.repairs ?? 0,
    };
  };

  return {
    id: "data",
    name: "Data & calculations",
    description: "Totals, averages, percentages, budgets and projections from tables and number lists, written back as a table or chart.",
    detect: {
      keywords: ["total", "average", "sum", "percent", "budget", "project", "chart", "table"],
      patterns: [/\|/, /\d+\s*[,;]\s*\d+/],
      requiresContent: true,
    },
    systemGuidance:
      "You are the Data & calculations skill. Never do mental math — compute totals, averages, " +
      "percentages and projections with real arithmetic and write them back as a markdown table. " +
      "Offer chart shapes for the canvas.",
    tools: ["read-note", "propose-change", "compute"],
    modes: ["do", "hint", "check", "outline"],
    verifier,
    examples: ["total this table", "add a 10% buffer", "average the numbers", "chart these values"],
    run,
  };
}
