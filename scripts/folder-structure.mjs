const PRODUCT_EXTENSIONS = /\.(ts|tsx|mjs|js)$/;
const NOT_PRODUCT = /\.(spec|test)\.[^/]+$|\.spec-helpers\.[^/]+$/;

/** A product file is source code that is not a spec, a spec helper or a fixture. */
function isProductFile(path) {
  const parts = path.split('/');
  const name = parts[parts.length - 1];
  return (
    PRODUCT_EXTENSIONS.test(name) &&
    !NOT_PRODUCT.test(name) &&
    !name.includes('fixture') &&
    !parts.slice(0, -1).includes('fixtures')
  );
}

function isUnder(path, folder) {
  return path === folder || path.startsWith(`${folder}/`);
}

function parentsOf(path) {
  const parts = path.split('/').slice(0, -1);
  return parts.map((_, index) => parts.slice(0, index + 1).join('/'));
}

function countProductFiles(files, rule) {
  const direct = new Map();
  const subtree = new Map();
  for (const path of files) {
    const inRoot = rule.roots.some((root) => isUnder(path, root));
    if (!inRoot || isUnder(path, rule.exempt) || !isProductFile(path)) {
      continue;
    }
    const folders = parentsOf(path);
    for (const folder of folders) {
      subtree.set(folder, (subtree.get(folder) ?? 0) + 1);
    }
    const parent = folders[folders.length - 1];
    direct.set(parent, [...(direct.get(parent) ?? []), path]);
  }
  return { direct, subtree };
}

/**
 * Checks the folder layout of the git-tracked `files` against the `folders` rule:
 * at most `max` product files in a folder, at least `min` in the subtree of a grouping
 * folder (units and roots skip this), no file name that starts with its folder's name
 * and a hyphen, and no grab-bag folder name. Returns one text per violation.
 */
export function folderViolations(files, rule) {
  const { direct, subtree } = countProductFiles(files, rule);
  const units = rule.units.map((pattern) => new RegExp(pattern));
  const violations = [];
  for (const [folder, total] of [...subtree].sort(([a], [b]) => a.localeCompare(b))) {
    const name = folder.split('/').pop();
    const own = direct.get(folder) ?? [];
    if (own.length > rule.max) {
      violations.push(`${folder}: ${own.length} product files, at most ${rule.max}`);
    }
    const isGrouping = !rule.roots.includes(folder) && !units.some((unit) => unit.test(folder));
    if (isGrouping && total < rule.min) {
      violations.push(`${folder}: ${total} product files in the folder, at least ${rule.min}`);
    }
    if (rule.grabBag.includes(name)) {
      violations.push(`${folder}: a folder named ${name} is a grab-bag, name it for its responsibility`);
    }
    for (const path of own) {
      if (path.split('/').pop().startsWith(`${name}-`)) {
        violations.push(`${path}: the file name repeats its folder ${name}`);
      }
    }
  }
  return violations;
}
