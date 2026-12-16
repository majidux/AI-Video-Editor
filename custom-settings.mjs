import { randomUUID } from 'node:crypto';

const targets = new Set(['cuts', 'subtitles', 'youtube', 'opening', 'ending']);
const protectionTargets = new Set(['opening', 'ending']);
const clean = (value, limit) => typeof value === 'string' ? value.trim().slice(0, limit) : '';
const kinds = ['checkbox', 'slider', 'dropdown'];

export function createCustomSetting(proposal, existing) {
  const { type, target, value } = proposal || {};
  const name = clean(proposal?.name, 70);
  const description = clean(proposal?.description, 280);
  if (!name || !description || !kinds.includes(type) || !targets.has(target) ||
      (protectionTargets.has(target) && type !== 'slider')) {
    throw new Error('That request did not produce a setting this editor can apply.');
  }
  if (existing.some(setting => setting.name.toLowerCase() === name.toLowerCase())) {
    throw new Error(`“${name}” already exists in Custom settings.`);
  }
  if (existing.length >= 30) throw new Error('Remove a custom setting before adding another.');
  const setting = { id: randomUUID(), target, name, description, type, value };
  if (type === 'slider') {
    const { min, max, step } = proposal;
    if (![min, max, step].every(Number.isFinite) || min < 0 || max > 3600 || min >= max || step <= 0 ||
        step > max - min || (max - min) / step > 3600) throw new Error('The requested slider range is invalid.');
    Object.assign(setting, { min, max, step, unit: protectionTargets.has(target) ? 's' : clean(proposal.unit, 15) });
  }
  if (type === 'dropdown') {
    if (!Array.isArray(proposal.options)) throw new Error('A dropdown needs at least two choices.');
    setting.options = [...new Set(proposal.options.slice(0, 8).map(option => clean(option, 48)).filter(Boolean))];
    if (setting.options.length < 2) throw new Error('A dropdown needs at least two choices.');
  }
  validateValue(setting, value);
  return setting;
}

function validateValue(setting, value) {
  if (setting.type === 'checkbox' && typeof value === 'boolean') return;
  if (setting.type === 'dropdown' && setting.options.includes(value)) return;
  if (setting.type === 'slider' && Number.isFinite(value) && value >= setting.min && value <= setting.max) {
    const steps = (value - setting.min) / setting.step;
    if (Math.abs(steps - Math.round(steps)) < 1e-6) return;
  }
  throw new Error(`Choose a valid value for “${setting.name}”.`);
}

export function updateCustomSettings(settings, values, removed) {
  if (values === undefined && removed === undefined) return settings;
  const deletes = new Set(Array.isArray(removed) ? removed : []);
  return settings.filter(setting => targets.has(setting.target) && !deletes.has(setting.id)).map(setting => {
    if (!values || !Object.hasOwn(values, setting.id)) return setting;
    const value = values[setting.id];
    validateValue(setting, value);
    return { ...setting, value };
  });
}

export function customGuidance(settings, target) {
  return settings.filter(setting => setting.target === target && (setting.type !== 'checkbox' || setting.value))
    .map(({ name, description, value, unit }) => ({ name, description, value, unit }));
}

export function edgeProtection(settings, project) {
  const durationFor = target => Math.max(0, ...settings.filter(setting => setting.target === target).map(setting => setting.value));
  const before = Math.min(project.frames, Math.ceil(durationFor('opening') * project.fps));
  const after = Math.max(0, project.frames - Math.ceil(durationFor('ending') * project.fps));
  return [{ start: 0, end: before }, { start: after, end: project.frames }].filter(cut => cut.end > cut.start);
}
