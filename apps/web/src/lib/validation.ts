import { z } from "zod";

import { KEEP_DAYS_MAX, KEEP_HOURS_MAX, isGigDate } from "@/lib/retention";

/** 32 random bytes, base64url. Host links and Performer links use the same shape. */
export const LINK_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export const linkTokenSchema = z.string().regex(LINK_TOKEN_PATTERN);

export const NAME_MAX_LENGTH = 120;

/** Gig name, Performer name, and Track name share these rules. */
export const nameSchema = z.string().trim().min(1, "Enter a name.").max(NAME_MAX_LENGTH);

export const gigDateSchema = z
  .string()
  .refine(isGigDate, "Enter a Gig date.");

export const keepDaysSchema = z.number().int().min(0).max(KEEP_DAYS_MAX);
export const keepHoursSchema = z.number().int().min(0).max(KEEP_HOURS_MAX);

export function isLinkToken(value: string): boolean {
  return LINK_TOKEN_PATTERN.test(value);
}

/** Case and outer spaces don't make a name different. The database indexes use the same rule. */
export function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}
