// The publish contract is the single source of truth for every snapshot shape.
// This barrel only shortens the import path; it never redefines a type.
export type * from '../../../../packages/market-intel/publish/contract.ts';
export {
  PRIVATE_OVERLAY_SCHEMA_VERSION,
  PUBLIC_DATA_FILES,
  PUBLIC_SCHEMA_VERSION,
} from '../../../../packages/market-intel/publish/contract.ts';
