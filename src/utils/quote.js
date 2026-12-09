import { impose } from "./layout.js";
import { computePrice } from "./pricing.js";

// Put designs on a sheet in order; when one no longer fits next to the others, start another part.
export function splitBySheet(models, sheet) {
  const parts = [[]];
  for (const m of models) {
    const current = parts[parts.length - 1];
    if (current.length && impose([...current, m], sheet).error === "no-room") parts.push([m]);
    else current.push(m);
  }
  return parts;
}

// Every job is quoted on its own sheets, even when two jobs use the same paper: each one has its
// own sheet count, price tier, machine setup and per-design surcharge. n is the job's number on screen.
// A job whose designs don't all fit together on one sheet is split: the designs that don't fit go to
// another part, quoted as a separate job with its own machine setup.
// groups: [{ id, models }] in order; every model of a group shares product, paper and sides.
// Shared by the calculator screen and the /api/cotizar endpoint so both always give the same price.
export function quoteRuns(groups, { margin, coeficiente = 1, kMod = 0 }) {
  const out = [];
  groups.forEach((g, gi) => {
    const { models } = g;
    if (!models.length) return;
    const { product, paper, doubleSided } = models[0];
    const sheet = { ...product.sheet, margin };
    const parts = splitBySheet(models, sheet);
    parts.forEach((partModels, pi) =>
      out.push({ key: `job-${g.id}-${pi}`, n: gi + 1, part: pi + 1, parts: parts.length, groupId: g.id, product, paper, doubleSided, sheet, models: partModels })
    );
  });
  return out.map((run) => {
    const layout = impose(run.models, run.sheet);
    const price = computePrice({
      layout,
      models: run.models,
      paper: run.paper,
      setupFee: run.product.setupFee,
      coeficiente,
      doubleSided: run.doubleSided,
      kMod,
      includedModels: run.product.includedModels,
    });
    return { ...run, layout, price };
  });
}

// Totals for the whole quote, or null when some job can't be priced.
export function summarizeRuns(runs) {
  if (!runs.length || runs.some((r) => !r.price)) return null;
  const total = runs.reduce((s, r) => s + r.price.total, 0);
  const unitsRequested = runs.reduce((s, r) => s + r.price.unitsRequested, 0);
  return {
    total,
    unitsRequested,
    sheetsNeeded: runs.reduce((s, r) => s + r.price.sheetsNeeded, 0),
    pricePerUnit: total / unitsRequested,
  };
}
