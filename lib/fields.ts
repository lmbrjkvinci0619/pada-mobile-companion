/**
 * Field maps published at https://pada.org/fields.
 *
 * That page publishes exactly two diagrams for the Edgely complex:
 *   - "Edgely set ups: 1-7"
 *   - "Edgely set ups: A-D"
 *
 * Every other venue on the page is a text-only list entry, so those games
 * simply have no map to show.
 */

export interface FieldMap {
  id: string;
  label: string;
  imageUrl: string;
}

const EDGELY_NUMERIC_MAP: FieldMap = {
  id: "edgely-1-7",
  label: "Edgely fields 1–7",
  imageUrl:
    "https://d36m266ykvepgv.cloudfront.net/uploads/media/Ox83NKn5vm/s-1666-958/edgely-7-1-6.jpg",
};

const EDGELY_LETTER_MAP: FieldMap = {
  id: "edgely-a-d",
  label: "Edgely fields A–D",
  imageUrl:
    "https://d36m266ykvepgv.cloudfront.net/uploads/media/eSGkdr2LC3/s-400-230/edgely-map-set-up-a-d-1.jpg",
};

export const FIELD_MAPS: readonly FieldMap[] = [EDGELY_NUMERIC_MAP, EDGELY_LETTER_MAP];

const EDGELY_SUFFIX = /edgely[^a-z0-9]*([a-z0-9]+)/;

/**
 * The map that covers a given field, or undefined when the field has no
 * published diagram. Accepts both spellings seen in the wild ("Edgely" and
 * "Edgley").
 */
export function fieldMapFor(fieldName: string | null | undefined): FieldMap | undefined {
  if (!fieldName) return undefined;
  const normalized = fieldName.toLowerCase().trim().replace(/edgley/g, "edgely");
  if (!normalized.includes("edgely")) return undefined;

  const suffix = EDGELY_SUFFIX.exec(normalized)?.[1];
  if (!suffix) return EDGELY_NUMERIC_MAP;
  if (/^[1-7]$/.test(suffix)) return EDGELY_NUMERIC_MAP;
  if (/^[a-e]$/.test(suffix)) return EDGELY_LETTER_MAP;
  return undefined;
}

export function fieldImageFor(fieldName: string | null | undefined): string | undefined {
  return fieldMapFor(fieldName)?.imageUrl;
}
