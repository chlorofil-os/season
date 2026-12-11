import { useEffect, useState } from "react";
import type { MatrixRow } from "../../permissions/matrix";
import { readMatrix, watchMatrix } from "../../permissions/source";

/** The live matrix (prototype, LLD §7.8): re-read on every store change or session-approval change. */
export function useMatrix(): readonly MatrixRow[] | undefined {
  const [rows, setRows] = useState(readMatrix);
  useEffect(() => {
    setRows(readMatrix());
    return watchMatrix(() => setRows(readMatrix()));
  }, []);
  return rows;
}
