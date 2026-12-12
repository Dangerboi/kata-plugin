import { delegateKeys, sessionParentKeys } from "../../core/model";

/** The metadata keys omp and pi put on an issue: their delegate keys and their session-parent keys. */
export const OMP_KEYS = { ...delegateKeys("omp"), ...sessionParentKeys("omp") };
export const PI_KEYS = { ...delegateKeys("pi"), ...sessionParentKeys("pi") };
