'use strict';

// `--set control=value`, read the same way by every command that takes it.

/**
 * `items` ("control=value" words) as { control: number }, each checked against
 * what `piece` declares. `refuse` opens the refusal with the tool's own name.
 */
function settings(piece, items, refuse) {
  const found = new Map();
  for (const item of items) {
    const at = item.lastIndexOf('=');
    const key = item.slice(0, at), raw = item.slice(at + 1);
    if (at < 1 || !Object.hasOwn(piece.params, key)) throw refuse('unknown setting ' + item + ', available keys are ' + (Object.keys(piece.params).join(', ') || 'none'));
    if (found.has(key)) throw refuse('give ' + key + ' only once');
    if (!raw.trim() || !Number.isFinite(Number(raw))) throw refuse('give a finite number for ' + key);
    const { min, max } = piece.params[key], value = Number(raw);
    if (value < min || value > max) throw refuse(key + ' must be in [' + min + ', ' + max + ']');
    found.set(key, value);
  }
  return Object.fromEntries(found);
}

/** The settings as a reply shows them: "width 160, count 6". */
const settingsText = (params) => Object.entries(params).map(([key, value]) => key + ' ' + value).join(', ');

/**
 * The seed and settings a file's recipe records, as the options that give them
 * again. The file may be anybody's, so a name that is not one plain word stays
 * out of a command somebody may run.
 */
const recipeOptions = ({ seed, params }) => ['--seed ' + Number(seed), ...Object.entries(params ?? {})
  .filter(([key, value]) => /^[\p{L}\p{N}_][\p{L}\p{N}_-]*$/u.test(key) && Number.isFinite(value)).map(([key, value]) => '--set ' + key + '=' + value)].join(' ');

module.exports = { settings, settingsText, recipeOptions };
