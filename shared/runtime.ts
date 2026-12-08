import { txHashSchema } from "./policy.js";

export class AppError extends Error {
  constructor(readonly code: string, readonly txHash?: string) {
    super(code);
  }
}

export function publicHash(error: unknown): string | undefined {
  const hash = typeof error === "object" && error !== null && "txHash" in error
    ? error.txHash : undefined;
  const parsed = txHashSchema.safeParse(hash);
  return parsed.success ? parsed.data : undefined;
}

export function hasCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === code;
}

export function port(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  if (!/^[1-9][0-9]{0,4}$/.test(value) || Number(value) > 65535) {
    throw new AppError("INVALID_PORT");
  }
  return Number(value);
}

export function required(value: string | undefined, code: string): string {
  if (!value?.trim()) throw new AppError(code);
  return value;
}
