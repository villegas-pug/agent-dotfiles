// Diff de líneas por LCS y su modelo lado a lado. Módulo puro.

export function diffLines(a, b) {
  const A = String(a).replace(/\r\n/g, "\n").split("\n");
  const B = String(b).replace(/\r\n/g, "\n").split("\n");
  const n = A.length;
  const m = B.length;
  if (n * m > 4_000_000) return null;
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = A[i] === B[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { ops.push([" ", A[i]]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) ops.push(["-", A[i++]]);
    else ops.push(["+", B[j++]]);
  }
  while (i < n) ops.push(["-", A[i++]]);
  while (j < m) ops.push(["+", B[j++]]);
  return ops;
}

/** Empareja bloques de borrado y alta en filas izquierda/derecha. */
export function sideBySide(ops) {
  const rows = [];
  let ln = 1;
  let rn = 1;
  let i = 0;
  while (i < ops.length) {
    const [t, line] = ops[i];
    if (t === " ") {
      rows.push({ type: "same", l: { n: ln++, text: line }, r: { n: rn++, text: line } });
      i++;
      continue;
    }
    const dels = [];
    const adds = [];
    while (i < ops.length && ops[i][0] === "-") dels.push(ops[i++][1]);
    while (i < ops.length && ops[i][0] === "+") adds.push(ops[i++][1]);
    const k = Math.max(dels.length, adds.length);
    for (let x = 0; x < k; x++) {
      const d = x < dels.length;
      const a = x < adds.length;
      rows.push({
        type: d && a ? "change" : d ? "del" : "add",
        l: d ? { n: ln++, text: dels[x] } : null,
        r: a ? { n: rn++, text: adds[x] } : null,
      });
    }
  }
  return rows;
}

/** Colapsa las filas iguales lejos de un cambio en marcadores { gap: n }. */
export function collapse(rows, context = 3) {
  const keep = new Array(rows.length).fill(false);
  rows.forEach((r, idx) => {
    if (r.type === "same") return;
    for (let k = Math.max(0, idx - context); k <= Math.min(rows.length - 1, idx + context); k++) keep[k] = true;
  });
  const out = [];
  let gap = 0;
  rows.forEach((r, idx) => {
    if (!keep[idx]) { gap++; return; }
    if (gap) { out.push({ gap }); gap = 0; }
    out.push(r);
  });
  if (gap) out.push({ gap });
  return out;
}

export function diffStats(rows) {
  let added = 0;
  let removed = 0;
  for (const r of rows) {
    if (r.type === "add" || r.type === "change") added++;
    if (r.type === "del" || r.type === "change") removed++;
  }
  return { added, removed, changed: added + removed > 0 };
}
