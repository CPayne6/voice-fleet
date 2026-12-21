import { pinnedImage } from './runner';

export function spokenProjects(value = process.env.FLEET_PROJECTS ?? ''): string[] {
  return [...new Set(value.split(',').map(item => item.trim()).filter(item => /^[a-z][a-z0-9-]{0,31}$/.test(item)))];
}
export function projectSummary(value = process.env.FLEET_PROJECTS ?? ''): string {
  const projects = spokenProjects(value);
  if (!projects.length) return 'No named projects configured. Use the default project.';
  const names = projects.slice(0, 5).join(', ');
  return 'Named projects: '+names+'.'+(projects.length > 5 ? ' More projects are configured.' : '')+' You can also select the default project.';
}
export function allowedProject(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(value)
    && spokenProjects().includes(value);
}

export function repositoryFor(project?: string | null) {
  if (project == null) return {remote:process.env.FLEET_REPOSITORY,base:process.env.FLEET_BASE || 'main',settings:{}};
  const catalog = JSON.parse(process.env.FLEET_REPOSITORIES_JSON || '{}');
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(project) || !Object.hasOwn(catalog,project)) throw Error('Unknown project');
  const entry = catalog[project];
  if (typeof entry?.remote !== 'string' || (entry.base !== undefined && typeof entry.base !== 'string')) throw Error('Invalid project');
  const {check,image} = entry;
  if (check !== undefined && (!Array.isArray(check) || !check.length ||
    !check.every(value => typeof value === 'string' && value.trim() && !value.includes('\0')))) {
    throw Error('Invalid project check');
  }
  if (image !== undefined && (typeof image !== 'string' || !pinnedImage(image))) throw Error('Invalid project image');
  return {remote:entry.remote as string,base:(entry.base ?? 'main') as string,settings:{check,image}};
}
