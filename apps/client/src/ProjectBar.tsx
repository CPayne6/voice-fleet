import { useEffect, useState } from 'react'
import './project.css'

type Props = { projects: string[]; project: string; onProject: (name: string) => void; onDraft: (goal: string) => void }
type Template = { name: string; goal: string }
const presets: Template[] = [
  { name: 'Review changes', goal: 'Review the changes and identify issues that need attention.' },
  { name: 'Fix failing tests', goal: 'Investigate and fix the failing tests, then run the relevant checks.' },
  { name: 'Check mobile layout', goal: 'Check the mobile layout and fix any usability or responsive layout issues.' },
]
function read<T>(key: string, fallback: T[]): T[] {
  try { const value = JSON.parse(localStorage.getItem(key) || 'null'); return Array.isArray(value) ? value : fallback } catch { return fallback }
}
export function ProjectBar({ projects, project, onProject, onDraft }: Props) {
  const [added, setAdded] = useState<string[]>(() => read('fleet.projects', []))
  const [templates, setTemplates] = useState<Template[]>(() => read('fleet.templates', []))
  const [name, setName] = useState('')
  const [templateName, setTemplateName] = useState('')
  const [templateGoal, setTemplateGoal] = useState('')
  const [message, setMessage] = useState('')
  useEffect(() => { localStorage.setItem('fleet.projects', JSON.stringify(added)) }, [added])
  useEffect(() => { localStorage.setItem('fleet.templates', JSON.stringify(templates)) }, [templates])
  const names = [...new Set([...projects, ...added, project].filter(Boolean))].sort()
  function addProject() {
    const value = name.trim()
    if (!/^[a-zA-Z0-9._/-]{1,80}$/.test(value)) { setMessage('Use 1–80 letters, numbers, dots, underscores, slashes or hyphens.'); return }
    setAdded(current => [...new Set([...current, value])]); onProject(value); setName(''); setMessage('Project label added.')
  }
  function saveTemplate() {
    const title = templateName.trim(); const goal = templateGoal.trim()
    if (!title || !goal) { setMessage('Enter a template name and task.'); return }
    setTemplates(current => [...current.filter(item => item.name !== title), { name: title, goal }]); setTemplateName(''); setTemplateGoal(''); setMessage('Template saved locally.')
  }
  return <section className="project-bar" aria-label="Project and task templates">
    <div className="project-row"><label htmlFor="project-select">Project</label><select id="project-select" value={project} onChange={e => onProject(e.target.value)}><option value="">All / unassigned</option>{names.map(value => <option key={value} value={value}>{value}</option>)}</select><label className="project-add-label" htmlFor="project-add">Add label</label><input id="project-add" value={name} onChange={e => setName(e.target.value)} maxLength={80} placeholder="project/name" /><button type="button" onClick={addProject}>Add project</button></div>
    <div className="template-row"><span className="template-title">Draft from template</span>{presets.map(item => <button type="button" key={item.name} onClick={() => onDraft(item.goal)}>{item.name}</button>)}{templates.map(item => <span className="custom-template" key={item.name}><button type="button" onClick={() => onDraft(item.goal)}>{item.name}</button><button type="button" aria-label={`Delete template ${item.name}`} onClick={() => { setTemplates(current => current.filter(entry => entry.name !== item.name)); setMessage('Template deleted.') }}>×</button></span>)}</div>
    <details className="template-editor"><summary>Save a custom template</summary><div><label htmlFor="template-name">Template name</label><input id="template-name" value={templateName} maxLength={80} onChange={e => setTemplateName(e.target.value)} /><label htmlFor="template-goal">Template task</label><textarea id="template-goal" value={templateGoal} maxLength={2000} rows={2} onChange={e => setTemplateGoal(e.target.value)} /><button type="button" onClick={saveTemplate}>Save template</button></div></details>
    {message && <p className="project-message" role="status">{message}</p>}
  </section>
}
