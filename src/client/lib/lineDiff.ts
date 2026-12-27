export interface DiffHunk {
  startOld: number;
  oldLines: string[];
  newLines: string[];
}

type Op = { t: 'keep' | 'mine' | 'theirs' };

/**
 * LCS-based diff walker. Returns ops describing how `mine` becomes `theirs`
 * (or the reverse, depending on alignment): keep = identical line, mine =
 * line that only exists in my edit, theirs = line that only exists in the
 * latest server version.
 */
function alignOps(mine: string[], theirs: string[]): Op[] {
  const n = mine.length,
    m = theirs.length;
  const MAX = 20000;
  if (n + m > MAX) {
    const ops: Op[] = [];
    for (let i = 0; i < n; i++) ops.push({ t: 'mine' });
    for (let j = 0; j < m; j++) ops.push({ t: 'theirs' });
    return ops;
  }
  const dp: Uint16Array[] = [];
  for (let r = 0; r <= n; r++) dp.push(new Uint16Array(m + 1));
  for (let r = 1; r <= n; r++) {
    for (let c = 1; c <= m; c++) {
      dp[r][c] = mine[r - 1] === theirs[c - 1] ? dp[r - 1][c - 1] + 1 : Math.max(dp[r - 1][c], dp[r][c - 1]);
    }
  }
  const ops: Op[] = [];
  let r = n,
    c = m;
  while (r > 0 || c > 0) {
    if (r > 0 && c > 0 && mine[r - 1] === theirs[c - 1]) {
      ops.push({ t: 'keep' });
      r--;
      c--;
    } else if (c > 0 && (r === 0 || dp[r][c - 1] >= dp[r - 1][c])) {
      ops.push({ t: 'theirs' });
      c--;
    } else {
      ops.push({ t: 'mine' });
      r--;
    }
  }
  ops.reverse();
  return ops;
}

/**
 * Produces git-conflict-marker style merged text between my edit and the
 * latest server version. Identical lines are kept once; diverging regions
 * are wrapped in <<<<<<< / ======= / >>>>>>> so the user can resolve by hand.
 * Always safe: never silently drops either side's lines.
 */
export function conflictMarkedText(myLines: string[], theirLines: string[]): { text: string; conflicted: boolean } {
  const ops = alignOps(myLines, theirLines);

  let mi = 0,
    ti = 0;
  const out: string[] = [];
  let conflicted = false;
  let i = 0;
  while (i < ops.length) {
    const t = ops[i].t;
    if (t === 'keep') {
      out.push(myLines[mi]);
      mi++;
      ti++;
      i++;
      continue;
    }
    // divergent run: collect consecutive mine / theirs ops
    const mineBlock: string[] = [];
    const theirBlock: string[] = [];
    while (i < ops.length && ops[i].t !== 'keep') {
      if (ops[i].t === 'mine') mineBlock.push(myLines[mi++]);
      else theirBlock.push(theirLines[ti++]);
      i++;
    }
    if (mineBlock.length > 0) {
      conflicted = true;
      out.push('<<<<<<< 我的修改');
      out.push(...mineBlock);
      if (theirBlock.length > 0) out.push('=======');
    }
    if (theirBlock.length > 0) {
      conflicted = true;
      out.push(...theirBlock);
      if (mineBlock.length > 0) out.push('>>>>>>> 服务端最新');
    }
  }
  return { text: out.join('\n'), conflicted };
}

/** Take "theirs" for every conflict region (keeps common lines), dropping my changes. */
export function acceptTheirs(myLines: string[], theirLines: string[]): string {
  const ops = alignOps(myLines, theirLines);
  let ti = 0;
  const out: string[] = [];
  for (const op of ops) {
    if (op.t !== 'mine') out.push(theirLines[ti]);
    if (op.t === 'theirs' || op.t === 'keep') ti++;
  }
  return out.join('\n');
}
