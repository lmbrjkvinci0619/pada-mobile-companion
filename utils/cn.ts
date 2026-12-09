import { twMerge } from "tailwind-merge";

/** Merge conditional class names, resolving Tailwind conflicts in favor of the last argument. */
export function cn(...classes: (string | undefined | null | false)[]): string {
  return twMerge(classes.filter(Boolean).join(" "));
}
