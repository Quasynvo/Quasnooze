export const VERIFIED: "verified";
export const CONTRADICTED: "contradicted";
export const UNVERIFIED: "unverified";

export const EXECUTION_STATUS: Readonly<{
  PENDING: "PENDING";
  RUNNING: "RUNNING";
  AWAITING_APPROVAL: "AWAITING_APPROVAL";
  EXECUTED: "EXECUTED";
  VERIFIED: "VERIFIED";
  UNVERIFIED: "UNVERIFIED";
  PARTIALLY_COMPLETED: "PARTIALLY_COMPLETED";
  FAILED: "FAILED";
  CANCELLED: "CANCELLED";
  ROLLED_BACK: "ROLLED_BACK";
}>;

export type VerificationStatus = "verified" | "contradicted" | "unverified";

export interface VerificationResult {
  readonly action: string;
  readonly status: VerificationStatus;
  readonly executionStatus: string;
  readonly detail: string;
  readonly evidence: Readonly<Record<string, unknown>> | null;
  readonly flags: readonly string[];
  readonly ms: number;
}

export interface VerifyWithAdapterInput {
  action: string;
  args?: Record<string, unknown>;
  claimed?: { ok?: boolean; output?: string; error?: string; [k: string]: unknown };
  adapter?: ((args: Readonly<Record<string, unknown>>, claimed: Readonly<Record<string, unknown>>) => unknown) | null;
}

export function resolveExecutionStatus(input?: Record<string, unknown>): string;
export function describeVerification(verification?: { status?: string; detail?: string } | null): string;
export function parseReportedNumber(output: unknown): number | null;
export function numbersEquivalent(expected: unknown, reported: unknown): boolean;
export function verifyWithAdapter(trace: VerifyWithAdapterInput): Promise<VerificationResult>;
export function evaluateWriteReadBack(input: Record<string, unknown>): { status: VerificationStatus; detail: string; evidence: Record<string, unknown>; flags: string[] };
export function evaluateCalcReadBack(input: Record<string, unknown>): { status: VerificationStatus; detail: string; evidence: Record<string, unknown>; flags: string[] };
export function evaluateRecordReadBack(input: Record<string, unknown>): { status: VerificationStatus; detail: string; evidence: Record<string, unknown>; flags: string[] };
export function evaluateMoveReadBack(input: Record<string, unknown>): { status: VerificationStatus; detail: string; evidence: Record<string, unknown>; flags: string[] };
export const VERIFICATION_CASES: readonly Record<string, unknown>[];
export function runVerificationSuite(cases?: readonly Record<string, unknown>[]): Promise<{
  total: number;
  faultTotal: number;
  faultsCaught: number;
  silentWrongSuccesses: number;
  cleanTotal: number;
  cleanVerified: number;
  contradictedCount: number;
  unverifiedCount: number;
  allMatchedExpected: boolean;
  results: Record<string, unknown>[];
}>;
