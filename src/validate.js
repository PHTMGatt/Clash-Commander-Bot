// Checks the slash-command registration payload against Discord's published limits, offline,
// so a bad definition is caught by `npm run preflight` and the tests instead of at startup.
// https://discord.com/developers/docs/interactions/application-commands
const NAME = /^[-_\p{L}\p{N}\p{sc=Deva}\p{sc=Thai}]{1,32}$/u;
const SUB_COMMAND = 1, SUB_COMMAND_GROUP = 2;

function validateCommands(defs) {
  const errors = [];
  if (!Array.isArray(defs)) return ['payload is not an array'];
  if (defs.length > 100) errors.push(`${defs.length} commands (max 100 global chat-input commands)`);
  const seen = new Set();
  for (const d of defs) {
    const where = `/${d?.name ?? '?'}`;
    if (seen.has(d.name)) errors.push(`${where}: duplicate command name`);
    seen.add(d.name);
    let size = 0;
    const node = (x, at, depth) => {
      if (typeof x.name !== 'string' || !NAME.test(x.name) || x.name !== x.name.toLowerCase()) errors.push(`${at}: name must be 1-32 lowercase letters, digits, - or _`);
      if (typeof x.description !== 'string' || x.description.length < 1 || x.description.length > 100) errors.push(`${at}: description must be 1-100 characters (is ${x.description?.length ?? 0})`);
      size += (x.name?.length || 0) + (x.description?.length || 0);
      const opts = x.options || [];
      if (opts.length > 25) errors.push(`${at}: ${opts.length} options (max 25)`);
      const names = new Set();
      let optionalSeen = false;
      const kinds = new Set(opts.map((o) => (o.type === SUB_COMMAND || o.type === SUB_COMMAND_GROUP ? 'sub' : 'value')));
      if (kinds.size > 1) errors.push(`${at}: subcommands and plain options cannot be mixed`);
      for (const o of opts) {
        const oAt = `${at} ${o.name ?? '?'}`;
        if (names.has(o.name)) errors.push(`${oAt}: duplicate option name`);
        names.add(o.name);
        if (!Number.isInteger(o.type) || o.type < 1 || o.type > 11) errors.push(`${oAt}: unknown option type ${o.type}`);
        if (o.type === SUB_COMMAND || o.type === SUB_COMMAND_GROUP) {
          if (depth >= 2 || (o.type === SUB_COMMAND_GROUP && depth >= 1)) errors.push(`${oAt}: nested too deep`);
        } else {
          if (o.required) { if (optionalSeen) errors.push(`${oAt}: required options must come before optional ones`); } else optionalSeen = true;
        }
        if (o.choices) {
          if (o.choices.length > 25) errors.push(`${oAt}: ${o.choices.length} choices (max 25)`);
          for (const c of o.choices) {
            if (typeof c.name !== 'string' || c.name.length < 1 || c.name.length > 100) errors.push(`${oAt}: choice name must be 1-100 characters`);
            size += String(c.name).length + String(c.value).length;
          }
        }
        if (o.min_value !== undefined && o.max_value !== undefined && o.min_value > o.max_value) errors.push(`${oAt}: min_value is above max_value`);
        if (o.max_length !== undefined && (o.max_length < 1 || o.max_length > 6000)) errors.push(`${oAt}: max_length must be 1-6000`);
        node(o, oAt, depth + 1);
      }
    };
    node(d, where, 0);
    if (size > 8000) errors.push(`${where}: ${size} characters of names, descriptions and choices (max 8000)`);
    if (d.default_member_permissions != null && !/^\d+$/.test(String(d.default_member_permissions))) errors.push(`${where}: default_member_permissions must be a number string`);
  }
  return errors;
}

module.exports = { validateCommands };
