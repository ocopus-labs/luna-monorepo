import type { PermissionTree } from '@ocopus/client-core';
import { actionWord, descriptionWord, fullWord, groupWord } from './permission-words';

/**
 * The permission tree in the business's words (TEAM-FR-22, -27): groups
 * named "Orders" (not "Operations"), each permission "Orders: create". Only
 * the target role's defaults are listed: access is narrowed from the role,
 * never widened past it.
 */
export interface PermissionRow {
  readonly key: string;
  /** "Create" */
  readonly label: string;
  /** "Orders: create" — for errors and screen readers. */
  readonly fullLabel: string;
  readonly description: string | null;
}

export interface PermissionGroupView {
  readonly id: string;
  readonly label: string;
  readonly rows: readonly PermissionRow[];
}

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();

/**
 * The server's descriptions use the generic resource ("Create new
 * operations"); say it in the business's words ("Create new orders").
 */
function businessWords(label: string, businessLabel: string | undefined): (text: string) => string {
  if (!businessLabel) return (text) => text;
  const generic = (label.split(/[\s/&]+/)[0] ?? '').toLowerCase();
  if (!generic) return (text) => text;
  const target = businessLabel.toLowerCase();
  const re = new RegExp(`\\b${generic}( items?)?\\b`, 'gi');
  return (text) => text.replace(re, target);
}

export function permissionGroups(tree: PermissionTree, role: string): PermissionGroupView[] {
  const defaults = new Set(tree.roleDefaults[role] ?? []);
  return tree.categories
    .map((c) => {
      const group = c.businessLabel ?? c.label;
      const word = businessWords(c.label, c.businessLabel);
      return {
        id: c.category,
        label: groupWord(group),
        rows: c.permissions
          .filter((p) => defaults.has(p.key))
          .map((p) => ({
            key: p.key,
            label: actionWord(p.key, sentence(p.label)),
            fullLabel: fullWord(p.key, group, p.label),
            description: p.description ? descriptionWord(p.key, group, word(p.description)) : null,
          })),
      };
    })
    .filter((g) => g.rows.length > 0);
}

/** "Orders: cancel" for a key, or the key itself when the tree doesn't know it. */
export function permissionLabeller(tree: PermissionTree | undefined): (key: string) => string {
  const labels = new Map<string, string>();
  for (const c of tree?.categories ?? []) {
    const group = c.businessLabel ?? c.label;
    for (const p of c.permissions) labels.set(p.key, fullWord(p.key, group, p.label));
  }
  return (key) => labels.get(key) ?? key;
}
