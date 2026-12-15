import type { JSX } from 'react'
import { focusSkillReferenceName, validFocusSkillReferences } from '@shared/focus-skills'
import type { FocusSkillReference } from '@shared/focus-skills'
import FocusSkillIcon from './FocusSkillIcon'

/** Read-only references on one sent message, separate from the editable draft. */
export default function FocusMessageSkills({ skills }: { skills?: FocusSkillReference[] }): JSX.Element | null {
  if (!validFocusSkillReferences(skills) || !skills.length) return null
  return <ul className="focus-user__skills" aria-label="引用的技能">
    {skills.map(id => <li key={id}><FocusSkillIcon skill={id} /><span>{focusSkillReferenceName(id)}</span></li>)}
  </ul>
}
