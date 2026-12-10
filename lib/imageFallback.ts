import { useEffect, useState } from "react";

/**
 * TopScore serves media through a CDN image resizer that generates size
 * variants on demand (`/s-<w>-<h>/<file>`). First hits on a cold variant
 * intermittently fail, so callers should be prepared to try the sibling
 * sizes before giving up on the image entirely.
 */

const SIZE_VARIANTS = ["370", "280", "200", "40"] as const;
const VARIANT_PATTERN = /^(.*\/)s-(\d+)-(\d+)\/(.+)$/;

/**
 * Returns the URL to try first, followed by the remaining known size
 * variants of the same asset. Non-TopScore URLs, or URLs that don't match
 * the size-variant pattern, are returned as-is.
 */
export function imageFallbackUrls(uri: string | null | undefined): string[] {
  if (!uri) return [];
  const match = VARIANT_PATTERN.exec(uri);
  if (!match) return [uri];
  const [, base, width, , file] = match;
  const candidates = [uri];
  for (const size of SIZE_VARIANTS) {
    if (size === width) continue;
    const candidate = `${base}s-${size}-${size}/${file}`;
    if (!candidates.includes(candidate)) candidates.push(candidate);
  }
  return candidates;
}

export interface ImageFallback {
  /** The size variant to attempt now, or undefined once every candidate failed. */
  uri?: string;
  /** True when every candidate failed — callers should render a placeholder. */
  exhausted: boolean;
  /** Pass to the image's onError to advance to the next candidate. */
  onError: () => void;
}

/**
 * Walks the size variants of a TopScore media URL in order, switching to the
 * next one whenever the current one fails to load.
 */
export function useImageFallback(uri?: string): ImageFallback {
  const [index, setIndex] = useState(0);

  useEffect(() => {
    setIndex(0);
  }, [uri]);

  const candidates = imageFallbackUrls(uri);
  const exhausted = candidates.length > 0 && index >= candidates.length;

  return {
    uri: exhausted ? undefined : candidates[index],
    exhausted,
    onError: () => setIndex((i) => i + 1),
  };
}
